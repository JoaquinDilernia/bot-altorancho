// Bandejas de Conversaciones (pedido de Atención al cliente, 16/12/2026).
// Misma idea que server/src/services/bandejas.js: Bot, Crítico, Preventa y
// Postventa (no recibió / recibió). Crítico es un flag: el chat conserva su
// bandeja y sale primero en ella.

export const BANDEJA_LABELS = {
  preventa: 'Preventa',
  postventa_no_recibio: 'No recibió su pedido',
  postventa_recibio: 'Recibió su pedido',
};

export const DEFAULT_CRITICAL_WAIT_HOURS = 2;

const AR_OFFSET_MS = 3 * 60 * 60 * 1000; // Argentina = UTC-3 todo el año
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function toMs(ts) {
  if (!ts) return null;
  if (typeof ts === 'number') return ts;
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts === 'string') { const t = Date.parse(ts); return Number.isNaN(t) ? null : t; }
  const secs = ts._seconds ?? ts.seconds;
  return typeof secs === 'number' ? secs * 1000 : null;
}

export function isClosed(conv) {
  const s = conv?.status;
  return s === 'resolved' || s === 'bot_archived';
}

// Derivadas a Facturación (ej. pagos sin retenciones): las atiende
// Facturación desde Mis casos, no ocupan las bandejas de Atención.
export const BILLING_DEPARTMENT = 'facturacion';

/** 'archived' | 'bot' | 'facturacion' | una clave de BANDEJA_LABELS. */
export function inboxOf(conv) {
  if (isClosed(conv)) return 'archived';
  if (!conv?.humanMode && conv?.status !== 'escalated') return 'bot';
  if (conv?.assignedTo === BILLING_DEPARTMENT) return BILLING_DEPARTMENT;
  return BANDEJA_LABELS[conv?.bandeja] ? conv.bandeja : 'preventa';
}

export function isPostventa(inbox) {
  return inbox === 'postventa_no_recibio' || inbox === 'postventa_recibio';
}

/**
 * Milisegundos de horario de atención (hora Argentina) entre `startMs` y
 * `endMs`. Así una charla que entró de noche no amanece "crítica".
 */
export function businessMsBetween(startMs, endMs, cfg = {}) {
  if (startMs == null || endMs == null || endMs <= startMs) return 0;
  const startH = cfg.businessHoursStart ?? 9;
  const endH = cfg.businessHoursEnd ?? 18;
  const days = cfg.businessDays ?? [1, 2, 3, 4, 5];
  const a = startMs - AR_OFFSET_MS; // "hora local" expresada como UTC
  const b = endMs - AR_OFFSET_MS;
  let total = 0;
  // Máximo 60 días hacia atrás: alcanza de sobra para pasar cualquier umbral.
  let day = Math.max(Math.floor(a / DAY_MS), Math.floor(b / DAY_MS) - 60) * DAY_MS;
  for (; day <= b; day += DAY_MS) {
    if (!days.includes(new Date(day).getUTCDay())) continue;
    const open = Math.max(day + startH * HOUR_MS, a);
    const close = Math.min(day + endH * HOUR_MS, b);
    if (close > open) total += close - open;
  }
  return total;
}

/** Desde cuándo espera a alguien del equipo (null si no espera). */
export function waitingSinceMs(conv) {
  if (isClosed(conv) || inboxOf(conv) === 'bot') return null;
  const since = toMs(conv.waitingSince);
  if (since) return since;
  // Recién derivada: el cliente escribió antes de pasar a humano, así que
  // waitingSince todavía no existe. Espera desde la derivación hasta que
  // alguien conteste.
  return conv.firstAgentResponseAt ? null : toMs(conv.escalatedAt);
}

/**
 * Crítico = lo marcó el bot o un agente, mandó 4+ mensajes seguidos (server),
 * o lleva más de `criticalWaitHours` de horario de atención esperando.
 */
export function isCritical(conv, cfg = {}, now = Date.now()) {
  if (isClosed(conv) || inboxOf(conv) === BILLING_DEPARTMENT) return false;
  if (conv?.critical) return true;
  const hours = Number(cfg.criticalWaitHours) > 0 ? Number(cfg.criticalWaitHours) : DEFAULT_CRITICAL_WAIT_HOURS;
  const since = waitingSinceMs(conv);
  return since != null && businessMsBetween(since, now, cfg) >= hours * HOUR_MS;
}

/** Más antiguas (las que más esperan) primero. Las que no esperan, al final. */
export function byOldestWaiting(a, b) {
  const wa = waitingSinceMs(a) ?? Infinity;
  const wb = waitingSinceMs(b) ?? Infinity;
  return wa - wb;
}

/**
 * Pestaña Equipo (admin y Atención): charlas abiertas en manos de una persona,
 * agrupadas por área/agente asignado, con los mensajes sin leer acumulados.
 * Ordenadas por más mensajes sin leer.
 */
export function isTeamConv(conv) {
  return !isClosed(conv) && !!conv?.humanMode && !!conv?.assignedTo;
}

export function teamAreas(conversations = [], nameMap = {}) {
  const areas = new Map();
  for (const c of conversations) {
    if (!isTeamConv(c)) continue;
    const key = c.assignedTo;
    if (!areas.has(key)) areas.set(key, { key, label: nameMap[key] ?? key, chats: 0, unread: 0 });
    const a = areas.get(key);
    a.chats++;
    a.unread += Number(c.unread) > 0 ? Number(c.unread) : 0;
  }
  return [...areas.values()].sort((x, y) => y.unread - x.unread || y.chats - x.chats || x.label.localeCompare(y.label));
}
