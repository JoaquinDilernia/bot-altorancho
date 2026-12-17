import { toWaContactId } from './phone.js';
import { sanitizeParam } from './templateVars.js';

// Avisos masivos de Logística (página SimpliRoute): logística pega o sube un
// listado de teléfonos y le manda a todos una plantilla de WhatsApp (ej. "la
// tanda de hoy no se pudo entregar"). Lógica pura, sin Firestore ni Meta,
// para poder testearla.

export const MAX_RECIPIENTS = 2000;

// Datos que se pueden insertar en la plantilla. `detalle` es un texto libre
// que se completa al enviar (igual para todos): así una sola plantilla
// aprobada sirve para muchos avisos distintos ("por la lluvia", "mañana 18/12").
export const LOGISTICS_VARS = [
  { key: 'nombre', label: 'Nombre completo', sample: 'Juan Pérez', fallback: 'Cliente' },
  { key: 'primer_nombre', label: 'Primer nombre', sample: 'Juan', fallback: 'Cliente' },
  { key: 'pedido', label: 'Número de pedido', sample: '60044', fallback: '-' },
  { key: 'detalle', label: 'Detalle del aviso', sample: 'por las demoras en la zona norte', fallback: '-' },
];

const VAR_MAP = Object.fromEntries(LOGISTICS_VARS.map(v => [v.key, v]));
const TOKEN_RE = /\{\{\s*([^}]*?)\s*\}\}/g;

function badRequest(message) {
  const e = new Error(message);
  e.status = 400;
  return e;
}

/** Texto con {{nombre}}/{{pedido}}… → cuerpo para Meta con {{1}}, {{2}}… */
export function toLogisticsBody(text) {
  const trimmed = (text ?? '').trim();
  if (!trimmed) throw badRequest('El texto del mensaje es obligatorio');
  if (trimmed.length > 1024) throw badRequest('El mensaje no puede superar los 1024 caracteres');
  const order = [];
  const body = trimmed.replace(TOKEN_RE, (_m, raw) => {
    const key = raw.toLowerCase();
    if (!VAR_MAP[key]) throw badRequest(`Dato desconocido en el texto: {{${raw}}}`);
    let idx = order.indexOf(key);
    if (idx === -1) { order.push(key); idx = order.length - 1; }
    return `{{${idx + 1}}}`;
  });
  if (order.length > 0 && (/^\{\{\d+\}\}/.test(body) || /\{\{\d+\}\}$/.test(body))) {
    throw badRequest('El texto no puede empezar ni terminar con un dato (Meta lo rechaza). Agregá un saludo antes o un punto al final.');
  }
  return { body, order };
}

export function sampleLogisticsValues(order) {
  return order.map(key => VAR_MAP[key].sample);
}

/** Nombre técnico para Meta: minúsculas, números y _ (único por el sufijo). */
export function logisticsTemplateName(displayName, suffix) {
  const base = String(displayName ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'aviso';
  return `logistica_${base}_${suffix}`;
}

function valueFor(key, recipient, detalle) {
  const name = recipient?.name?.trim() || null;
  switch (key) {
    case 'nombre': return name;
    case 'primer_nombre': return name ? name.split(/\s+/)[0] : null;
    case 'pedido': return recipient?.order ?? null;
    case 'detalle': return detalle?.trim() || null;
    default: return null;
  }
}

/** Parámetros por destinatario, en el orden de la plantilla. */
export function resolveLogisticsParams(order, recipient, detalle) {
  return (order ?? []).map(key => {
    const raw = valueFor(key, recipient, detalle);
    const clean = raw === null || raw === undefined ? '' : sanitizeParam(raw);
    return clean && clean !== '-' ? clean : VAR_MAP[key].fallback;
  });
}

/** El mensaje tal como lo va a leer el cliente (para el chat y la vista previa). */
export function renderLogisticsText(bodyText, recipient, detalle) {
  return String(bodyText ?? '').replace(TOKEN_RE, (m, raw) => {
    const key = raw.toLowerCase();
    if (!VAR_MAP[key]) return m;
    return resolveLogisticsParams([key], recipient, detalle)[0];
  });
}

const PHONE_MIN_DIGITS = 8;

/**
 * Lee el listado que pega/sube logística. Una persona por línea; las columnas
 * pueden ir separadas por coma, punto y coma o tab (lo que sale de copiar de
 * Excel/Sheets), en cualquier orden:
 *   - el teléfono es la columna con 8 o más dígitos,
 *   - el pedido, una columna de solo números más corta (con o sin #),
 *   - el nombre, la primera columna con letras.
 * Las líneas sin ningún número (encabezados, vacías) se ignoran en silencio.
 * Un teléfono repetido cuenta una sola vez (gana la primera línea).
 */
export function parseRecipientList(text) {
  const recipients = [];
  const invalid = [];
  let duplicates = 0;
  const seen = new Set();
  const lines = String(text ?? '').split(/\r?\n/);
  lines.forEach((rawLine, i) => {
    const line = rawLine.trim();
    if (!line || !/\d/.test(line)) return;
    const cols = line.split(/[,;\t|]+/).map(c => c.trim().replace(/^"|"$/g, '').trim()).filter(Boolean);
    let phone = null;
    let order = null;
    let name = null;
    for (const col of cols) {
      const digits = col.replace(/\D/g, '');
      const isNumeric = /^[+#()\d\s.-]+$/.test(col);
      if (!phone && isNumeric && digits.length >= PHONE_MIN_DIGITS) { phone = col; continue; }
      if (!order && /^#?\s*\d{1,7}$/.test(col)) { order = col.replace(/\D/g, ''); continue; }
      if (!name && /[a-záéíóúñü]/i.test(col)) name = col;
    }
    // Una línea con un solo número suelto con espacios ("11 5555 1234").
    if (!phone && cols.length === 1 && cols[0].replace(/\D/g, '').length >= PHONE_MIN_DIGITS) phone = cols[0];
    if (!phone) { invalid.push({ line: i + 1, text: line, reason: 'No encontré un teléfono' }); return; }
    const id = toWaContactId(phone);
    if (!id || !/^\d{10,15}$/.test(id)) { invalid.push({ line: i + 1, text: line, reason: 'Teléfono inválido' }); return; }
    if (seen.has(id)) { duplicates++; return; }
    seen.add(id);
    recipients.push({ phone: id, name: name ?? null, order: order ?? null });
  });
  return { recipients, invalid, duplicates };
}

/** Valida el listado para un envío real. */
export function assertRecipients(parsed) {
  if (parsed.recipients.length === 0) throw badRequest('El listado no tiene ningún teléfono válido');
  if (parsed.recipients.length > MAX_RECIPIENTS) {
    throw badRequest(`Máximo ${MAX_RECIPIENTS} números por aviso (el listado tiene ${parsed.recipients.length})`);
  }
}

/** Contenido que queda en el chat del cliente. El bot lo reconoce (simpliReply.js)
    para derivar a Logística si el cliente contesta con un problema. */
export function chatLogLine(templateName, recipient, text) {
  const pedido = recipient?.order ? ` pedido #${recipient.order}` : '';
  return `[Aviso logística: ${templateName}]${pedido} — ${text}`;
}
