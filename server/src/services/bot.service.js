import { parseReasonMarker } from './escalationReasons.js';
import { parseBandejaMarkers } from './bandejas.js';
import {
  GATE_BOUGHT_PROMPT, GATE_BOUGHT_BUTTONS, GATE_RECEIVED_PROMPT, GATE_RECEIVED_BUTTONS, GATE_ASK_HELP,
  isGateButton, readAnswer, nextGateStep, shouldAskGate, gateContextLine,
} from './purchaseGate.js';
import { persistRemoteMedia, readStoredMedia } from './mediaStore.js';
import { isWithholdingRequest, BILLING_DEPARTMENT, BILLING_HANDOFF_MESSAGE } from './billingRoute.js';
import { generateBotResponse } from './claude.service.js';
import { getKnowledgeBasePrompt, getKnowledgeItemByTitle } from './knowledge.service.js';
import {
  getOrCreateConversation,
  appendMessage,
  getConversationHistory,
  updateConversationStatus,
  updateHumanMode,
  updateAssignment,
  dispatchConversation,
  setUrgentFlag,
  addLabelToConversation,
  setMenuState,
  updateMessageStatus,
} from './conversation.service.js';
import { findOrder, findOrdersByEmail, getOrderById as getTNOrderById, formatOrderStatus, searchProducts, formatWebStock, getProductById } from './tiendanube.service.js';
import { createCartLink } from './cart.js';
import { withCartUtm } from './cartAttribution.js';
import { recordBotCart } from './botCart.service.js';
import { findOdooOrder, findOdooOrdersByContact, findOdooOrdersByName, formatOdooOrder, getStockBySku, formatStockInfo, findPosOrder, findPosOrdersByContact, formatPosOrder, LOCAL_STORES } from './odoo.service.js';
import { sendWhatsAppMessage, sendInstagramMessage, downloadMediaAsBase64, sendWhatsAppInteractiveList, sendWhatsAppInteractiveButtons, sendWhatsAppFlow, sendWhatsAppTemplateObject } from './meta.service.js';
import {
  getOrCreateCustomer,
  enrichCustomerFromTiendaNube,
  buildCustomerContext,
  linkCustomerFromOrder,
  listAllTags,
  addTagsToCustomer,
} from './customer.service.js';
import { getAllLabels, createLabel } from './label.service.js';
import { getActiveDepartments } from './department.service.js';
import { getDb } from './firebase.service.js';
import { toWaContactId } from './phone.js';
import { parseCustomerTagMarkers } from './botMarkers.js';
import { isWithinBusinessHoursAt } from './businessHours.js';
import { formatProductSheet, pickVariantSku, productName, variantLabel, stripProductDescriptionHtml } from './productSheet.js';
import { findSimpliContext, buildSimpliInstructions, parseAnyEscalation, SIMPLI_ESCALATE_TO, SIMPLI_DEPT_NAME } from './simpliReply.js';
import { transcribeAudio } from './transcription.service.js';
import { withoutNotes } from './internalNotes.js';
import { downloadMetaMedia } from './meta.service.js';
import admin from 'firebase-admin';
import { isReturnsFlowOn, buildReturnsFlowInstructions, RETURNS_TOOLS, RETURNS_TOOL_NAMES, RETURNS_FLOW_START_MESSAGE, ReturnsInputError } from './returnsFlow.js';
import { randomUUID } from 'node:crypto';
import { createReturnsToolRunner } from './returnsTool.js';
import * as posReturns from './posReturns.js';
import {
  returnsFormFlowId, RETURNS_FORM_SCREEN, RETURNS_FORM_CTA, RETURNS_FORM_START_MESSAGE, buildReturnsFormInstructions,
  formResponseToToolInput, formSummaryForHistory, buildFormDoneMessage, FORM_ERROR_MESSAGE,
  isAwaitingEvidence, evidenceAckMessage, EVIDENCE_WINDOW_MS, isInPersonChoice, inPersonMessage, formPhotos,
  isWaWindowOpen, manualFormIntro, manualFormTemplateParams, buildFormTemplateObject, manualFormHistoryText, returnsFormTemplateName,
} from './returnsForm.js';

// Captura números Odoo (S08121), TiendaNube (TN1999675391) y números puros.
// El número puede venir con o sin "#" y en cualquier parte del mensaje — NO
// hace falta que esté pegado a la palabra clave (ej: "mi pedido es el 20610"
// o "el número de pedido es #20610" tienen que encontrar el 20610 igual que
// "pedido #20610").
const ORDER_REF = '[A-Z]{0,2}\\d{3,}';
const ORDER_REF_TOKEN = new RegExp(`#?(${ORDER_REF})\\b`, 'i');
const ORDER_BARE_NUMBER = new RegExp(`^#?(${ORDER_REF})$`, 'i');
const ORDER_KEYWORD = /\b(pedido|orden|compra|n[uú]mero)\b/i;
// Menciones de una compra sin número (frecuente en compras de local físico,
// que el cliente no suele identificar con un número de pedido) — van directo
// al flujo de "sin número" sin necesidad de encontrar un token de dígitos.
const ORDER_INTENT_NO_NUMBER_PATTERNS = [
  /tracking/i,
  /donde\s*(está|esta)\s*(mi|el)\s*pedido/i,
  /estado\s*(de|del)\s*(mi|el)?\s*pedido/i,
  /cuándo\s*(llega|llega)/i,
  /mi\s+compra\b/i,
  /compr[eé]\s+(?:algo|un|una|el|la)\b/i,
];

const STOCK_PATTERNS = [
  /\bstock\b/i,
  /\bdisponib/i,
  /\bexhibici/i,
  /tienen\s+(?:el|la|los|las)\s+\w/i,
  /hay\s+(?:algún|alguna|algun|alguna)\b/i,
  /en\s+(?:el\s+)?local/i,
  /en\s+belgrano/i,
  /en\s+(?:las?\s*)?lomas/i,
  /en\s+alcorta/i,
  /en\s+rol[oó]n/i,
  /en\s+sucursal/i,
  /en\s+(?:la\s+)?tienda/i,
];

// Preguntas de ficha técnica (material, medidas, armado) — distinto de
// STOCK_PATTERNS, que es sobre disponibilidad. Agregado 2026-09-01 tras ver
// que "Consulta producto" era la etiqueta de escalada más común de agosto:
// el cliente pregunta algo que SÍ está en la descripción de TiendaNube
// (material, medidas, si viene armado) pero el bot no la consultaba.
const PRODUCT_INFO_PATTERNS = [
  /\bmaterial(es)?\b/i,
  /\bmadera\b/i,
  /\btela\b/i,
  /\bmedidas?\b/i,
  /\bmide\b/i,
  /\barmad[oa]s?\b/i,
  /\bse arma\b/i,
  /\btutorial\b/i,
  /\bficha t[eé]cnica\b/i,
];

// La búsqueda `q=` de TiendaNube matchea contra el nombre del producto, no
// hace fuzzy/semántico — con una oración completa ("de qué material es la
// consola nova celeste?") no encuentra nada, pero con solo "consola nova
// celeste" sí. Se filtran preguntas/muletillas comunes para quedarnos con
// lo que probablemente sea el nombre del producto. Best-effort: si queda
// vacío, se usa el texto original tal cual (no empeora lo que ya había).
const QUERY_STOPWORDS = new Set([
  'hola', 'buenas', 'buen', 'buenos', 'dia', 'día', 'dias', 'días', 'tardes', 'noches',
  'de', 'del', 'que', 'qué', 'es', 'son', 'la', 'el', 'los', 'las', 'un', 'una', 'unos', 'unas',
  'tiene', 'tienen', 'viene', 'vienen', 'se', 'arma', 'armada', 'armado', 'armadas', 'armados',
  'o', 'hay', 'y', 'con', 'para', 'como', 'cuál', 'cual', 'cuáles', 'cuales', 'cuanto', 'cuánto',
  'mide', 'medidas', 'medida', 'material', 'materiales', 'madera', 'tela',
  'porfavor', 'favor', 'por', 'me', 'podes', 'podés', 'puedes', 'decir', 'decime',
  'saber', 'queria', 'quería', 'quiero', 'consulta', 'pregunta', 'gustaria', 'gustaría',
]);
function cleanProductQuery(text) {
  const words = (text ?? '')
    .replace(/[¿?¡!.,]/g, ' ')
    .split(/\s+/)
    .filter(w => w && !QUERY_STOPWORDS.has(w.toLowerCase()));
  const cleaned = words.join(' ').trim();
  return cleaned || text;
}

// SKU propio: letras + dígitos + letras (ej: IME054CH, DOF126RS). El dígito en
// el medio lo distingue de una palabra común, así que alcanza como señal de
// intención aunque el mensaje no traiga ninguna palabra clave de stock — pasa
// seguido cuando el bot ya preguntó "¿qué producto?" y el cliente responde
// solo con el SKU.
const SKU_PATTERN = /\b[A-Z]{2,5}\d{2,5}[A-Z]{1,5}\b/i;

// Solo Atención al Cliente está atendiendo activamente por ahora — el resto
// de los equipos (Logística, Facturación, Mayorista, depósitos) no están
// revisando su cola, así que toda derivación (automática o por menú) se
// fuerza a 'atencion' para que ningún cliente quede esperando en el vacío.
// Sacar este flag cuando los demás equipos vuelvan a estar operativos.
const FORCE_ESCALATE_TO_ATENCION = true;

