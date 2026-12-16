// Formulario de WhatsApp (Flow) para cambios y devoluciones de compras WEB.
// Ahorra mensajes: el bot valida el pedido en el chat (buscar_compra_para_cambio)
// y en vez de seguir preguntando de a una cosa, manda un formulario ya cargado
// con los productos de esa compra. La respuesta se registra sin pasar por
// Claude, con la misma tool registrar_cambio_devolucion (returnsTool.js).
//
// Todo lo de acá es puro (sin Firestore, Meta ni red) para poder testearlo.
// El JSON del formulario está en src/data/cambios-flow.json y se sube con
// scripts/crear-flow-cambios.mjs. Sin META_RETURNS_FLOW_ID el bot sigue con
// el flujo conversacional de siempre.

import { ReturnsInputError, CUSTOMER_SHIPPING_ADDRESS, CHANGE_LOCALS } from './returnsFlow.js';

export const RETURNS_FORM_SCREEN = 'CAMBIO';
export const RETURNS_FORM_CTA = 'Completar solicitud';
// Tope de opciones de un CheckboxGroup de WhatsApp Flows.
export const MAX_FORM_OPTIONS = 20;
const TITLE_MAX = 30;
// Después de registrar una falla por el formulario, las fotos/videos que mande
// en este lapso se suben solas a la solicitud (sin pasar por Claude).
export const EVIDENCE_WINDOW_MS = 24 * 60 * 60 * 1000;

const str = (v) => (v == null ? '' : String(v).trim());

export function returnsFormFlowId(env = process.env) {
  return str(env?.META_RETURNS_FLOW_ID) || null;
}

function shortTitle(name) {
  const n = str(name) || 'Producto';
  return n.length <= TITLE_MAX ? n : `${n.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}

// Una opción por unidad: si compró 3 sillas y devuelve 1, marca una sola.
// null si no hay nada para devolver o no entra en el formulario (el bot sigue
// con el flujo conversacional).
export function buildFormOptions(returnable = []) {
  const options = [];
  for (const l of returnable ?? []) {
    const available = Math.max(0, Math.floor(Number(l?.available) || 0));
    if (!available || l?.purchaseLineId == null) continue;
    for (let n = 1; n <= available; n++) {
      const unit = available > 1 ? ` · unidad ${n} de ${available}` : '';
      options.push({
        id: `${l.purchaseLineId}#${n}`,
        title: shortTitle(l.name),
        description: `${str(l.name)}${l.sku ? ` (${l.sku})` : ''}${unit}`.slice(0, 300),
      });
    }
  }
  if (!options.length || options.length > MAX_FORM_OPTIONS) return null;
  return options;
}

// Datos con los que se abre el formulario (flow_action_payload.data).
export function buildFormData(purchase = {}, { contactName = '' } = {}) {
  const productos = buildFormOptions(purchase.returnable);
  if (!productos) return null;
  return {
    titulo: `Pedido #${str(purchase.ref)}`,
    plazo: purchase.late
      ? 'Tu compra está fuera del plazo de 30 días hábiles: la registramos igual y el equipo la evalúa.'
      : 'Elegí el o los productos y contanos qué pasó.',
    productos,
    nombre: str(purchase.customerName) || str(contactName),
    direccion: str(purchase.address),
  };
}

// Lo que se guarda en la charla al mandar el formulario, para poder armar la
// solicitud cuando vuelve la respuesta.
export function buildFormState(purchase = {}, { ref, email = '', token, now = new Date() } = {}) {
  const lines = {};
  for (const l of purchase.returnable ?? []) {
    if (l?.purchaseLineId == null) continue;
    lines[String(l.purchaseLineId)] = { name: str(l.name), available: Number(l.available) || 0 };
  }
  return { token, ref: str(ref), email: str(email), lines, sentAt: now, nombre: str(purchase.customerName) };
}

export function newFormToken(ref, now = Date.now()) {
  return `cambio:${str(ref)}:${now}`;
}

// "123#1", "123#2", "456#1" → [{ purchaseLineId: '123', cantidad: 2 }, …]
export function groupSelected(selected = [], lines = {}) {
  const counts = new Map();
  for (const raw of Array.isArray(selected) ? selected : [selected]) {
    const id = str(raw).split('#')[0];
    if (!id || !lines[id]) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].map(([purchaseLineId, n]) => ({
    purchaseLineId,
    nombre: lines[purchaseLineId].name,
    cantidad: Math.min(n, lines[purchaseLineId].available || n),
  }));
}

