// Flujo de cambios y devoluciones por el bot (plan 2026-12-16, pedido de Cami).
// Todo lo de acá es puro (sin Firestore, Meta ni red) para poder testearlo:
// el flag, las instrucciones para Claude, las tools y el armado de los
// cuerpos que van al backend del punto de venta (services/posReturns.js).
//
// Flag WEB_RETURNS_ENABLED: off (default) | test | on. Con "test" el flujo
// nuevo solo corre para los teléfonos de WEB_RETURNS_TEST_PHONES; el resto
// sigue con el formulario de Google como hoy.

import { toWaContactId } from './phone.js';

// ---------------------------------------------------------------- flag ----

export function returnsFlowMode(env = process.env) {
  const v = String(env?.WEB_RETURNS_ENABLED ?? '').trim().toLowerCase();
  return v === 'test' || v === 'on' ? v : 'off';
}

export function parseTestPhones(raw) {
  const set = new Set();
  for (const part of String(raw ?? '').split(',')) {
    const t = part.trim();
    if (!t) continue;
    set.add(t.replace(/\D/g, '') || t);
    const canon = toWaContactId(t);
    if (canon) set.add(canon);
  }
  return set;
}

export function isReturnsFlowOn(contactId, env = process.env) {
  const mode = returnsFlowMode(env);
  if (mode === 'on') return true;
  if (mode !== 'test' || !contactId) return false;
  const phones = parseTestPhones(env?.WEB_RETURNS_TEST_PHONES);
  const id = String(contactId);
  return phones.has(id) || phones.has(toWaContactId(id) ?? '');
}

// ------------------------------------------------------------ mensajes ----

// Primer mensaje cuando el cliente elige "Cambios y devoluciones" en el menú
// con el flujo prendido: arranca por el canal de compra (paso 1 del flujo) y
// lo que conteste lo sigue Claude con las instrucciones de abajo.
export const RETURNS_FLOW_START_MESSAGE = '¡Dale, te ayudo con tu cambio o devolución! Primero contame: ¿la compra fue por la web o en uno de nuestros locales?';

export const CHANGE_LOCALS = 'San Isidro (Las Lomas) y Belgrano';
export const CUSTOMER_SHIPPING_ADDRESS = 'Domingo Savio 3011, Las Lomas de San Isidro';