// --- Flujo guiado por menú (bot_config.flowMode === 'menu') ---
const ENTRY_MENU_BODY = '¡Hola! 👋 Elegí una opción para que te pueda ayudar más rápido:';
const ENTRY_MENU_BUTTON_TEXT = 'Ver opciones';
const ENTRY_MENU_SECTIONS = [
  {
    title: 'Altorancho',
    rows: [
      { id: 'menu_order_status', title: 'Estado de pedido', description: 'Consultar en qué está tu pedido' },
      { id: 'menu_order_change', title: 'Cambios y devoluciones', description: 'Cambiar o devolver un producto' },
      { id: 'menu_stock', title: 'Stock y productos', description: 'Consultar disponibilidad' },
      { id: 'menu_horarios', title: 'Horarios locales', description: 'Días y horarios de atención' },
      { id: 'menu_talk_to_agent', title: 'Hablar con alguien', description: 'Te derivamos con el equipo' },
    ],
  },
];
const WEB_LOCAL_PROMPT = '¿Fue una compra por la web o en uno de nuestros locales?';
const WEB_LOCAL_BUTTONS = [
  { id: 'web', title: 'Por la web' },
  { id: 'local', title: 'En un local' },
];
// Las compras de local son pos.order en Odoo (no sale.order) y su referencia
// depende del local exacto (ej: "Belgrano/12043") — hace falta saber CUÁL
// local antes de poder buscar el número, así que se pregunta como paso
// intermedio entre elegir "local" y pedir el número/comprobante.
const LOCAL_STORE_PROMPT = '¿En qué local fue la compra?';
const LOCAL_STORE_BUTTONS = LOCAL_STORES.map(s => ({ id: `store_${s.id}`, title: s.name === 'Las Lomas de San Isidro' ? 'Las Lomas' : s.name }));
const STORE_NAME_BY_BUTTON_ID = Object.fromEntries(LOCAL_STORES.map(s => [`store_${s.id}`, s.name]));
// Detección de mención de local en texto libre (fuera del menú guiado por
// botones) — ej: "compré en el local de las lomas", "es de Alcorta".
const STORE_TEXT_PATTERNS = [
  { name: 'Belgrano', re: /\bbelgrano\b/i },
  { name: 'Las Lomas de San Isidro', re: /\b(las?\s*)?lomas\b|san\s*isidro/i },
  { name: 'Alcorta', re: /\balcorta\b/i },
];
function detectStoreMention(text) {
  const match = STORE_TEXT_PATTERNS.find(s => s.re.test(text));
  return match?.name ?? null;
}
// Mensaje de seguimiento tras elegir web/local: depende de AMBAS cosas — el
// tema (estado/cambio) y el canal ya elegido — para no volver a mencionar la
// otra opción (ej: si ya dijo "web", no hay que aclarar "o el comprobante si
// es local", porque ya sabemos que no lo es).
const ORDER_TOPIC_FOLLOWUP = {
  order_status: {
    web: 'Dale, pasame el número de tu pedido para chequear el estado.',
    local: 'Dale, pasame el número de comprobante para chequear el estado.',
  },
  order_change: {
    web: 'Perfecto, pasame el número de tu pedido para gestionar el cambio.',
    local: 'Perfecto, pasame el número de comprobante para gestionar el cambio.',
  },
};
const CHANGE_FORM_MESSAGE = 'Para gestionar tu cambio o devolución completá este formulario, ahí te pide todos los datos: https://forms.gle/Xva83vJgbx9GAooG8\n\nUna vez enviado, el equipo lo revisa y se comunica con vos. Tenés 30 días hábiles desde que recibiste el pedido. Importante: en las compras realizadas en nuestros locales solo se hacen cambios, no devolución de dinero. Podés ver la política completa acá: https://altorancho.com/politica-de-cambio-y-devolucion/';
const STOCK_MENU_PROMPT ='¿Qué producto estás buscando?';
const TALK_TO_AGENT_PROMPT = '¿Con qué equipo querés hablar?';
const HORARIOS_FALLBACK = 'No tengo cargados los horarios en este momento. Te recomiendo chequear en https://altorancho.com/ o te derivo con el equipo si preferís.';

function buildDepartmentSections(departments) {
  return [{
    title: 'Equipo Altorancho',
    rows: departments.map(d => ({ id: `dept_${d.id}`, title: d.name.slice(0, 24) })),
  }];
}

const URGENCY_KEYWORDS = [
  /urgente/i, /urgencia/i, /devolución/i, /devolucion/i, /reembolso/i,
  /reclamo/i, /estafa/i, /fraude/i, /nunca llegó/i, /nunca llego/i,
  /muy enojad/i, /indignado/i, /hablar con una persona/i, /quiero hablar/i,
];

const TEN_DAYS_MS = 10 * 24 * 60 * 60 * 1000;

// Returns true if current Argentina time is within business hours
export function isWithinBusinessHours(botConfig = {}) {
  return isWithinBusinessHoursAt(new Date(), botConfig);
}

const DEFAULT_HIGH_DEMAND_MESSAGE = '⚠️ Estamos con mucha demanda de consultas, así que los tiempos de respuesta pueden demorarse más de lo habitual. Te vamos a responder lo antes posible, en el orden en que llegaron los mensajes. ¡Gracias por tu paciencia!';

function buildEscalationMessage(deptName, botConfig = {}) {
  const within = isWithinBusinessHours(botConfig);
  const startH = botConfig.businessHoursStart ?? 9;
  const endH   = botConfig.businessHoursEnd   ?? 18;
  const hoursStr = `${startH}:00 a ${endH}:00hs, lunes a viernes`;

  // Aviso de alta demanda (toggle en Config): reemplaza el "en breve" por el
  // aviso de demoras, para no prometer una respuesta rápida que no va a pasar.
  if (botConfig.highDemandNotice === true) {
    const notice = (botConfig.highDemandMessage || '').trim() || DEFAULT_HIGH_DEMAND_MESSAGE;
    const tail = within
      ? `🕐 Horario de atención: ${hoursStr}.`
      : `En este momento estamos fuera del horario de atención (${hoursStr}). Tu mensaje quedó registrado.`;
    return `Tu consulta fue derivada a *${deptName}* 👋\n\n${notice}\n\n${tail}`;
  }

  if (within) {
    return `Tu consulta fue derivada a *${deptName}* 👋\n\nUn agente va a atenderte en breve. Por favor aguardá unos minutos.\n\n🕐 Horario de atención: ${hoursStr}.`;
  } else {
    return `Tu consulta fue derivada a *${deptName}* 👋\n\nEn este momento estamos fuera del horario de atención (${hoursStr}). Tu mensaje fue registrado y un agente te va a responder cuando retomemos.\n\n¡Gracias por tu paciencia!`;
  }
}

function parseEscalationMarker(text, departments = []) {
  // Build dynamic markers from active departments
  const markers = departments.map(d => ({
    re: new RegExp(`\\[ESCALAR_${d.id.toUpperCase()}\\]`, 'i'),
    assignTo: d.id,
  }));
  // Generic fallback always routes to atencion (never leaves assignedTo null)
  markers.push({ re: /\[ESCALAR\]/i, assignTo: 'atencion' });

  for (const { re, assignTo } of markers) {
    if (!re.test(text)) continue;
    const withoutLine = text.replace(/^[^\n]*\[ESCALAR[^\]]*\][^\n]*\n?/mi, '').trim();
    const cleanText = withoutLine || text.replace(re, '').trim();
    return { shouldEscalate: true, assignTo: FORCE_ESCALATE_TO_ATENCION ? 'atencion' : assignTo, cleanText };
  }
  return { shouldEscalate: false, assignTo: null, cleanText: text };
}

function parseCloseMarker(text) {
  // Busca [CERRAR] en cualquier posición (no solo al principio) y sin
  // importar mayúsculas/minúsculas — si el modelo no lo pone exactamente
  // al inicio, antes quedaba como texto literal visible para el cliente.
  if (/\[CERRAR\]/i.test(text)) {
    return { shouldClose: true, cleanText: text.replace(/\[CERRAR\]\s*/i, '').trim() };
  }
  return { shouldClose: false, cleanText: text };
}

function parseLabelMarkers(text) {
  const labels = [...text.matchAll(/\[LABEL:([^\]]+)\]/gi)].map(m => m[1].trim());
  const newLabels = [...text.matchAll(/\[NEW_LABEL:([^\]]+)\]/gi)].map(m => m[1].trim());
  const cleanText = text.replace(/\[(NEW_)?LABEL:[^\]]+\]/gi, '').trim();
  return { labels, newLabels, cleanText };
}

// Claude escribe negrita en Markdown estándar (**texto**), pero WhatsApp
// solo reconoce un asterisco de cada lado (*texto*) — con doble asterisco
// el cliente ve los asteriscos literales en vez de texto en negrita.
function toWhatsAppBold(text) {
  return text.replace(/\*\*(.+?)\*\*/g, '*$1*');
}

async function sendEntryMenu(to) {
  try {
    const sent = await sendWhatsAppInteractiveList(to, ENTRY_MENU_BODY, ENTRY_MENU_BUTTON_TEXT, ENTRY_MENU_SECTIONS);
    return !!sent;
  } catch (err) {
    console.error('[bot] Error enviando menú de entrada:', err.message);
    return false;
  }
}

async function handleMenuInteraction({ from, channel, interactiveId, conversation, departments, botConfig }) {
  if (channel !== 'whatsapp') return false;

  // Cambios y devoluciones se gestionan 100% con el formulario (pide pedido,
  // producto, motivo, etc.) — no hay que pedir datos ni derivar.
  if (interactiveId === 'menu_order_change') {
    await setMenuState(from, { pendingMenuTopic: null });
    // Flujo nuevo (WEB_RETURNS_ENABLED): en vez del formulario se arranca la
    // charla preguntando el canal en texto; lo que conteste lo sigue Claude
    // con las tools de cambios (returnsFlow.js).
    if (isReturnsFlowOn(from)) {
      const startMsg = returnsFormFlowId() ? RETURNS_FORM_START_MESSAGE : RETURNS_FLOW_START_MESSAGE;
      await appendMessage(from, { role: 'assistant', content: startMsg });
      await sendWhatsAppMessage(from, startMsg)
        .catch(err => console.error('[bot] Error enviando inicio del flujo de cambios:', err.message));
      return true;
    }
    await appendMessage(from, { role: 'assistant', content: CHANGE_FORM_MESSAGE });
    await sendWhatsAppMessage(from, CHANGE_FORM_MESSAGE)
      .catch(err => console.error('[bot] Error enviando formulario de cambios:', err.message));
    return true;
  }

  if (interactiveId === 'menu_order_status') {
    const topic = 'order_status';
    await setMenuState(from, { pendingMenuTopic: topic });
    await appendMessage(from, { role: 'assistant', content: WEB_LOCAL_PROMPT });
    await sendWhatsAppInteractiveButtons(from, WEB_LOCAL_PROMPT, WEB_LOCAL_BUTTONS)
      .catch(err => console.error('[bot] Error enviando botones web/local:', err.message));
    return true;
  }

  if (interactiveId === 'web') {
    const topic = conversation.pendingMenuTopic;
    const followupByChannel = ORDER_TOPIC_FOLLOWUP[topic] ?? ORDER_TOPIC_FOLLOWUP.order_status;
    const followup = followupByChannel.web;
    await setMenuState(from, { pendingMenuTopic: null, pendingLocalStore: null });
    await appendMessage(from, { role: 'assistant', content: followup });
    await sendWhatsAppMessage(from, followup)
      .catch(err => console.error('[bot] Error enviando prompt de pedido:', err.message));
    return true;
  }

  if (interactiveId === 'local') {
    // Antes de pedir el número necesitamos saber CUÁL local — los pedidos de
    // local son pos.order y su referencia depende del local exacto (ver
    // findPosOrder). El tema (estado/cambio) ya quedó guardado en
    // pendingMenuTopic desde el paso anterior, se sigue necesitando.
    await appendMessage(from, { role: 'assistant', content: LOCAL_STORE_PROMPT });
    await sendWhatsAppInteractiveButtons(from, LOCAL_STORE_PROMPT, LOCAL_STORE_BUTTONS)
      .catch(err => console.error('[bot] Error enviando botones de local:', err.message));
    return true;
  }

  if (interactiveId?.startsWith('store_')) {
    const storeName = STORE_NAME_BY_BUTTON_ID[interactiveId];
    if (!storeName) return false;
    const topic = conversation.pendingMenuTopic;
    const followupByChannel = ORDER_TOPIC_FOLLOWUP[topic] ?? ORDER_TOPIC_FOLLOWUP.order_status;
    const followup = followupByChannel.local;
    await setMenuState(from, { pendingMenuTopic: null, pendingLocalStore: storeName });
    await appendMessage(from, { role: 'assistant', content: followup });
    await sendWhatsAppMessage(from, followup)
      .catch(err => console.error('[bot] Error enviando prompt de pedido de local:', err.message));
    return true;
  }

  if (interactiveId === 'menu_stock') {
    await appendMessage(from, { role: 'assistant', content: STOCK_MENU_PROMPT });
    await sendWhatsAppMessage(from, STOCK_MENU_PROMPT)
      .catch(err => console.error('[bot] Error enviando prompt de stock:', err.message));
    return true;
  }

  if (interactiveId === 'menu_horarios') {
    const content = await getKnowledgeItemByTitle('Horarios locales').catch(() => null);
    const reply = content?.trim() || HORARIOS_FALLBACK;
    await appendMessage(from, { role: 'assistant', content: reply });
    await sendWhatsAppMessage(from, reply)
      .catch(err => console.error('[bot] Error enviando horarios:', err.message));
    return true;
  }

  if (interactiveId === 'menu_talk_to_agent') {
    // Con FORCE_ESCALATE_TO_ATENCION no tiene sentido mostrarle al cliente
    // una lista de equipos para elegir — todos terminan en el mismo lado
    // igual, así que se deriva directo sin el paso intermedio.
    if (FORCE_ESCALATE_TO_ATENCION) {
      return handleMenuInteraction({ from, channel, interactiveId: 'dept_atencion', conversation, departments, botConfig });
    }
    await appendMessage(from, { role: 'assistant', content: TALK_TO_AGENT_PROMPT });
    await sendWhatsAppInteractiveList(from, TALK_TO_AGENT_PROMPT, 'Ver equipos', buildDepartmentSections(departments))
      .catch(err => console.error('[bot] Error enviando lista de departamentos:', err.message));
    return true;
  }

  if (interactiveId?.startsWith('dept_')) {
    const deptId = FORCE_ESCALATE_TO_ATENCION ? 'atencion' : interactiveId.slice('dept_'.length);
    const dept = departments.find(d => d.id === deptId);
    const deptName = dept?.name ?? 'Atención al cliente';
    await dispatchConversation(from, { status: 'escalated', humanMode: true, assignedTo: dept?.id ?? null });
    const escalationMsg = buildEscalationMessage(deptName, botConfig);
    await appendMessage(from, { role: 'assistant', content: escalationMsg });
    await sendWhatsAppMessage(from, escalationMsg)
      .catch(err => console.error('[bot] Error enviando confirmación de escalación:', err.message));
    return true;
  }

  return false;
}