// Respuesta del formulario → input de registrar_cambio_devolucion.
export function formResponseToToolInput(response = {}, form = {}, { contactName = '' } = {}) {
  const r = response ?? {};
  const tipo = str(r.tipo);
  const motivo = str(r.motivo);
  if (!['cambio', 'devolucion'].includes(tipo)) throw new ReturnsInputError('El formulario no trajo si es cambio o devolución.');
  if (!['falla', 'disconformidad'].includes(motivo)) throw new ReturnsInputError('El formulario no trajo el motivo.');
  const productos = groupSelected(r.productos, form.lines ?? {});
  if (!productos.length) throw new ReturnsInputError('El formulario no trajo productos de la compra.');
  const detalle = str(r.detalle) || (motivo === 'falla' ? 'Falla (sin detalle)' : 'Disconformidad (sin detalle)');

  // Si va al local no se registra nada (lo resuelve el local en su caja):
  // eso se ve antes con isInPersonChoice. Acá solo lo que es 100% online.
  const logistica = motivo === 'falla' ? 'retiro_domicilio' : 'envio_cliente';
  const notes = [];
  let direccion = str(r.direccion);
  if (logistica === 'retiro_domicilio' && !direccion) {
    direccion = 'A confirmar con el cliente';
    notes.push('No cargó la dirección para el retiro: hay que pedírsela.');
  }

  let reemplazo = [];
  if (tipo === 'cambio') {
    if (str(r.reemplazo) === 'otro') {
      const quiere = str(r.reemplazo_detalle);
      reemplazo = [{ nombre: quiere || 'Otro producto (a definir con el cliente)', cantidad: 1 }];
      if (!quiere) notes.push('Pidió otro producto pero no dijo cuál: hay que preguntarle.');
    } else {
      // El mismo producto: nombre exacto de la compra → el backend lo carga solo.
      reemplazo = productos.map(p => ({ nombre: p.nombre, cantidad: p.cantidad }));
    }
  }

  return {
    canal_compra: 'web',
    numero_pedido: form.ref,
    ...(form.email && { email: form.email }),
    tipo,
    motivo,
    detalle_motivo: detalle,
    productos: productos.map(p => ({ ...p, motivo: detalle })),
    reemplazo,
    logistica,
    direccion,
    nombre_cliente: str(r.nombre) || str(form.nombre) || str(contactName) || 'Cliente',
    ...(notes.length && { notas: notes.join(' ') }),
  };
}

// Eligió ir al local: no se registra nada, el local lo resuelve en su caja.
export function isInPersonChoice(response = {}) {
  const motivo = str(response?.motivo);
  const choice = motivo === 'falla' ? str(response?.logistica_falla) : str(response?.logistica);
  return choice === 'presencial';
}

export function inPersonMessage(response = {}) {
  const first = str(response?.nombre).split(/\s+/)[0];
  const hi = first ? `¡Perfecto, ${first}!` : '¡Perfecto!';
  return `${hi} Acercate con el producto a ${CHANGE_LOCALS.replace(/ y /, ' o ')} y lo resuelven ahí mismo. Llevá el número de pedido a mano. No hace falta que cargues nada más por acá.`;
}

export function formSummaryForHistory(input = {}) {
  const prods = (input.productos ?? []).map(p => `${p.nombre} x${p.cantidad}`).join(', ');
  const parts = [
    `[Formulario de cambios completado] Pedido #${input.numero_pedido}`,
    `${input.tipo === 'cambio' ? 'Cambio' : 'Devolución'} por ${input.motivo === 'falla' ? 'falla' : 'disconformidad'}: ${input.detalle_motivo}`,
    `Productos: ${prods}`,
  ];
  if (input.tipo === 'cambio') parts.push(`Quiere a cambio: ${(input.reemplazo ?? []).map(r => r.nombre).join(', ')}`);
  if (input.direccion) parts.push(`Dirección: ${input.direccion}`);
  parts.push(`Entrega: ${input.logistica}`);
  return parts.join(' · ');
}