export function buildReturnsFlowInstructions() {
  return `

--- CAMBIOS Y DEVOLUCIONES (PRIORIDAD MÁXIMA) ---
Estas reglas REEMPLAZAN cualquier cosa que diga la sección "INFORMACIÓN DE LA TIENDA" sobre cómo gestionar cambios y devoluciones. NO mandes el formulario de Google ni ningún link de formulario, y no le pidas al cliente que complete nada afuera del chat: los cambios y devoluciones se registran acá, con tus herramientas. (Podés seguir pasando el link de la política de cambios si te lo piden.)

Herramientas:
- buscar_compra_para_cambio: trae una compra WEB por número de pedido (productos que se pueden devolver con su purchaseLineId, fecha y si está fuera de plazo). Si no se puede validar que la compra sea de quien escribe, pedile el email con el que compró y volvé a buscar con ese email.
- registrar_cambio_devolucion: registra la solicitud cuando ya tenés TODOS los datos. Te devuelve el número (CW-…).

Paso a paso (de a una pregunta por vez, en mensajes cortos):
1. Canal: ¿compró por la web o en un local? Si fue en un local, ¿en cuál?
2. ¿Es un cambio o una devolución?
3. Motivo: ¿disconformidad (no le gustó, no le quedó, se arrepintió) o falla/error de Alto Rancho (llegó roto, con defecto, mandamos otro producto o color)?
4. Contale la política que aplica a su caso (abajo).
5. Juntá los datos obligatorios. Pedí solo lo que falta; nunca vuelvas a preguntar algo que ya respondió en la charla.
6. Antes de registrar, resumile en un mensaje lo que vas a cargar. Si confirma, usá registrar_cambio_devolucion.
7. Confirmá con el número que te devuelve la herramienta, por ejemplo: "Tu solicitud CW-000123 quedó registrada; el equipo la revisa y te escribe." NUNCA prometas que se va a aprobar, ni fechas, plazos de retiro o de reintegro.

Compra en LOCAL:
- En los locales solo se hacen cambios, no devoluciones de dinero.
- Los únicos locales que hacen cambios son ${CHANGE_LOCALS}. Alcorta NO hace cambios: nunca lo ofrezcas como lugar para hacer un cambio ni le digas al cliente que vaya a Alcorta a cambiar algo.
- Si compró en ${CHANGE_LOCALS}: decile que se acerque al local donde compró con el producto (direcciones y horarios, de la información de la tienda). En ese caso no registres nada.
- Si compró en Alcorta, o si te dice que realmente no puede ir al local, registralo igual como cambio de local (canal_compra "local") con local_compra y el motivo por el que no puede ir (motivo_no_puede_ir_al_local; si compró en Alcorta, poné eso como motivo si no hay otro).

Compra WEB — EN PERSONA O ONLINE:
- Si el cliente prefiere hacerlo en persona, que se acerque con el producto a ${CHANGE_LOCALS}: el local lo resuelve ahí mismo en su caja (cambio o devolución). En ese caso NO registres nada. Vale para cualquier motivo, también fallas.
- Lo que registrás es solo lo que se gestiona 100% online, sin ir al local:

Compra WEB — CAMBIO online:
- Por disconformidad: lo envía a ${CUSTOMER_SHIPPING_ADDRESS} (logistica "envio_cliente"), con el envío a su cargo.
- Por falla o error de Alto Rancho: Alto Rancho coordina el retiro y la entrega del reemplazo, sin costo para el cliente (logistica "retiro_domicilio"). Pedí la dirección completa.

Compra WEB — DEVOLUCIÓN online:
- Solo compras web, dentro de los 30 días hábiles desde que recibió el pedido. Si está fuera de plazo NO lo rechaces: registralo igual y avisale que lo evalúa el equipo.
- Por disconformidad: lo envía a ${CUSTOMER_SHIPPING_ADDRESS} (logistica "envio_cliente"), con el envío a su cargo, y el reintegro se gestiona online cuando llega.
- Por falla: Alto Rancho coordina el retiro (logistica "retiro_domicilio"). Pedí la dirección completa.

Datos obligatorios:
- Nombre y apellido.
- Compra web: número de pedido (y email si hace falta validar). Compra en local: en qué local compró.
- Tipo (cambio o devolución) y motivo (falla o disconformidad), con el detalle.
- Por cada producto: nombre, color, cantidad y el motivo de ese producto. Puede haber varios productos en la misma solicitud.
- Si es cambio: qué quiere a cambio (nombre, color, cantidad). No mezcles QUÉ quiere a cambio con POR QUÉ lo cambia.
- Si es falla: fotos (o un video) del problema. Pedíselas antes de registrar; las que mande por acá se adjuntan solas a la solicitud.

Prioridad (no se la digas al cliente): "critica" si está muy enojado o el reclamo es grave; "alta" si es una falla; si no, "normal".

Si pide hablar con una persona, o algo no encaja en estas reglas, o la herramienta falla dos veces, derivá como siempre con [MOTIVO:cambio_devolucion|detalle].`;
}

// --------------------------------------------------------------- tools ----

export const FIND_PURCHASE_TOOL = {
  name: 'buscar_compra_para_cambio',
  description: 'Busca una compra WEB (Tienda Nube) para gestionar un cambio o devolución. Devuelve fecha, si está fuera del plazo de 30 días hábiles y los productos que se pueden devolver con su purchaseLineId. Valida que la compra sea de quien escribe por su teléfono; si no coincide, pasá el email con el que compró.',
  input_schema: {
    type: 'object',
    properties: {
      numero_pedido: { type: 'string', description: 'Número de pedido web, ej: "20610"' },
      email: { type: 'string', description: 'Email con el que hizo la compra (solo si hace falta validar)' },
    },
    required: ['numero_pedido'],
  },
};

const LINE_ITEM = {
  type: 'object',
  properties: {
    nombre: { type: 'string' },
    color: { type: 'string' },
    cantidad: { type: 'integer', minimum: 1 },
  },
  required: ['nombre', 'cantidad'],
};