// WhatsApp suele mandar mensajes de un mismo contacto en ráfagas de a
// segundos (varias burbujas separadas). Cada una llega como un webhook HTTP
// independiente y Express los procesa en paralelo, así que sin esta cola
// dos mensajes casi simultáneos disparan dos llamadas a Claude en paralelo
// con el mismo historial de partida — cada una responde y escala por su
// cuenta, duplicando respuestas y derivaciones al equipo. Serializamos por
// contactId para que el segundo mensaje espere a que el primero termine de
// guardar su respuesta antes de arrancar.
const contactLocks = new Map();

export function processIncomingMessage(msg) {
  // Canonicalizar el teléfono ni bien entra. Meta manda el "from" de los
  // números argentinos a veces con el 9 de celular y a veces sin él; si no
  // lo normalizamos acá, la respuesta del cliente cae en un documento de
  // conversación distinto al de la plantilla que le mandamos y se ve como
  // dos chats separados para la misma persona. Solo aplica a WhatsApp — el
  // "from" de Instagram es un ID de usuario, no un teléfono.
  if (msg.channel === 'whatsapp' && msg.from) {
    const canonical = toWaContactId(msg.from);
    if (canonical) msg = { ...msg, from: canonical };
  }
  const contactId = msg.from;
  const previous = contactLocks.get(contactId) ?? Promise.resolve();
  const current = previous
    .catch(() => {})
    .then(() => processIncomingMessageInternal(msg))
    .finally(() => {
      if (contactLocks.get(contactId) === current) contactLocks.delete(contactId);
    });
  contactLocks.set(contactId, current);
  return current;
}

const REPLY_PREVIEW_MAX = 80;

// Snapshot del mensaje citado (texto + rol) al momento de la cita — no una
// referencia viva. Si el mensaje citado no está en el historial (se recortó
// de los últimos 200, o es de antes de este cambio), no rompe nada: se
// guarda el mensaje nuevo sin `replyTo`.
function resolveReplyTo(history, replyToWaMsgId) {
  if (!replyToWaMsgId) return null;
  const original = history.find(m => m.waMsgId === replyToWaMsgId);
  if (!original) return null;
  const content = original.content ?? '';
  const preview = content.length > REPLY_PREVIEW_MAX
    ? `${content.slice(0, REPLY_PREVIEW_MAX)}…`
    : content;
  return { preview, role: original.role };
}

function setGate(from, gate) {
  return getDb().collection('bot-altorancho_conversations').doc(from).update({ gate, updatedAt: new Date() });
}

/**
 * Pregunta de entrada. Devuelve:
 *   { action: 'continue' } → sigue el flujo normal
 *   { action: 'handled' }  → ya se contestó al cliente, no hacer nada más
 *   { action: 'replay', text } → terminó: responder la consulta inicial
 *   { action: 'menu' }     → terminó sin consulta pendiente y hay menú guiado
 */
async function runPurchaseGate({ from, msg, text, type, conversation, history, justReopened, botConfig, contactName, messageId, replyTo }) {
  const gate = conversation.gate ?? null;
  const interactiveId = type === 'interactive' ? msg.interactiveId : null;
  const userLine = (content) => appendMessage(from, { role: 'user', content, contactName, messageId, ...(replyTo && { replyTo }) });
  const ask = async (prompt, buttons) => {
    await sendWhatsAppInteractiveButtons(from, prompt, buttons);
    await appendMessage(from, { role: 'assistant', content: prompt });
  };

  // Sin pregunta en curso
  if (!gate || gate.step === 'done') {
    // Un botón viejo tocado después: se ignora en silencio.
    if (isGateButton(interactiveId)) { await userLine(text || '(respuesta)'); return { action: 'handled' }; }
    if (!shouldAskGate({ conversation, historyLength: history.length, justReopened, botConfig })) return { action: 'continue' };
    // Solo texto: un audio/imagen de entrada sigue el flujo normal.
    if (type !== 'text' || !text?.trim()) return { action: 'continue' };
    let saved = false;
    try {
      await userLine(text);
      saved = true;
      await ask(GATE_BOUGHT_PROMPT, GATE_BOUGHT_BUTTONS);
      await setGate(from, { step: 'bought', pendingText: text.trim().slice(0, 2000), askedAt: new Date() });
      return { action: 'handled' };
    } catch (err) {
      console.error(`[gate] No se pudo preguntar a ${from}:`, err.message);
      await setGate(from, { step: 'done', bandeja: null }).catch(() => {});
      // Si el mensaje ya quedó guardado, el bot lo contesta sin volver a guardarlo.
      return saved ? { action: 'replay', text: text.trim() } : { action: 'continue' };
    }
  }

  // Esperando respuesta
  const answer = readAnswer({ step: gate.step, interactiveId, text });
  // Botón de la otra pregunta (tocó uno viejo): se ignora.
  if (!answer && isGateButton(interactiveId)) { await userLine(text || '(respuesta)'); return { action: 'handled' }; }
  if (!answer) {
    // Escribió otra cosa: no se lo traba, sigue la charla normal.
    await setGate(from, { step: 'done', bandeja: null, pendingText: null });
    conversation.gate = { step: 'done', bandeja: null };
    return { action: 'continue' };
  }
  await userLine(text || (answer === 'yes' ? 'Sí' : 'No'));
  const next = nextGateStep(gate.step, answer);
  if (next.ask === 'received') {
    await ask(GATE_RECEIVED_PROMPT, GATE_RECEIVED_BUTTONS);
    await setGate(from, { ...gate, step: 'received' });
    return { action: 'handled' };
  }
  await setGate(from, { step: 'done', bandeja: next.bandeja, pendingText: null, answeredAt: new Date() });
  console.log(`[gate] ${from} → ${next.bandeja}`);
  if (gate.pendingText) return { action: 'replay', text: gate.pendingText };
  if (botConfig.flowMode === 'menu') return { action: 'menu' };
  await appendMessage(from, { role: 'assistant', content: GATE_ASK_HELP });
  await sendWhatsAppMessage(from, GATE_ASK_HELP).catch(() => {});
  return { action: 'handled' };
}

