// Pregunta de entrada (pedido de Atención al cliente, 16/12/2026): antes de
// que el bot conteste, el cliente dice si ya compró y si ya recibió el pedido.
// Con eso la charla queda en su bandeja (bandejas.js) desde el principio:
//   ¿Ya compraste?  No → preventa
//                   Sí → ¿Ya recibiste tu pedido?  Sí → postventa_recibio
//                                                  No → postventa_no_recibio
// Solo WhatsApp (botones). Si el cliente escribe otra cosa en lugar de
// contestar, no se lo traba: la charla sigue normal sin bandeja de entrada.

export const GATE_BOUGHT_PROMPT = '¡Hola! 👋 Para ayudarte mejor: ¿ya hiciste una compra en Alto Rancho?';
export const GATE_BOUGHT_BUTTONS = [
  { id: 'gate_bought_yes', title: 'Sí, ya compré' },
  { id: 'gate_bought_no', title: 'Todavía no' },
];
export const GATE_RECEIVED_PROMPT = '¿Ya recibiste tu pedido?';
export const GATE_RECEIVED_BUTTONS = [
  { id: 'gate_received_yes', title: 'Sí, ya lo recibí' },
  { id: 'gate_received_no', title: 'Todavía no' },
];
export const GATE_ASK_HELP = '¡Perfecto! Contame en qué te puedo ayudar 🙂';

const BUTTON_ANSWERS = {
  gate_bought_yes: { step: 'bought', answer: 'yes' },
  gate_bought_no: { step: 'bought', answer: 'no' },
  gate_received_yes: { step: 'received', answer: 'yes' },
  gate_received_no: { step: 'received', answer: 'no' },
};

export function isGateButton(interactiveId) {
  return Object.prototype.hasOwnProperty.call(BUTTON_ANSWERS, interactiveId ?? '');
}

// El fin de palabra se pide a mano: \\b no entiende las tildes ("sí") y "sillón" no es un sí.
const END = '(?=$|[\\s,.!¡?¿:;)])';
const YES_RE = new RegExp('^\\s*(s[ií]+|sip|sep|claro|obvio|correcto|afirmativo|ya|ya (lo|la|los|las)?\\s*(compr|recib)\\S*)' + END, 'i');
const NO_RE = new RegExp('^\\s*(no+|nop|todav[ií]a no|a[uú]n no|nunca|ninguna)' + END, 'i');

/** 'yes' | 'no' | null. Solo respuestas cortas: un mensaje largo es una consulta, no una respuesta. */
export function interpretAnswer(text) {
  const t = String(text ?? '').trim();
  if (!t || t.length > 40) return null;
  if (NO_RE.test(t)) return 'no';
  if (YES_RE.test(t)) return 'yes';
  return null;
}

/** Respuesta del cliente al paso actual, por botón o por texto corto. */
export function readAnswer({ step, interactiveId, text }) {
  if (interactiveId && BUTTON_ANSWERS[interactiveId]) {
    const b = BUTTON_ANSWERS[interactiveId];
    return b.step === step ? b.answer : null;
  }
  return interpretAnswer(text);
}

/**
 * Siguiente paso: { ask: 'received' } o { bandeja }.
 */
export function nextGateStep(step, answer) {
  if (step === 'bought') return answer === 'yes' ? { ask: 'received' } : { bandeja: 'preventa' };
  return { bandeja: answer === 'yes' ? 'postventa_recibio' : 'postventa_no_recibio' };
}

const NOTIFIED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function toMs(ts) {
  if (!ts) return null;
  if (ts instanceof Date) return ts.getTime();
  if (typeof ts.toDate === 'function') return ts.toDate().getTime();
  const secs = ts._seconds ?? ts.seconds;
  if (typeof secs === 'number') return secs * 1000;
  const t = new Date(ts).getTime();
  return Number.isNaN(t) ? null : t;
}

/**
 * ¿Hay que hacer la pregunta? Solo al arrancar un ciclo (charla nueva o recién
 * reabierta), nunca en medio de una charla, y no si el cliente está
 * contestando una plantilla (aviso de SimpliRoute, difusión, etc.).
 */
export function shouldAskGate({ conversation = {}, historyLength = 0, justReopened = false, botConfig = {}, now = Date.now() }) {
  if (botConfig.purchaseGate === false) return false;
  if (conversation.gate) return false;
  if (!(historyLength === 0 || justReopened)) return false;
  const notified = toMs(conversation.notifiedAt);
  const lastClient = toMs(conversation.lastClientMessageAt);
  if (notified && now - notified < NOTIFIED_WINDOW_MS && (!lastClient || lastClient < notified)) return false;
  return true;
}

const CONTEXT_LINES = {
  preventa: 'Al empezar, el cliente dijo que TODAVÍA NO compró (consulta de preventa).',
  postventa_no_recibio: 'Al empezar, el cliente dijo que YA COMPRÓ y que TODAVÍA NO RECIBIÓ su pedido.',
  postventa_recibio: 'Al empezar, el cliente dijo que YA COMPRÓ y que YA RECIBIÓ su pedido.',
};

export function gateContextLine(bandeja) {
  return CONTEXT_LINES[bandeja] ?? null;
}