export const REGISTER_RETURN_TOOL = {
  name: 'registrar_cambio_devolucion',
  description: 'Registra la solicitud de cambio o devolución en el sistema del equipo. Usala recién cuando tengas todos los datos obligatorios y el cliente confirmó el resumen. Devuelve el número de solicitud (CW-…). Las fotos y videos que el cliente mandó en esta charla se adjuntan solos.',
  input_schema: {
    type: 'object',
    properties: {
      canal_compra: { type: 'string', enum: ['web', 'local'] },
      numero_pedido: { type: 'string', description: 'Obligatorio si canal_compra es "web"' },
      email: { type: 'string', description: 'Email de la compra web, si lo diste en buscar_compra_para_cambio' },
      local_compra: { type: 'string', description: 'Obligatorio si canal_compra es "local": Belgrano, Las Lomas de San Isidro o Alcorta' },
      motivo_no_puede_ir_al_local: { type: 'string', description: 'Obligatorio si canal_compra es "local": por qué no puede hacer el cambio en el local' },
      tipo: { type: 'string', enum: ['cambio', 'devolucion'] },
      motivo: { type: 'string', enum: ['falla', 'disconformidad'] },
      detalle_motivo: { type: 'string', description: 'Qué pasó, en palabras del cliente' },
      productos: {
        type: 'array',
        minItems: 1,
        description: 'Los productos que devuelve',
        items: {
          type: 'object',
          properties: {
            nombre: { type: 'string', description: 'Nombre tal como figura en la compra' },
            color: { type: 'string' },
            cantidad: { type: 'integer', minimum: 1 },
            motivo: { type: 'string', description: 'Motivo puntual de este producto' },
            purchaseLineId: { type: 'string', description: 'De buscar_compra_para_cambio (solo web). Si no lo tenés a mano, omitilo: se busca por el nombre.' },
          },
          required: ['nombre', 'cantidad'],
        },
      },
      reemplazo: { type: 'array', description: 'Si es cambio: lo que quiere a cambio. Si es el mismo producto que devuelve (típico en una falla), copiá el nombre exacto como figura en la compra, así el reemplazo queda cargado solo.', items: LINE_ITEM },
      logistica: { type: 'string', enum: ['retiro_domicilio', 'envio_cliente'], description: 'Solo compras web y solo lo que se gestiona online (si va al local, no se registra)' },
      direccion: { type: 'string', description: 'Dirección completa (obligatoria si logistica es "retiro_domicilio")' },
      zona: { type: 'string', enum: ['amba', 'interior'], description: 'AMBA o interior del país (por defecto amba)' },
      nombre_cliente: { type: 'string', description: 'Nombre y apellido' },
      prioridad: { type: 'string', enum: ['critica', 'alta', 'normal'] },
      notas: { type: 'string', description: 'Algo más que el equipo tenga que saber' },
    },
    required: ['canal_compra', 'tipo', 'motivo', 'detalle_motivo', 'productos', 'nombre_cliente'],
  },
};

export const RETURNS_TOOLS = [FIND_PURCHASE_TOOL, REGISTER_RETURN_TOOL];
export const RETURNS_TOOL_NAMES = new Set(RETURNS_TOOLS.map(t => t.name));

// ------------------------------------------------------- armado de cuerpos ----

// Error de datos del input de la tool: el mensaje va tal cual a Claude para
// que le pida al cliente lo que falta.
export class ReturnsInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReturnsInputError';
  }
}

const str = (v) => (v == null ? '' : String(v).trim());
const qty = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