async function processIncomingMessageInternal(msg) {
  const { channel, from, type, mediaId, mediaUrl, contactName, messageId, replyToWaMsgId } = msg;
  let { text } = msg; // un audio transcripto pasa a ser el texto del mensaje

  let conversation, history, knowledgeBase, customer, availableLabels, configDoc, departments, customerTags;
  try {
    [conversation, history, knowledgeBase, customer, availableLabels, configDoc, departments, customerTags] = await Promise.all([
      getOrCreateConversation(from, channel, contactName),
      // Las notas internas (derivaciones) son solo para el equipo: el bot no las ve.
      getConversationHistory(from).then(withoutNotes),
      getKnowledgeBasePrompt().catch(() => ''),
      getOrCreateCustomer(from, channel, contactName),
      getAllLabels().catch(() => []),
      getDb().collection('bot-altorancho_config').doc('bot_config').get().catch(() => ({ exists: false, data: () => ({}) })),
      getActiveDepartments().then(d => d.filter(dep => dep.id !== 'admin')).catch(() => []),
      listAllTags().catch(() => []),
    ]);
  } catch (err) {
    console.error('[bot] Error cargando contexto para', from, err.message);
    return;
  }
  const botConfig = configDoc.exists ? configDoc.data() : {};
  console.log(`[bot] Contexto cargado para ${from} — humanMode: ${conversation.humanMode}, status: ${conversation.status}`);
  const replyTo = resolveReplyTo(history, replyToWaMsgId);

  // Auto-reopen archived/resolved conversations when a new message arrives → always goes to bot
  const isArchived = ['resolved', 'bot_archived'].includes(conversation.status)
    || conversation.status === 'urgent'; // legacy urgent status
  // Si el status es resolved/bot_archived, no debería haber nadie manejando
  // la conversación en modo humano — esa combinación es en sí misma un
  // estado inconsistente (ver Task 1 del fix). Se fuerza humanMode a false
  // acá sin depender de su valor previo, para que el sistema se autorepare
  // ante cualquier otra forma en que ese estado inconsistente pueda producirse.
  let justReopened = false;
  if (isArchived) {
    justReopened = true;
    const previousStatus = conversation.status;
    await Promise.all([
      updateConversationStatus(from, 'bot'),
      updateHumanMode(from, false),
      updateAssignment(from, null),
      // Arranca un ciclo nuevo: una derivación de una charla anterior no tiene
      // que hacer que esta cuente como "resuelta por agente" (statsAggregate).
      // gate: null → en el ciclo nuevo se vuelve a preguntar si ya compró.
      getDb().collection('bot-altorancho_conversations').doc(from).update({ cycleStartedAt: new Date(), gate: null }),
      setMenuState(from, { menuShown: false, pendingMenuTopic: null }),
    ]);
    conversation.status = 'bot';
    conversation.humanMode = false;
    conversation.assignedTo = null;
    conversation.menuShown = false;
    conversation.pendingMenuTopic = null;
    conversation.gate = null;
    console.log(`[bot] Conversación ${from} reabierta automáticamente desde '${previousStatus}'`);
  }

  // Respuesta del formulario de cambios (returnsForm.js): se registra sin
  // pasar por Claude, aunque un agente haya tomado la charla.
  if (type === 'flow_reply') {
    await handleReturnsFormReply({ from, msg, conversation, contactName, messageId });
    return;
  }

  if (conversation.humanMode) {
    const SAVEABLE_MEDIA = { image: true, audio: true, video: true, document: true, sticker: true };
    if (SAVEABLE_MEDIA[type]) {
      const contentMap = {
        image:    text?.trim() ? `[Imagen] ${text}` : '[Imagen recibida]',
        audio:    '[Audio recibido]',
        video:    '[Video recibido]',
        document: '[Archivo recibido]',
        sticker:  '[Sticker]',
      };
      // Instagram: copia propia del archivo (la URL de su CDN vence).
      const stored = channel === 'instagram' && mediaUrl ? await persistRemoteMedia(mediaUrl) : null;
      await appendMessage(from, {
        role: 'user',
        content: contentMap[type],
        mediaType: type,
        mediaId: mediaId ?? null,
        ...(stored && { storagePath: stored.path }),
        contactName,
        messageId,
        ...(replyTo && { replyTo }),
      });
    } else if (text?.trim()) {
      await appendMessage(from, { role: 'user', content: text, contactName, messageId, ...(replyTo && { replyTo }) });
    }
    console.log(`[bot] humanMode activo para ${from} — bot silenciado`);
    return;
  }

  // --- Pago sin retenciones → directo a Facturación (billingRoute.js) ---
  if (type === 'text' && isWithholdingRequest(text)) {
    if (!msg.replay) await appendMessage(from, { role: 'user', content: text, contactName, messageId, ...(replyTo && { replyTo }) });
    await appendMessage(from, { role: 'assistant', content: BILLING_HANDOFF_MESSAGE });
    const send = channel === 'instagram' ? sendInstagramMessage : sendWhatsAppMessage;
    await send(from, BILLING_HANDOFF_MESSAGE).catch(err => console.error(`[bot] Error enviando a ${from}:`, err.message));
    if (conversation.gate && conversation.gate.step !== 'done') await setGate(from, { step: 'done', bandeja: null, pendingText: null }).catch(() => {});
    await dispatchConversation(from, {
      status: 'escalated', humanMode: true, assignedTo: BILLING_DEPARTMENT,
      escalationReason: 'pago', escalationDetail: 'Pago por transferencia sin retenciones', bandeja: 'preventa',
    });
    console.log(`[bot] ${from}: pago sin retenciones → Facturación`);
    return;
  }

  // --- Pregunta de entrada: ¿ya compraste? / ¿ya recibiste? (purchaseGate.js) ---
  let skipMenuAppend = !!msg.replay;
  if (channel === 'whatsapp' && !msg.replay) {
    const gate = await runPurchaseGate({ from, msg, text, type, conversation, history, justReopened, botConfig, contactName, messageId, replyTo });
    if (gate.action === 'handled') return;
    if (gate.action === 'replay') {
      // Ya contestó: el bot responde ahora la consulta con la que arrancó.
      return processIncomingMessageInternal({
        channel, from, contactName, type: 'text', text: gate.text, replay: true,
      });
    }
    if (gate.action === 'menu') { conversation.menuShown = false; skipMenuAppend = true; }
  }

  // --- Menú guiado (flowMode === 'menu') ---
  if (channel === 'whatsapp' && botConfig.flowMode === 'menu' && !conversation.menuShown) {
    const sent = await sendEntryMenu(from);
    if (sent) {
      if (text?.trim() && !skipMenuAppend) {
        await appendMessage(from, { role: 'user', content: text, contactName, messageId, ...(replyTo && { replyTo }) });
      }
      await appendMessage(from, { role: 'assistant', content: ENTRY_MENU_BODY });
      await setMenuState(from, { menuShown: true });
      console.log(`[bot] Menú de entrada enviado a ${from}`);
      return;
    }
    // Si falla el envío, no guardamos el mensaje del usuario acá — sigue el
    // flujo normal de abajo, que lo va a guardar una sola vez.
    console.warn(`[bot] No se pudo enviar el menú de entrada a ${from} — sigue el flujo normal`);
  }

  // --- Respuestas del menú guiado (botones/listas) ---
  if (type === 'interactive') {
    await appendMessage(from, { role: 'user', content: text || '(selección de menú)', contactName, messageId, ...(replyTo && { replyTo }) });
    const handled = await handleMenuInteraction({ from, channel, interactiveId: msg.interactiveId, conversation, departments, botConfig });
    if (!handled) {
      console.warn(`[bot] interactiveId no reconocido para ${from}: ${msg.interactiveId}`);
      const fallbackMsg = 'Perdón, no reconocí esa opción. ¿Podés contarme en tus propias palabras en qué te ayudo?';
      await appendMessage(from, { role: 'assistant', content: fallbackMsg });
      await sendWhatsAppMessage(from, fallbackMsg).catch(() => {});
    }
    return;
  }

  // --- Non-text type handling ---
  // Instagram solo manda una URL de CDN que vence en días: guardamos copia
  // propia para que el panel pueda mostrar el archivo (WhatsApp usa mediaId).
  let igStored = null;
  if (channel === 'instagram' && mediaUrl && ['image', 'audio', 'document', 'video'].includes(type)) {
    igStored = await persistRemoteMedia(mediaUrl);
  }
  const storageField = igStored ? { storagePath: igStored.path } : {};
  // Audio: se transcribe (Whisper) y sigue el flujo normal como si fuera
  // texto. Solo si la transcripción falla se cae al aviso de "no puedo
  // escucharlo" de antes.
  let audioSaved = false;
  if (type === 'audio') {
    const transcript = await transcribeIncomingAudio({ mediaId, mediaUrl });
    if (transcript) {
      await appendMessage(from, { role: 'user', content: '[Audio recibido]', transcript, mediaType: 'audio', mediaId: mediaId ?? null, ...storageField, contactName, messageId, ...(replyTo && { replyTo }) });
      text = `[Audio transcripto] ${transcript}`;
      audioSaved = true;
      console.log(`[bot] Audio de ${from} transcripto (${transcript.length} chars)`);
    }
  }
  if (type === 'audio' && !audioSaved) {
    const prevAudios = history.filter(m => m.role === 'user' && m.mediaType === 'audio').length;
    const audioUserMsg = '[Audio recibido]';
    await appendMessage(from, { role: 'user', content: audioUserMsg, mediaType: 'audio', mediaId: mediaId ?? null, ...storageField, contactName, messageId, ...(replyTo && { replyTo }) });

    let reply;
    if (prevAudios >= 1) {
      reply = 'Entiendo que preferís los audios — lamentablemente no puedo escucharlos. ¿Querés que te pase con un agente que pueda ayudarte mejor?';
      await setUrgentFlag(from, true);
    } else {
      reply = 'Hola! Recibí tu audio pero no puedo escucharlo 🎙️ ¿Podés contarme por escrito en qué te ayudo?';
    }
    await appendMessage(from, { role: 'assistant', content: reply });
    if (channel === 'whatsapp') await sendWhatsAppMessage(from, reply);
    else if (channel === 'instagram') await sendInstagramMessage(from, reply);
    return;
  }

  // Flujo de cambios y devoluciones (WEB_RETURNS_ENABLED, returnsFlow.js).
  const returnsFlowOn = isReturnsFlowOn(from);
  // Con el flujo prendido, los videos de WhatsApp se guardan con su mediaId
  // (son evidencia de fallas y se suben a la solicitud) y Claude se entera
  // de que llegó. Con el flujo apagado, igual que siempre.
  let videoSaved = false;
  if (type === 'video' && returnsFlowOn && ((channel === 'whatsapp' && mediaId) || (channel === 'instagram' && igStored))) {
    const videoContent = text?.trim() ? `[Video] ${text}` : '[Video recibido]';
    await appendMessage(from, { role: 'user', content: videoContent, mediaType: 'video', mediaId: mediaId ?? null, ...storageField, contactName, messageId, ...(replyTo && { replyTo }) });
    text = videoContent;
    videoSaved = true;
  } else if (type === 'video' || type === 'sticker') {
    if (!text?.trim()) return;
  }

  if (type === 'document') {
    const reply = 'Recibí un archivo, pero no puedo procesarlo directamente. ¿Podés contarme por escrito en qué te ayudo?';
    // mediaId se guardaba acá antes — sin él, el archivo (ej: un PDF) quedaba
    // imposible de ver o descargar después desde el panel.
    await appendMessage(from, { role: 'user', content: '[Archivo recibido]', mediaType: 'document', mediaId: mediaId ?? null, ...storageField, contactName, messageId, ...(replyTo && { replyTo }) });
    await appendMessage(from, { role: 'assistant', content: reply });
    if (channel === 'whatsapp') await sendWhatsAppMessage(from, reply);
    else if (channel === 'instagram') await sendInstagramMessage(from, reply);
    return;
  }

  // --- Image: download and pass to Claude ---
  let imageData = null;
  if (type === 'image') {
    if (mediaId) {
      imageData = await downloadMediaAsBase64(mediaId).catch(() => null);
    } else if (igStored?.mimeType?.startsWith('image/')) {
      imageData = { base64: igStored.buffer.toString('base64'), mimeType: igStored.mimeType };
    } else if (mediaUrl) {
      try {
        const axios = (await import('axios')).default;
        const { data: buffer } = await axios.get(mediaUrl, { responseType: 'arraybuffer' });
        imageData = { base64: Buffer.from(buffer).toString('base64'), mimeType: 'image/jpeg' };
      } catch { /* continue without image */ }
    }
    const userContent = text?.trim() ? `[Imagen] ${text}` : '[Imagen recibida]';
    await appendMessage(from, { role: 'user', content: userContent, mediaType: 'image', mediaId: mediaId ?? null, ...storageField, contactName, messageId, ...(replyTo && { replyTo }) });
  } else if (!audioSaved && !videoSaved) {
    if (!text?.trim()) return;
    if (msg.replay) {
      // El mensaje ya está guardado (antes de la pregunta de entrada): se saca
      // del historial para que Claude no lo vea dos veces.
      const idx = history.map(m => m.role === 'user' && m.content === text).lastIndexOf(true);
      if (idx >= 0) history = [...history.slice(0, idx), ...history.slice(idx + 1)];
    } else {
      await appendMessage(from, { role: 'user', content: text, contactName, messageId, ...(replyTo && { replyTo }) });
    }
  }

  // Fotos/videos de una falla recién registrada por el formulario: se suben
  // solas a la solicitud y se confirma, sin pasar por Claude.
  if (channel === 'whatsapp' && returnsFlowOn && (type === 'image' || videoSaved) && isAwaitingEvidence(conversation)) {
    const handled = await handleFormEvidence(from, conversation);
    if (handled) return;
  }

  // Detect urgency keywords and flag (as urgent flag, not status change)
  const isUrgent = text && URGENCY_KEYWORDS.some(re => re.test(text));
  if (isUrgent && !conversation.urgent) {
    setUrgentFlag(from, true).catch(() => {});
  }

  // Check if this is a reopened conversation within 10 days (for context injection)
  const isRecent = conversation.updatedAt
    ? (Date.now() - (conversation.updatedAt._seconds ? conversation.updatedAt._seconds * 1000 : new Date(conversation.updatedAt).getTime())) < TEN_DAYS_MS
    : false;

  const [orderContext, stockInfo, productInfo] = await Promise.all([
    resolveOrderContext(text ?? '', customer, conversation, from),
    resolveStockContext(text ?? ''),
    resolveProductInfoContext(text ?? ''),
  ]);
  let customerContext = buildCustomerContext(customer);
  const gateLine = gateContextLine(conversation.gate?.bandeja);
  if (gateLine) customerContext = `${customerContext ?? ''}\n\n${gateLine}`.trim();

  if (orderContext.tnCustomer) {
    linkCustomerFromOrder(from, orderContext.tnCustomer).catch(err =>
      console.error('[bot] linkCustomer error:', err.message)
    );
  }

  if (orderContext.orderRef) {
    getDb().collection('bot-altorancho_conversations').doc(from)
      .update({ lastOrderRef: orderContext.orderRef })
      .catch(() => {});
  }

  // pendingLocalStore: null limpia el local guardado (ya se usó para buscar),
  // un string lo guarda (se mencionó el local pero todavía no el número) —
  // undefined significa "no tocar" (el mensaje no tuvo nada que ver con esto).
  if (orderContext.pendingLocalStore !== undefined) {
    getDb().collection('bot-altorancho_conversations').doc(from)
      .update({ pendingLocalStore: orderContext.pendingLocalStore })
      .catch(() => {});
  }

  // ¿Está contestando una notificación de SimpliRoute? (ver simpliReply.js)
  const simpliCtx = channel === 'whatsapp' ? findSimpliContext(history) : null;
  if (simpliCtx) console.log(`[bot] ${from} responde a la plantilla ${simpliCtx.templateName} (pedido #${simpliCtx.orderNumber ?? '-'})`);

  console.log(`[bot] Llamando a Claude para ${from}`);
  let botReply;
  // Lo que las tools dejan para después de la respuesta (ej: mandar el formulario de cambios).
  const turn = {};
  const formOn = returnsFlowOn && channel === 'whatsapp' && !!returnsFormFlowId();
  try {
    botReply = await generateBotResponse(text ?? '', history, {
      extraInstructions: buildSimpliInstructions(simpliCtx) + (returnsFlowOn ? buildReturnsFlowInstructions() : '') + (formOn ? buildReturnsFormInstructions() : ''),
      ...(returnsFlowOn && { historyLimit: RETURNS_FLOW_HISTORY }),
      knowledgeBase,
      orderInfo: orderContext.orderInfo,
      orderRef: orderContext.orderRef,
      stockInfo,
      productInfo,
      customerContext,
      availableLabels: availableLabels.map(l => l.name),
      customerTags,
      botConfig,
      imageData,
      departments,
      tools: botToolsFor(from),
      runTool: (name, input) => runBotTool(name, input, { contactId: from, channel, contactName, turn }),
      isReopened: isRecent && history.length > 0,
    });
  } catch (err) {
    console.error(`[bot] Claude falló definitivamente para ${from} tras reintentos:`, err.message);
    const fallbackMsg = 'Estamos con un poquito de demora en este momento, ¡ya te contestamos! 🙏';
    await appendMessage(from, { role: 'assistant', content: fallbackMsg });
    await setUrgentFlag(from, true).catch(() => {});
    if (channel === 'whatsapp') await sendWhatsAppMessage(from, fallbackMsg).catch(() => {});
    else if (channel === 'instagram') await sendInstagramMessage(from, fallbackMsg).catch(() => {});
    return;
  }
  console.log(`[bot] Claude respondió (${botReply.length} chars) para ${from}`);

  // Respuesta a SimpliRoute: cualquier derivación va a Logística (aunque el
  // depto esté inactivo y el resto se fuerce a Atención) — pedido del negocio.
  // Bandeja y crítico primero: el parser de derivación borra la línea entera del marcador.
  const { bandeja: botBandeja, critical: botCritical, cleanText: textAfterBandeja } = parseBandejaMarkers(botReply);
  const { reason: escalationReason, detail: escalationDetail, cleanText: textAfterReason } = parseReasonMarker(textAfterBandeja);
  const { shouldEscalate: markerEscalate, assignTo: markerAssignTo, cleanText: textAfterEscalation } = simpliCtx
    ? { ...parseAnyEscalation(textAfterReason), assignTo: SIMPLI_ESCALATE_TO }
    : parseEscalationMarker(textAfterReason, departments);
  // Un cliente crítico nunca se queda solo con el bot, aunque haya olvidado derivar.
  const shouldEscalate = markerEscalate || botCritical;
  const assignTo = markerAssignTo ?? 'atencion';
  const { shouldClose, cleanText: textAfterClose } = parseCloseMarker(textAfterEscalation);
  const { labels: botLabels, newLabels: botNewLabels, cleanText: textAfterLabels } = parseLabelMarkers(textAfterClose);
  const { tags: botTags, newTags: botNewTags, cleanText: textAfterTags } = parseCustomerTagMarkers(textAfterLabels);
  const cleanText = toWhatsAppBold(textAfterTags);

  await appendMessage(from, { role: 'assistant', content: cleanText });

  if (botNewLabels.length > 0) {
    await Promise.all(botNewLabels.map(l => createLabel(l, '#6b7280').then(() => addLabelToConversation(from, l))));
    console.log(`[bot] Nuevas labels creadas y aplicadas a ${from}:`, botNewLabels);
  }
  if (botLabels.length > 0) {
    await Promise.all(botLabels.map(l => addLabelToConversation(from, l)));
    console.log(`[bot] Labels aplicadas a ${from}:`, botLabels);
  }
  const allBotTags = [...botTags, ...botNewTags];
  if (allBotTags.length > 0) {
    const applied = await addTagsToCustomer(from, allBotTags).catch(err => {
      console.error(`[bot] Error agregando tags al contacto ${from}:`, err.message);
      return [];
    });
    if (applied.length) console.log(`[bot] Tags de contacto aplicados a ${from}:`, applied);
  }

  // Se manda primero la respuesta del bot (explica la situación / por qué
  // deriva) y recién después, si corresponde, el aviso automático de
  // derivación — antes era al revés: el aviso de derivación salía primero
  // y la explicación de Alto llegaba después, aunque en el historial
  // guardado quedaban en el orden correcto. Confuso para el cliente.
  if (channel === 'whatsapp') {
    if (!cleanText.trim()) {
      console.warn(`[bot] cleanText vacío para ${from} — no se envía a WPP`);
    } else {
      try {
        console.log(`[bot] Enviando WPP a ${from}: ${cleanText.substring(0, 60)}`);
        if (turn.returnForm) await sendReturnsForm(from, cleanText, turn.returnForm);
        else await sendWhatsAppMessage(from, cleanText);
        console.log(`[bot] WPP enviado OK a ${from}`);
      } catch (sendErr) {
        console.error(`[bot] ERROR enviando WPP a ${from}:`, sendErr.response?.data ?? sendErr.message);
      }
    }
  } else if (channel === 'instagram') {
    if (cleanText.trim()) {
      try {
        await sendInstagramMessage(from, cleanText);
      } catch (sendErr) {
        console.error(`[bot] ERROR enviando IG a ${from}:`, sendErr.response?.data ?? sendErr.message);
      }
    }
  }

  if (shouldEscalate) {
    await dispatchConversation(from, {
      status: 'escalated',
      humanMode: true,
      assignedTo: assignTo ?? null,
      escalationReason: escalationReason ?? 'otro',
      escalationDetail,
      bandeja: botBandeja,
      critical: botCritical || undefined,
    });
    console.log(`[bot] Escalando ${from} → agente: ${assignTo ?? 'sin asignar'}`);

    // Mensaje automático al cliente informando la derivación
    const deptName = (simpliCtx ? SIMPLI_DEPT_NAME : null)
      ?? departments.find(d => d.id === assignTo)?.name ?? 'Atención al cliente';
    const escalationMsg = buildEscalationMessage(deptName, botConfig);
    if (escalationMsg) {
      try {
        await appendMessage(from, { role: 'assistant', content: escalationMsg });
        if (channel === 'whatsapp') await sendWhatsAppMessage(from, escalationMsg);
        else if (channel === 'instagram') await sendInstagramMessage(from, escalationMsg);
      } catch (err) {
        console.error('[bot] Error enviando mensaje de escalación:', err.message);
      }
    }
  } else if (shouldClose) {
    await updateConversationStatus(from, 'resolved');
    console.log(`[bot] Conversación ${from} resuelta por el bot`);
  }
}