// Fotos que subió en el formulario: [{ id, mime_type, … }] (las baja el bot con la Media API).
export function formPhotos(response = {}) {
  let list = response?.fotos;
  if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = []; } }
  return (Array.isArray(list) ? list : [])
    .map(p => ({ mediaId: str(p?.id ?? p?.media_id), mimeType: str(p?.mime_type) }))
    .filter(p => p.mediaId)
    .slice(0, 10);
}

export function buildFormDoneMessage({ number, input = {}, duplicate = false, photos = 0 } = {}) {
  const n = str(number);
  const first = str(input.nombre_cliente).split(/\s+/)[0];
  const hi = first && first !== 'Cliente' ? `¡Listo, ${first}!` : '¡Listo!';
  const head = duplicate
    ? `${hi} Ya tenías una solicitud abierta para este pedido: *${n}*.`
    : `${hi} Tu solicitud *${n}* quedó registrada.`;
  let how = '';
  if (input.motivo === 'falla' && photos > 0) {
    how = `\n\n📎 Recibimos ${photos} foto${photos === 1 ? '' : 's'}. Si tenés un video del problema, mandalo por acá y lo sumamos.`;
  } else if (input.motivo === 'falla') {
    how = '\n\n📸 Mandanos por acá fotos o un video donde se vea el problema, así lo sumamos a tu solicitud.';
  } else {
    const after = input.tipo === 'devolucion' ? ' Cuando llega, se gestiona el reintegro online.' : '';
    how = `\n\nCuando el equipo la apruebe, lo enviás a ${CUSTOMER_SHIPPING_ADDRESS} (el envío queda a tu cargo).${after}`;
  }
  return `${head}${how}\n\nEl equipo la revisa y te escribe por acá.`;
}

export const FORM_ERROR_MESSAGE = 'Perdón, no pude registrar tu solicitud con el formulario. Ya le paso tu caso a una persona del equipo para que lo cargue y te escriba por acá. 🙏';

// ¿La foto/video que llega es evidencia de una falla recién registrada por el formulario?
export function isAwaitingEvidence(conv = {}, now = Date.now()) {
  const at = conv?.returnForm?.evidenceUntil;
  const until = at?.toMillis ? at.toMillis() : (at?._seconds != null ? at._seconds * 1000 : (at ? new Date(at).getTime() : 0));
  return !!conv?.webReturnId && Number.isFinite(until) && until > now;
}

export function evidenceAckMessage(number) {
  return `¡Recibido! 📎 Lo sumamos a tu solicitud *${str(number)}*. Si tenés más fotos o videos, mandalos por acá.`;
}

// Resultado para Claude cuando la compra se validó y se va a mandar el formulario.
export function formSentToolResult(purchase = {}) {
  return {
    resultado: [
      `Compra web #${str(purchase.ref)} validada${purchase.customerName ? ` (a nombre de ${purchase.customerName})` : ''}.`,
      purchase.late ? 'Está FUERA del plazo de 30 días hábiles: se registra igual y lo evalúa el equipo.' : '',
      `Se le manda AHORA un formulario de WhatsApp con un botón "${RETURNS_FORM_CTA}" para elegir los productos, si es cambio o devolución, el motivo y la entrega.`,
      'Tu respuesta va como texto de ese formulario: escribí UN mensaje corto (1 o 2 líneas) diciéndole que toque el botón para cargar su solicitud. No le pidas ningún otro dato ni hagas preguntas.',
    ].filter(Boolean).join(' '),
  };
}

// Primer mensaje al elegir "Cambios y devoluciones" en el menú, con formulario:
// va directo al número de pedido (de ahí sale el formulario cargado).
export const RETURNS_FORM_START_MESSAGE = '¡Dale, te ayudo con tu cambio o devolución! Si compraste por la web, pasame el número de pedido (está en el mail de confirmación de la compra). Si fue en uno de nuestros locales, contame en cuál.';

export function buildReturnsFormInstructions() {
  return `

--- FORMULARIO DE CAMBIOS (compras WEB) ---
Para compras web hay un formulario de WhatsApp que junta todo de una vez. Apenas tengas el número de pedido, usá buscar_compra_para_cambio: NO preguntes antes si es cambio o devolución, el motivo, los productos ni la dirección. Si el resultado dice que se manda el formulario, hacé solo lo que indica (un mensaje corto invitando a tocar el botón).
Cuando el cliente completa el formulario la solicitud se registra sola y le llega el número: no la registres vos de nuevo. Si en vez de completarlo te escribe los datos o tiene un problema con el formulario, seguí por el chat con el paso a paso de arriba.
Compras en local: igual que siempre, por el chat.`;
}