export function normalizeOrderRef(ref) {
  return str(ref).replace(/^#/, '').replace(/\s+/g, '');
}

export function resolvePriority(prioridad, motivo) {
  const p = str(prioridad).toLowerCase();
  if (['critica', 'alta', 'normal'].includes(p)) return p;
  return motivo === 'falla' ? 'alta' : 'normal';
}

export function logisticsFor(mode, motivo) {
  const m = str(mode);
  if (m === 'derivado_local') {
    throw new ReturnsInputError(`Si el cliente lleva el producto al local, no se registra nada: el local lo resuelve en su caja. Indicale que se acerque a ${CHANGE_LOCALS}.`);
  }
  if (!['retiro_domicilio', 'envio_cliente'].includes(m)) {
    throw new ReturnsInputError('Falta la logística: "retiro_domicilio" (falla, retira Alto Rancho) o "envio_cliente" (lo envía el cliente por correo).');
  }
  const payer = m === 'retiro_domicilio' ? 'altorancho'
    : m === 'envio_cliente' ? 'cliente'
      : (motivo === 'falla' ? 'altorancho' : 'cliente');
  return { mode: m, payer };
}

function reasonNoteOf(input) {
  const detalle = str(input.detalle_motivo);
  const notas = str(input.notas);
  return notas ? `${detalle}${detalle ? ' — ' : ''}Notas: ${notas}` : detalle;
}

function commonChecks(input) {
  const tipo = str(input.tipo);
  const motivo = str(input.motivo);
  if (!['cambio', 'devolucion'].includes(tipo)) throw new ReturnsInputError('Falta saber si es cambio o devolución.');
  if (!['falla', 'disconformidad'].includes(motivo)) throw new ReturnsInputError('Falta el motivo: falla o disconformidad.');
  if (!str(input.nombre_cliente)) throw new ReturnsInputError('Falta el nombre y apellido del cliente.');
  if (!str(input.detalle_motivo)) throw new ReturnsInputError('Falta el detalle del motivo.');
  const productos = Array.isArray(input.productos) ? input.productos : [];
  if (!productos.length) throw new ReturnsInputError('Falta qué producto(s) devuelve.');
  for (const p of productos) {
    if (!str(p?.nombre)) throw new ReturnsInputError('A un producto le falta el nombre.');
    if (!qty(p?.cantidad)) throw new ReturnsInputError(`Falta la cantidad de "${str(p.nombre)}".`);
  }
  const reemplazo = (Array.isArray(input.reemplazo) ? input.reemplazo : [])
    .filter(r => str(r?.nombre))
    .map(r => ({ name: str(r.nombre), color: str(r.color), qty: qty(r.cantidad) || 1 }));
  if (tipo === 'cambio' && !reemplazo.length) throw new ReturnsInputError('Es un cambio: falta qué quiere a cambio (nombre, color y cantidad).');
  return { tipo, motivo, productos, reemplazo: tipo === 'cambio' ? reemplazo : [] };
}

const norm = (s) => str(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ');

// Completa el purchaseLineId de los productos que no lo traen, buscando por
// nombre entre los devolvibles de la compra (los resultados de las tools no
// quedan en el historial, así que en el turno de registrar Claude puede no
// tenerlo). Si no hay un único match, error para que Claude pregunte.
export function matchPurchaseLines(productos, returnable = []) {
  return productos.map(p => {
    const given = str(p.purchaseLineId);
    if (given) {
      const byId = returnable.find(l => String(l.purchaseLineId) === given);
      if (byId) return { ...p, purchaseLineId: byId.purchaseLineId };
    }
    const name = norm(p.nombre);
    let hits = returnable.filter(l => norm(l.name) === name);
    if (!hits.length) hits = returnable.filter(l => norm(l.name).includes(name) || (name && name.includes(norm(l.name))));
    if (hits.length !== 1) {
      const options = returnable.map(l => `"${l.name}"`).join(', ') || '(ninguno)';
      throw new ReturnsInputError(`No pude identificar "${str(p.nombre)}" en la compra. Productos de la compra: ${options}. Preguntale cuál es y usá el nombre exacto.`);
    }
    return { ...p, purchaseLineId: hits[0].purchaseLineId };
  });
}

// POST /bot/web-returns
export function buildWebReturnBody(input = {}, { contactId, channel = 'whatsapp' } = {}) {
  const { tipo, motivo, productos, reemplazo } = commonChecks(input);
  const tnNumber = normalizeOrderRef(input.numero_pedido);
  if (!tnNumber) throw new ReturnsInputError('Falta el número de pedido web.');
  const logistics = logisticsFor(input.logistica, motivo);
  const address = str(input.direccion);
  if (logistics.mode === 'retiro_domicilio' && !address) throw new ReturnsInputError('Para coordinar el retiro falta la dirección completa.');
  for (const p of productos) {
    if (p.purchaseLineId == null || str(p.purchaseLineId) === '') {
      throw new ReturnsInputError(`Falta identificar "${str(p.nombre)}" en la compra (usá buscar_compra_para_cambio).`);
    }
  }
  const phone = channel === 'whatsapp' ? str(contactId) : '';
  const zone = str(input.zona) === 'interior' ? 'interior' : 'amba';
  return {
    channel,
    botConversationId: str(contactId),
    tnNumber,
    phone,
    email: str(input.email),
    kind: tipo,
    reason: motivo,
    reasonNote: reasonNoteOf(input),
    returnLines: productos.map(p => ({
      purchaseLineId: p.purchaseLineId,
      qty: qty(p.cantidad),
      color: str(p.color),
      reasonNote: str(p.motivo),
    })),
    requestedNewLines: reemplazo,
    logistics,
    customer: { name: str(input.nombre_cliente), phone, address, zone },
    priority: resolvePriority(input.prioridad, motivo),
  };
}

const ALCORTA = /alcorta/i;

// POST /bot/web-returns/local (CAMBIO LOCAL)
export function buildLocalReturnBody(input = {}, { contactId, channel = 'whatsapp' } = {}) {
  const { tipo, motivo, productos, reemplazo } = commonChecks(input);
  if (tipo !== 'cambio') throw new ReturnsInputError('En las compras de local solo se hacen cambios, no devoluciones de dinero. Explicaselo al cliente.');
  const localName = str(input.local_compra);
  if (!localName) throw new ReturnsInputError('Falta en qué local hizo la compra.');
  let localReason = str(input.motivo_no_puede_ir_al_local);
  if (!localReason && ALCORTA.test(localName)) localReason = 'Compró en Alcorta, que no hace cambios';
  if (!localReason) throw new ReturnsInputError('Falta por qué no puede hacer el cambio en el local. Si puede ir, no se registra: indicale que vaya al local donde compró.');
  const phone = channel === 'whatsapp' ? str(contactId) : '';
  return {
    channel,
    botConversationId: str(contactId),
    phone,
    customer: { name: str(input.nombre_cliente), phone },
    localName,
    localReason,
    kind: tipo,
    reason: motivo,
    reasonNote: reasonNoteOf(input),
    returnLines: productos.map(p => ({
      name: str(p.nombre),
      color: str(p.color),
      qty: qty(p.cantidad),
      reasonNote: str(p.motivo),
    })),
    requestedNewLines: reemplazo,
    priority: resolvePriority(input.prioridad, motivo),
  };
}

// ----------------------------------------------------- textos para Claude ----

export function formatPurchaseForClaude(p = {}) {
  const lines = (p.returnable ?? []).map(l =>
    `- ${l.name}${l.sku ? ` (${l.sku})` : ''} · se pueden devolver ${l.available} · purchaseLineId ${l.purchaseLineId}`);
  const fecha = p.date ? String(p.date).slice(0, 10) : 'sin fecha';
  return [
    `Compra web #${p.ref} encontrada${p.customerName ? ` a nombre de ${p.customerName}` : ''}. Fecha: ${fecha}.`,
    p.late
      ? 'FUERA DEL PLAZO de 30 días hábiles: no lo rechaces, se registra igual y lo decide el equipo (avisale al cliente).'
      : 'Dentro del plazo.',
    lines.length ? `Productos que se pueden devolver:\n${lines.join('\n')}` : 'No hay productos pendientes de devolver en esta compra (puede que ya tengan otra solicitud). Si el cliente insiste, derivá.',
  ].join('\n');
}

export function buildRegistrationResult({ number, duplicate = false, evidenceCount = 0 } = {}) {
  const n = str(number) || '(sin número)';
  const head = duplicate
    ? `Ya había una solicitud abierta para esta charla: ${n}. No se creó otra.`
    : `Solicitud registrada: ${n}.`;
  const ev = evidenceCount > 0 ? ` Se están adjuntando ${evidenceCount} foto(s)/video(s) de la charla.` : '';
  return {
    resultado: `${head}${ev} Confirmale al cliente que quedó registrada con ese número, por ejemplo: "Tu solicitud ${n} quedó registrada; el equipo la revisa y te escribe." No prometas que se aprueba, ni fechas ni plazos (de retiro, entrega o reintegro) hasta que el equipo lo confirme.`,
  };
}

// ------------------------------------------------------------ evidencia ----

export const MAX_EVIDENCE_FILES = 10;
export const MAX_EVIDENCE_BYTES = 15 * 1024 * 1024; // mismo tope que el backend
const FALLBACK_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const EVIDENCE_MIMES = { 'image/jpeg': 'image/jpeg', 'image/jpg': 'image/jpeg', 'image/png': 'image/png', 'image/webp': 'image/webp', 'video/mp4': 'video/mp4' };

// "image/jpeg; charset=…" → "image/jpeg". null si el backend no lo acepta.
export function normalizeEvidenceMime(mime) {
  const base = String(mime ?? '').split(';')[0].trim().toLowerCase();
  return EVIDENCE_MIMES[base] ?? null;
}

export function toMillis(v) {
  if (v == null) return null;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'object' && typeof v._seconds === 'number') return v._seconds * 1000;
  if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
  const t = typeof v === 'number' ? v : Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

// Fotos y videos del cliente en el ciclo actual de la charla (desde
// cycleStartedAt; si no hay, los últimos 7 días) que tengan mediaId de
// WhatsApp y no se hayan subido ya. Los más recientes, hasta `max`.
export function pickEvidenceMessages(messages = [], { cycleStartedAt = null, alreadyUploaded = [], max = MAX_EVIDENCE_FILES, now = Date.now() } = {}) {
  const since = toMillis(cycleStartedAt) ?? (now - FALLBACK_WINDOW_MS);
  const done = new Set((alreadyUploaded ?? []).map(String));
  const seen = new Set();
  const picked = [];
  for (const m of messages ?? []) {
    if (m?.role !== 'user' || !['image', 'video'].includes(m.mediaType) || !m.mediaId) continue;
    const t = toMillis(m.timestamp);
    if (t != null && t < since) continue;
    const id = String(m.mediaId);
    if (done.has(id) || seen.has(id)) continue;
    seen.add(id);
    picked.push({ mediaId: id, mediaType: m.mediaType });
  }
  return picked.slice(-max);
}