/**
 * Reprocesa una conversación que quedó con el último mensaje del cliente
 * sin responder (ej: incidente 2026-09-01 — el bot crasheaba después de
 * generar la respuesta y antes de enviarla). A diferencia del flujo normal,
 * NO vuelve a guardar el/los mensajes del cliente — ya están en `messages`.
 * Usa el último mensaje como input nuevo y el resto como historial, igual
 * que hubiera pasado en el webhook original.
 */
export async function reprocessStuckConversation(from, { delayNote = null } = {}) {
  const conversation = await getOrCreateConversation(from, 'whatsapp');
  const messages = withoutNotes(conversation.messages);
  if (!messages.length || messages[messages.length - 1].role !== 'user') {
    return { skipped: true, reason: 'último mensaje no es del cliente' };
  }
  const lastMsg = messages[messages.length - 1];
  const history = messages.slice(0, -1);
  const text = lastMsg.content ?? '';

  const [knowledgeBase, customer, availableLabels, configDoc, departments, customerTags] = await Promise.all([
    getKnowledgeBasePrompt().catch(() => ''),
    getOrCreateCustomer(from, 'whatsapp'),
    getAllLabels().catch(() => []),
    getDb().collection('bot-altorancho_config').doc('bot_config').get().catch(() => ({ exists: false, data: () => ({}) })),
    getActiveDepartments().then(d => d.filter(dep => dep.id !== 'admin')).catch(() => []),
    listAllTags().catch(() => []),
  ]);
  const botConfig = configDoc.exists ? configDoc.data() : {};

  const [orderContext, stockInfo, productInfo] = await Promise.all([
    resolveOrderContext(text, customer, conversation, from),
    resolveStockContext(text),
    resolveProductInfoContext(text),
  ]);
  let customerContext = buildCustomerContext(customer);
  if (delayNote) customerContext = `${customerContext ?? ''}\n\n${delayNote}`.trim();

  const returnsFlowOn = isReturnsFlowOn(from);
  const botReply = await generateBotResponse(text, history, {
    ...(returnsFlowOn && { extraInstructions: buildReturnsFlowInstructions(), historyLimit: RETURNS_FLOW_HISTORY }),
    knowledgeBase,
    orderInfo: orderContext.orderInfo,
    orderRef: orderContext.orderRef,
    stockInfo,
    productInfo,
    customerContext,
    availableLabels,
    customerTags,
    botConfig,
    imageData: null,
    departments,
    tools: botToolsFor(from),
    runTool: (name, input) => runBotTool(name, input, { contactId: from, channel: 'whatsapp' }),
  });

  // Bandeja y crítico primero: el parser de derivación borra la línea entera del marcador.
  const { bandeja: botBandeja, critical: botCritical, cleanText: textAfterBandeja } = parseBandejaMarkers(botReply);
  const { reason: escalationReason, detail: escalationDetail, cleanText: textAfterReason } = parseReasonMarker(textAfterBandeja);
  const { shouldEscalate, assignTo, cleanText: textAfterEscalation } = parseEscalationMarker(textAfterReason, departments);
  const { shouldClose, cleanText: textAfterClose } = parseCloseMarker(textAfterEscalation);
  const { labels: botLabels, newLabels: botNewLabels, cleanText: textAfterLabels } = parseLabelMarkers(textAfterClose);
  const { tags: botTags, newTags: botNewTags, cleanText: textAfterTags } = parseCustomerTagMarkers(textAfterLabels);
  const cleanText = toWhatsAppBold(textAfterTags);

  await appendMessage(from, { role: 'assistant', content: cleanText });

  if (botNewLabels.length > 0) {
    await Promise.all(botNewLabels.map(l => createLabel(l, '#6b7280').then(() => addLabelToConversation(from, l))));
  }
  if (botLabels.length > 0) {
    await Promise.all(botLabels.map(l => addLabelToConversation(from, l)));
  }
  const allBotTags = [...botTags, ...botNewTags];
  if (allBotTags.length > 0) {
    await addTagsToCustomer(from, allBotTags).catch(err => console.error(`[bot] Error agregando tags al contacto ${from}:`, err.message));
  }

  let sent = false;
  if (!cleanText.trim()) {
    console.warn(`[reprocess] cleanText vacío para ${from} — no se envía`);
  } else {
    await sendWhatsAppMessage(from, cleanText);
    sent = true;
  }

  if (shouldEscalate) {
    await dispatchConversation(from, { status: 'escalated', humanMode: true, assignedTo: assignTo ?? null, escalationReason: escalationReason ?? 'otro', escalationDetail, bandeja: botBandeja, critical: botCritical || undefined });
    const deptName = departments.find(d => d.id === assignTo)?.name ?? 'Atención al cliente';
    const escalationMsg = buildEscalationMessage(deptName, botConfig);
    if (escalationMsg) {
      await appendMessage(from, { role: 'assistant', content: escalationMsg });
      await sendWhatsAppMessage(from, escalationMsg);
    }
  } else if (shouldClose) {
    await updateConversationStatus(from, 'resolved');
  }

  return { skipped: false, sent, shouldEscalate, shouldClose, replyPreview: cleanText.slice(0, 80) };
}