// ¿Ya se mandó (hace menos de 2 horas) el formulario de este pedido y no se completó?
export const FORM_RESEND_GAP_MS = 2 * 60 * 60 * 1000;
export function formRecentlySent(form, ref, now = Date.now()) {
  if (!form || form.submittedAt || str(form.ref) !== str(ref)) return false;
  const at = form.sentAt;
  const sent = at?.toMillis ? at.toMillis() : (at?._seconds != null ? at._seconds * 1000 : (at ? new Date(at).getTime() : NaN));
  return Number.isFinite(sent) && now - sent < FORM_RESEND_GAP_MS;
}

// ---------------------------------------------- envío manual (panel) ----
// Atención al cliente manda el formulario desde el chat con el número de
// pedido. Con la ventana de 24 h abierta sale como mensaje interactivo; si no,
// con la plantilla aprobada que tiene el botón del formulario.
// OJO: la plantilla queda atada al flow con el que se creó
// (scripts/crear-plantilla-formulario-cambio.mjs): si cambia
// META_RETURNS_FLOW_ID hay que crear otra y apuntar RETURNS_FORM_TEMPLATE.
export const RETURNS_FORM_TEMPLATE_DEFAULT = 'formulario_cambio';
export const RETURNS_FORM_TEMPLATE_LANG = 'es_AR';
export const WA_WINDOW_MS = 24 * 60 * 60 * 1000;

export function returnsFormTemplateName(env = process.env) {
  return str(env?.RETURNS_FORM_TEMPLATE) || RETURNS_FORM_TEMPLATE_DEFAULT;
}

export function isWaWindowOpen(lastClientMessageAt, now = Date.now()) {
  const at = lastClientMessageAt?.toMillis ? lastClientMessageAt.toMillis()
    : (lastClientMessageAt?._seconds != null ? lastClientMessageAt._seconds * 1000
      : (lastClientMessageAt ? new Date(lastClientMessageAt).getTime() : NaN));
  return Number.isFinite(at) && now - at < WA_WINDOW_MS;
}

function firstName(name) {
  const f = str(name).split(/\s+/)[0];
  return f && f !== 'Cliente' ? f : '';
}

// Texto del mensaje interactivo (ventana abierta).
export function manualFormIntro({ name, ref } = {}) {
  const hi = firstName(name) ? `¡Hola ${firstName(name)}!` : '¡Hola!';
  return `${hi} Te mandamos el formulario para gestionar tu cambio o devolución del pedido #${str(ref)}. Tocá el botón para completarlo 👇`;
}

// Parámetros del cuerpo de la plantilla: {{1}} nombre, {{2}} pedido.
export function manualFormTemplateParams({ name, ref } = {}) {
  return [firstName(name) || 'cliente', str(ref)];
}

// Objeto `template` de Cloud API con el botón de formulario (sub_type flow).
export function buildFormTemplateObject({ template, language = RETURNS_FORM_TEMPLATE_LANG, params = [], token, data } = {}) {
  return {
    name: template,
    language: { code: language },
    components: [
      { type: 'body', parameters: params.map((p) => ({ type: 'text', text: str(p) || '-' })) },
      {
        type: 'button', sub_type: 'flow', index: '0',
        parameters: [{ type: 'action', action: { flow_token: token, ...(data && { flow_action_data: data }) } }],
      },
    ],
  };
}

// Lo que queda en el historial del chat.
export function manualFormHistoryText({ ref, viaTemplate = false } = {}) {
  return `[Formulario de cambios enviado${viaTemplate ? ' (plantilla)' : ''}] Pedido #${str(ref)}`;
}

// Error de la búsqueda de la compra → texto para la persona del panel.
export function manualFormLookupMessage(err) {
  if (err?.status === 403) return 'El teléfono de este chat no coincide con el de la compra. Pedile al cliente el email con el que compró y cargalo.';
  if (err?.status === 404) return 'No encontré esa compra web. Revisá el número de pedido.';
  if (err?.status === 400) return `El sistema no aceptó la búsqueda: ${err.message}`;
  return `No se pudo consultar la compra: ${err?.message ?? 'error desconocido'}`;
}