// resolveStockContext solo ve el último mensaje; con estas tools el bot
// busca productos con el contexto de toda la charla (y obtiene sus ids) y
// arma el carrito. El bot nunca escribe el link del carrito: pide variantes
// y cantidades y cart.js las valida contra TiendaNube y arma el cart-link.
// Arma el carrito, le suma las UTM del bot (Analytics / TiendaNube) y lo
// registra para la estadística de carritos — si el registro falla, el link
// se manda igual.
async function buildAndRecordCart(productos, contactId) {
  const result = await createCartLink(productos, getProductById);
  if (result.error) return result;
  const link = withCartUtm(result.link);
  if (contactId) {
    await recordBotCart({ contactId, link, items: result.items, total: result.total })
      .catch(err => console.error('[bot] No se pudo registrar el carrito:', err.message));
  }
  return { link, detalle: result.detalle };
}

export const PRODUCT_SEARCH_TOOL = {
  name: 'buscar_productos',
  description: 'Busca productos en la tienda online de Altorancho (TiendaNube) y devuelve, por producto, su link y la disponibilidad web por variante (color/medida/etc.) con sus ids. La búsqueda matchea contra el NOMBRE del producto. No trae stock de los locales.',
  input_schema: {
    type: 'object',
    properties: {
      consulta: { type: 'string', description: 'Palabras clave del nombre del producto, ej: "canasto suecia" o "silla singapur"' },
    },
    required: ['consulta'],
  },
};

export const CART_TOOL = {
  name: 'armar_carrito',
  description: 'Arma un link al carrito de la tienda online con los productos ya cargados, para que el cliente solo tenga que calcular el envío y pagar. Usá producto_id y variante_id exactamente como aparecen en buscar_productos (o en la sección de stock web). Si algún producto no existe o no tiene stock web, no arma nada y te dice por qué.',
  input_schema: {
    type: 'object',
    properties: {
      productos: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            producto_id: { type: 'integer' },
            variante_id: { type: 'integer', description: 'La variante elegida (color/medida)' },
            cantidad: { type: 'integer', minimum: 1 },
          },
          required: ['producto_id', 'variante_id', 'cantidad'],
        },
      },
    },
    required: ['productos'],
  },
};

// Stock en los locales físicos (Odoo). Antes solo se consultaba si el último
// mensaje traía palabras como "stock"/"tienen" y tomaba el primer producto de
// la búsqueda — un "¿y en Belgrano?" sin repetir el nombre no consultaba nada.
export const STORE_STOCK_TOOL = {
  name: 'consultar_stock_locales',
  description: 'Consulta la disponibilidad de UN producto en los locales físicos de Altorancho (Belgrano, Las Lomas de San Isidro, Alcorta) según el sistema de stock, más la disponibilidad web. Usala cuando pregunten si hay en un local, dónde verlo o comprarlo en persona, o si conviene ir. Pasá producto_id tal como vino de buscar_productos y, si el cliente eligió color/medida, la variante_id; si todavía no tenés el id, pasá consulta con el nombre.',
  input_schema: {
    type: 'object',
    properties: {
      producto_id: { type: 'integer' },
      variante_id: { type: 'integer', description: 'La variante elegida (color/medida), si la hay' },
      consulta: { type: 'string', description: 'Nombre del producto, solo si no tenés producto_id' },
    },
  },
};

const BOT_TOOLS = [PRODUCT_SEARCH_TOOL, CART_TOOL, STORE_STOCK_TOOL];
const TOOL_PRODUCT_LIMIT = 10;

// Cambios y devoluciones: las tools solo se le ofrecen a Claude si el flujo
// está prendido para ese contacto (WEB_RETURNS_ENABLED / _TEST_PHONES); si
// no, la lista es exactamente la de siempre.
const BOT_TOOLS_WITH_RETURNS = [...BOT_TOOLS, ...RETURNS_TOOLS];
function botToolsFor(contactId) {
  return isReturnsFlowOn(contactId) ? BOT_TOOLS_WITH_RETURNS : BOT_TOOLS;
}
// Mensajes de historial que ve Claude con el flujo prendido (default: 10).
const RETURNS_FLOW_HISTORY = 30;

const CONVERSATIONS = 'bot-altorancho_conversations';
const runReturnsTool = createReturnsToolRunner({
  client: posReturns,
  getConversation: async (contactId) => {
    const doc = await getDb().collection(CONVERSATIONS).doc(contactId).get();
    return doc.exists ? doc.data() : {};
  },
  saveReturnRef: (contactId, fields) => getDb().collection(CONVERSATIONS).doc(contactId).update(fields),
  addEvidenceIds: (contactId, ids) => getDb().collection(CONVERSATIONS).doc(contactId)
    .update({ webReturnEvidenceIds: admin.firestore.FieldValue.arrayUnion(...ids) }),
  downloadMedia: (mediaId) => downloadMetaMedia(mediaId),
  readStoredMedia: (path) => readStoredMedia(path),
  formFlowId: (contactId) => (isReturnsFlowOn(contactId) ? returnsFormFlowId() : null),
  saveReturnForm: (contactId, state) => getDb().collection(CONVERSATIONS).doc(contactId).update({ returnForm: state }),
});

// ---- Formulario de cambios (returnsForm.js) ----

const FORM_DRAFT = () => process.env.META_RETURNS_FLOW_DRAFT === '1';

// El texto de Claude sale como cuerpo del mensaje con el botón del formulario.
// Si Meta lo rechaza, sale como texto y la charla sigue por chat.
async function sendReturnsForm(to, bodyText, form) {
  try {
    await sendWhatsAppFlow(to, bodyText || '¡Encontré tu compra! Tocá el botón para cargar tu solicitud 👇', {
      flowId: form.flowId, flowToken: form.token, cta: RETURNS_FORM_CTA, screen: RETURNS_FORM_SCREEN, data: form.data, draft: FORM_DRAFT(),
    });
    console.log(`[returns] ${to}: formulario de cambios enviado`);
  } catch (err) {
    console.error(`[returns] ${to}: no se pudo mandar el formulario:`, err.response?.data ?? err.message);
    const fallback = `${bodyText ? `${bodyText}\n\n` : ''}Contame: ¿qué producto es, querés cambiarlo o devolverlo, y qué pasó?`;
    await appendMessage(to, { role: 'assistant', content: fallback });
    await sendWhatsAppMessage(to, fallback);
  }
}

// Envío manual del formulario desde el panel (Atención / Admin). Ventana de
// 24 h abierta → mensaje interactivo; cerrada → plantilla con el botón.
// Errores para la persona del panel: ReturnsInputError con el texto a mostrar.
export async function sendManualReturnsForm(contactId, { ref, email = '', agentName = null, agentEmail = null } = {}) {
  const doc = await getDb().collection(CONVERSATIONS).doc(contactId).get();
  if (!doc.exists) throw new ReturnsInputError('Conversación no encontrada.');
  const conv = doc.data();
  if (conv.channel !== 'whatsapp') throw new ReturnsInputError('El formulario solo se puede mandar por WhatsApp.');
  const form = await runReturnsTool.prepareManualForm(contactId, { ref, email, contactName: conv.contactName });
  const name = form.purchase?.customerName || conv.contactName || '';
  const viaTemplate = !isWaWindowOpen(conv.lastClientMessageAt);
  const template = returnsFormTemplateName();
  const intro = manualFormIntro({ name, ref: form.ref });
  const msgId = randomUUID();
  await appendMessage(contactId, {
    role: 'admin', content: `${manualFormHistoryText({ ref: form.ref, viaTemplate })}\n${intro}`, msgId, msgStatus: 'sending', agentName, agentEmail,
  });
  try {
    const waMsgId = viaTemplate
      ? await sendWhatsAppTemplateObject(contactId, buildFormTemplateObject({ template, params: manualFormTemplateParams({ name, ref: form.ref }), token: form.token, data: form.data }))
      : await sendWhatsAppFlow(contactId, intro, { flowId: form.flowId, flowToken: form.token, cta: RETURNS_FORM_CTA, screen: RETURNS_FORM_SCREEN, data: form.data, draft: FORM_DRAFT() });
    await updateMessageStatus(contactId, msgId, 'sent', waMsgId).catch(() => {});
    console.log(`[returns] ${contactId}: formulario manual enviado (pedido #${form.ref}${viaTemplate ? ', plantilla' : ''})`);
    return { ok: true, viaTemplate, ref: form.ref };
  } catch (err) {
    await updateMessageStatus(contactId, msgId, 'error').catch(() => {});
    const detail = err.response?.data?.error?.message ?? err.message;
    console.error(`[returns] ${contactId}: no se pudo mandar el formulario manual:`, err.response?.data ?? err.message);
    throw new ReturnsInputError(viaTemplate
      ? `No se pudo mandar la plantilla "${template}" (¿ya la aprobó Meta?): ${detail}`
      : `No se pudo mandar el formulario: ${detail}`);
  }
}

async function replyAndSave(to, text) {
  await appendMessage(to, { role: 'assistant', content: text });
  await sendWhatsAppMessage(to, text).catch(err => console.error(`[bot] Error enviando a ${to}:`, err.message));
}

async function handleReturnsFormReply({ from, msg, conversation, contactName, messageId }) {
  const resp = msg.flowResponse ?? {};
  const form = conversation.returnForm;
  if (!form || !resp.flow_token || resp.flow_token !== form.token) {
    console.warn(`[returns] ${from}: respuesta de formulario vencida o desconocida`);
    await appendMessage(from, { role: 'user', content: '[Formulario de cambios completado (de una consulta anterior)]', contactName, messageId });
    await replyAndSave(from, 'Ese formulario es de una consulta anterior. Si necesitás un cambio o devolución, pasame el número de pedido y te mando uno nuevo.');
    return;
  }
  if (form.submittedAt) {
    console.log(`[returns] ${from}: respuesta de formulario repetida, se ignora`);
    return;
  }
  const ref = getDb().collection(CONVERSATIONS).doc(from);
  await ref.update({ 'returnForm.submittedAt': new Date() });

  // Va al local: lo resuelve el local en su caja, no se registra nada.
  if (isInPersonChoice(resp)) {
    await appendMessage(from, { role: 'user', content: `[Formulario de cambios] Pedido #${form.ref}: prefiere resolverlo en un local`, contactName, messageId });
    await replyAndSave(from, inPersonMessage(resp));
    console.log(`[returns] ${from}: eligió ir al local, no se registra`);
    return;
  }

  let input;
  try {
    input = formResponseToToolInput(resp, form, { contactName });
  } catch (err) {
    input = null;
    console.error(`[returns] ${from}: respuesta del formulario incompleta:`, err.message);
  }
  await appendMessage(from, { role: 'user', content: input ? formSummaryForHistory(input) : '[Formulario de cambios completado, con datos incompletos]', contactName, messageId });

  const result = input
    ? await runReturnsTool('registrar_cambio_devolucion', input, { contactId: from, channel: 'whatsapp' }).catch(err => ({ error: err.message }))
    : { error: 'Formulario incompleto' };
  if (result?.error || !result?.number) {
    console.error(`[returns] ${from}: no se pudo registrar desde el formulario:`, result?.error);
    await replyAndSave(from, FORM_ERROR_MESSAGE);
    await dispatchConversation(from, {
      status: 'escalated', humanMode: true, assignedTo: 'atencion',
      escalationReason: 'cambio_devolucion', escalationDetail: `Formulario de cambios: ${result?.error ?? 'error'}`,
      bandeja: 'postventa_recibio',
    });
    return;
  }
  // Fotos subidas en el formulario (pantalla FOTOS, obligatoria en fallas con retiro).
  let photos = 0;
  const picks = formPhotos(resp);
  if (picks.length && result.id) {
    const uploaded = await runReturnsTool.uploadMedia(from, result.id, picks).catch(err => {
      console.error(`[returns] ${from}: error subiendo fotos del formulario:`, err.message);
      return [];
    });
    photos = uploaded.length;
    console.log(`[returns] ${from}: fotos del formulario subidas ${photos}/${picks.length}`);
  }
  await replyAndSave(from, buildFormDoneMessage({ number: result.number, input, duplicate: result.duplicate, photos }));
  if (input.motivo === 'falla') {
    await ref.update({ 'returnForm.evidenceUntil': new Date(Date.now() + EVIDENCE_WINDOW_MS) }).catch(() => {});
  }
}

// Una subida a la vez por charla (si manda varias fotos juntas) y un solo
// "recibido" por tanda.
const evidenceChains = new Map();
const lastEvidenceAck = new Map();
const EVIDENCE_ACK_GAP_MS = 2 * 60 * 1000;

function handleFormEvidence(from, conversation) {
  const prev = evidenceChains.get(from) ?? Promise.resolve();
  const job = prev.catch(() => {}).then(async () => {
    const uploaded = await runReturnsTool.attachEvidence(from).catch(err => {
      console.error(`[returns] ${from}: error subiendo evidencia:`, err.message);
      return [];
    });
    if (!uploaded.length) return false;
    const last = lastEvidenceAck.get(from) ?? 0;
    if (Date.now() - last > EVIDENCE_ACK_GAP_MS) {
      lastEvidenceAck.set(from, Date.now());
      await replyAndSave(from, evidenceAckMessage(conversation.webReturnNumber));
    }
    return true;
  });
  evidenceChains.set(from, job);
  return job;
}

// WhatsApp manda el mediaId; Instagram, una URL directa. null si no se pudo
// transcribir o el audio vino vacío (el llamador cae al aviso de antes).
async function transcribeIncomingAudio({ mediaId, mediaUrl }) {
  try {
    let buffer, mimeType;
    if (mediaId) {
      ({ buffer, mimeType } = await downloadMetaMedia(mediaId));
    } else if (mediaUrl) {
      const axios = (await import('axios')).default;
      const res = await axios.get(mediaUrl, { responseType: 'arraybuffer' });
      buffer = Buffer.from(res.data);
      mimeType = res.headers['content-type'] || 'audio/mp4';
    } else {
      return null;
    }
    const transcript = String(await transcribeAudio(buffer, mimeType) ?? '').trim();
    return transcript || null;
  } catch (err) {
    console.error('[bot] No se pudo transcribir el audio:', err.response?.data ?? err.message);
    return null;
  }
}

async function runStoreStockTool(input) {
  let product = null;
  if (input?.producto_id) product = await getProductById(input.producto_id).catch(() => null);
  if (!product) {
    const consulta = String(input?.consulta ?? '').trim();
    if (!consulta && !input?.producto_id) return { error: 'Falta producto_id o consulta' };
    if (consulta) product = (await searchProducts(consulta))[0] ?? null;
  }
  if (!product) return { resultado: 'No encontré ese producto en la tienda. Pedile al cliente que te pase el nombre exacto o el link.' };

  const name = productName(product);
  const web = formatWebStock(product);
  const picked = pickVariantSku(product, input?.variante_id ?? null);
  if (!picked) {
    return { resultado: `Producto: ${name}\nEste producto no tiene código cargado, así que no puedo ver el stock de los locales (solo el web).${web ? `\n\n${web}` : ''}` };
  }
  const stockResult = await getStockBySku(picked.sku);
  const label = variantLabel(picked.variant);
  const store = formatStockInfo(label ? `${name} (${label})` : name, picked.sku, stockResult);
  return { resultado: web ? `${store}\n\n${web}` : store };
}

export async function runBotTool(name, input, { contactId = null, channel = 'whatsapp', contactName = '', turn = null } = {}) {
  if (RETURNS_TOOL_NAMES.has(name)) {
    if (!isReturnsFlowOn(contactId)) return { error: `Herramienta desconocida: ${name}` };
    return runReturnsTool(name, input, { contactId, channel, contactName, turn });
  }
  if (name === 'armar_carrito') return buildAndRecordCart(input?.productos, contactId);
  if (name === 'consultar_stock_locales') return runStoreStockTool(input);
  if (name !== 'buscar_productos') return { error: `Herramienta desconocida: ${name}` };
  const consulta = String(input?.consulta ?? '').trim();
  if (!consulta) return { error: 'Falta la consulta' };

  const products = await searchProducts(consulta);
  if (!products.length) return { resultado: `No se encontraron productos para "${consulta}".` };
  // La ficha (descripción con material/medidas) va con cada resultado: sin
  // ella el bot contestaba "fijate en la web" a preguntas de medidas o
  // material y terminaba derivando. Más corta si hay muchos resultados.
  const maxDesc = products.length > 3 ? 800 : 1500;
  const blocks = products.slice(0, TOOL_PRODUCT_LIMIT)
    .map(p => {
      const web = formatWebStock(p);
      if (!web) return null;
      const sheet = formatProductSheet(p, { maxDesc });
      return `Producto: ${productName(p)}\n${sheet ? `${sheet}\n` : ''}${web}`;
    })
    .filter(Boolean);
  const more = products.length > TOOL_PRODUCT_LIMIT
    ? `\n\n(Hay ${products.length - TOOL_PRODUCT_LIMIT} producto(s) más; si busca algo puntual, pedile que lo precise.)`
    : '';
  return { resultado: `Se encontraron ${products.length} producto(s):\n\n${blocks.join('\n\n')}${more}` };
}

async function resolveStockContext(text) {
  if (!text) return null;

  // El cliente pasó directamente un SKU (típico cuando el bot ya preguntó
  // "¿qué producto?" y responde solo con el código) → consultar Odoo directo,
  // sin depender de las palabras clave de STOCK_PATTERNS ni de la búsqueda
  // por nombre en TiendaNube.
  const skuMatch = text.match(SKU_PATTERN);
  if (skuMatch) {
    try {
      const sku = skuMatch[0].toUpperCase();
      const stockResult = await getStockBySku(sku);
      console.log(`[bot] stock para SKU ${sku} (detectado directo):`, stockResult);
      return formatStockInfo(sku, sku, stockResult);
    } catch (err) {
      console.error('[bot] resolveStockContext (SKU directo) error:', err.message);
      return null;
    }
  }

  if (!STOCK_PATTERNS.some(re => re.test(text))) return null;

  try {
    const products = await searchProducts(cleanProductQuery(text));
    if (!products?.length) return null;

    const nameOf = p => {
      const n = p.name;
      return typeof n === 'string' ? n
        : (n?.es ?? n?.en ?? Object.values(n ?? {})[0] ?? 'Producto');
    };

    let sku = null;
    let productName = null;
    let tnProduct = null;
    for (const p of products) {
      const variants = p.variants ?? [];
      const withSku = variants.find(v => v.sku);
      if (withSku) {
        sku = withSku.sku;
        productName = nameOf(p);
        tnProduct = p;
        break;
      }
    }

    // Sin SKU no hay forma de consultar Odoo (sucursales), pero el stock web
    // de TiendaNube sí se puede informar igual.
    if (!sku) {
      const webOnly = formatWebStock(products[0]);
      return webOnly ? `Producto: ${nameOf(products[0])}\n${webOnly}` : null;
    }

    const stockResult = await getStockBySku(sku);
    console.log(`[bot] stock para SKU ${sku}:`, stockResult);
    const storeStock = formatStockInfo(productName, sku, stockResult);
    const webStock = formatWebStock(tnProduct);
    return webStock ? `${storeStock}\n\n${webStock}` : storeStock;
  } catch (err) {
    console.error('[bot] resolveStockContext error:', err.message);
    return null;
  }
}

/**
 * Ficha técnica del producto (material, medidas, aclaraciones de armado/cuidado)
 * para preguntas que no son de stock sino de detalle del producto — la info YA
 * está en la descripción de TiendaNube, buscada por nombre (igual que el stock),
 * solo que antes no se pedía ese campo ni había un trigger para esto.
 */
async function resolveProductInfoContext(text) {
  if (!text || !PRODUCT_INFO_PATTERNS.some(re => re.test(text))) return null;

  try {
    const products = await searchProducts(cleanProductQuery(text));
    if (!products?.length) return null;
    const p = products[0];

    const name = typeof p.name === 'string' ? p.name : (p.name?.es ?? p.name?.en ?? Object.values(p.name ?? {})[0] ?? 'Producto');
    const rawDesc = p.description?.es ?? p.description?.en ?? Object.values(p.description ?? {})[0] ?? '';
    const cleanDesc = rawDesc ? stripProductDescriptionHtml(rawDesc) : '';

    const variant = p.variants?.[0];
    const dims = variant && (variant.width || variant.height || variant.depth || variant.weight)
      ? `Ancho ${variant.width ?? '?'}cm x Alto ${variant.height ?? '?'}cm x Profundidad ${variant.depth ?? '?'}cm — Peso ${variant.weight ?? '?'}kg`
      : null;

    if (!cleanDesc && !dims) return null;

    let info = `Producto: ${name}`;
    if (cleanDesc) info += `\n${cleanDesc}`;
    if (dims) info += `\nMedidas registradas en el sistema (pueden diferir levemente de las mencionadas en la descripción): ${dims}`;
    return info;
  } catch (err) {
    console.error('[bot] resolveProductInfoContext error:', err.message);
    return null;
  }
}

async function resolveOrderContext(text, customer, conversation = {}, from = null) {
  const trimmed = text.trim();

  if (trimmed.includes('@')) {
    const [tnOrders, odooOrders] = await Promise.all([
      findOrdersByEmail(trimmed),
      findOdooOrdersByContact(trimmed),
    ]);
    if (tnOrders.length) {
      const summary = tnOrders.map(o => formatOrderStatus(o)).filter(Boolean);
      return { orderInfo: summary, tnCustomer: tnOrders[0]?.customer ?? null };
    }
    if (odooOrders.length) {
      const summary = odooOrders.map(o => formatOdooOrder(o)).filter(Boolean);
      return { orderInfo: summary, tnCustomer: null };
    }
    return { orderInfo: null, tnCustomer: null };
  }

  // Mensaje es directamente el número (con o sin "#"), ej: bot preguntó
  // "¿número de pedido?" y el cliente contesta solo "20610" o "#20610".
  const bareMatch = trimmed.match(ORDER_BARE_NUMBER);

  // Palabra clave de pedido en cualquier parte del mensaje + número en
  // cualquier parte del mensaje (no hace falta que estén pegados).
  const hasKeyword = ORDER_KEYWORD.test(trimmed);
  const tokenMatch = trimmed.match(ORDER_REF_TOKEN);

  const orderRef = bareMatch?.[1] ?? (hasKeyword && tokenMatch ? tokenMatch[1] : null);

  // Ya sabemos que la compra fue en un local físico (por el menú guiado
  // "local" → elegir sucursal, o porque lo mencionó en este mismo mensaje).
  // Los pedidos de local son pos.order en Odoo, un modelo y una numeración
  // totalmente distintos de los pedidos web — NUNCA hay que buscarlos en
  // TiendaNube ni en sale.order genérico.
  const mentionedStore = detectStoreMention(trimmed);
  const localStore = mentionedStore ?? conversation.pendingLocalStore ?? null;

  if (localStore && orderRef) {
    const posResult = await findPosOrder(localStore, orderRef);
    return {
      orderInfo: posResult ? formatPosOrder(posResult.order, posResult.lines) : null,
      tnCustomer: null,
      orderRef,
      pendingLocalStore: null, // consumido — limpiar para no arrastrarlo a la próxima consulta
    };
  }

  // Mencionó el local pero todavía no el número — lo guardamos para cuando
  // llegue el número en un mensaje posterior.
  if (mentionedStore && !orderRef) {
    return { orderInfo: null, tnCustomer: null, orderRef: null, pendingLocalStore: mentionedStore };
  }

  if (orderRef) {
    const result = await searchOrderByRef(orderRef, customer?.tnEmail);
    return { ...result, orderRef };
  }

  // Hay intención de consultar un pedido/compra pero sin número
  const hasIntentWithoutNumber = hasKeyword || ORDER_INTENT_NO_NUMBER_PATTERNS.some(re => re.test(trimmed));
  if (hasIntentWithoutNumber) {
    // Sin número → priorizar la última orden mencionada en esta conversación,
    // luego la del perfil del cliente
    const fallbackRef = conversation.lastOrderRef ?? String(customer?.tnOrders?.[0]?.number ?? '');
    if (fallbackRef) {
      console.log(`[bot] Sin número en mensaje, usando orden del contexto: #${fallbackRef}`);
      const result = await searchOrderByRef(fallbackRef, customer?.tnEmail);
      return { ...result, orderRef: fallbackRef };
    }

    // Tampoco hay referencia previa: puede ser una compra de local físico.
    // Buscar por el teléfono del cliente (ya lo tenemos, es el número de
    // WhatsApp) tanto en pos.order (compras en local) como en sale.order
    // (pedidos "S..." cargados a mano) antes de rendirse.
    if (from) {
      const [posOrders, odooOrders] = await Promise.all([
        findPosOrdersByContact(from),
        findOdooOrdersByContact(from),
      ]);
      if (posOrders.length || odooOrders.length) {
        console.log(`[bot] Pedido de local encontrado en Odoo por teléfono para ${from}`);
        const summary = [
          ...posOrders.map(o => formatPosOrder(o)),
          ...odooOrders.map(o => formatOdooOrder(o)),
        ].filter(Boolean);
        return { orderInfo: summary, tnCustomer: null };
      }
    }

    return { orderInfo: null, tnCustomer: null };
  }

  return { orderInfo: null, tnCustomer: null };
}

/**
 * Enruta la búsqueda de un pedido según el formato de la referencia:
 *
 * - Número puro (51689)    → TiendaNube primero (número visible para el cliente en pedidos web)
 *                            Si TN lo encuentra, intenta enriquecer con Odoo via TN{id_interno}
 *                            Si TN no lo encuentra, fallback a Odoo (puede ser local con número numérico)
 * - S-prefijo (S08121)     → Odoo directo (pedido de local físico)
 * - TN-prefijo (TN123...)  → Odoo directo (referencia interna de pedido web importado)
 * - Alfanumérico genérico  → Odoo directo
 */
async function searchOrderByRef(orderRef, email = null) {
  const isPureNumber = /^\d+$/.test(orderRef);
  const isOdooLocal  = /^S\d+$/i.test(orderRef);
  const isOdooTN     = /^TN\d+$/i.test(orderRef);

  // --- Número puro: pedido web, se busca ÚNICA Y EXCLUSIVAMENTE en TiendaNube.
  // Los pedidos de local usan referencia con prefijo "S" (ver más abajo) y
  // pasan por Odoo; un número puro siempre es un pedido web, así que nunca
  // hace falta (ni conviene) consultar Odoo acá.
  if (isPureNumber) {
    const tnOrder = await findOrder(orderRef);

    if (tnOrder) {
      console.log(`[bot] Pedido #${orderRef} encontrado en TiendaNube (TN id: ${tnOrder.id})`);
      return { orderInfo: formatOrderStatus(tnOrder), tnCustomer: tnOrder.customer ?? null };
    }

    // Último recurso: si ya sabemos el email del cliente en esta conversación
    // (por ejemplo lo dio en un mensaje anterior), reintentar por email.
    // Cubre pedidos 'open' que q= no indexa y que la paginación por número
    // puede fallar en encontrar bajo tráfico alto (rate limiting de TiendaNube).
    if (email) {
      console.log(`[bot] Pedido #${orderRef} no encontrado, reintentando por email conocido (${email})`);
      const emailOrders = await findOrdersByEmail(email);
      const match = emailOrders.find(o => String(o.number) === orderRef);
      if (match) {
        console.log(`[bot] Pedido #${orderRef} encontrado vía email conocido`);
        return { orderInfo: formatOrderStatus(match), tnCustomer: match.customer ?? null };
      }
    }

    return { orderInfo: null, tnCustomer: null };
  }

  // --- Referencia de Odoo (S... o TN...) ---
  if (isOdooLocal || isOdooTN) {
    const odooResult = await findOdooOrder(orderRef);
    if (odooResult) {
      const odooInfo = formatOdooOrder(odooResult.order, odooResult.lines);
      // Si es un pedido TN en Odoo, intentar obtener tracking URL desde TiendaNube
      if (isOdooTN) {
        const tnId = orderRef.replace(/^TN/i, '');
        try {
          const tnOrder = await getTNOrderById(tnId);
          if (tnOrder?.shipping_tracking_url) odooInfo.tracking = tnOrder.shipping_tracking_url;
        } catch { /* tracking es opcional */ }
      }
      return { orderInfo: odooInfo, tnCustomer: null };
    }
    return { orderInfo: null, tnCustomer: null };
  }

  // --- Alfanumérico genérico → Odoo ---
  const odooResult = await findOdooOrder(orderRef);
  if (odooResult) {
    return { orderInfo: formatOdooOrder(odooResult.order, odooResult.lines), tnCustomer: null };
  }
  return { orderInfo: null, tnCustomer: null };
}
