// Bandejas del panel (pedido de Atención al cliente, 16/12/2026):
//   BOT       → la charla la lleva el bot (no hace falta guardar nada).
//   PREVENTA  → consultas antes de comprar que necesitan a una persona.
//   POSTVENTA → ya compró: "no recibió su pedido" o "recibió su pedido".
//   CRÍTICO   → flag aparte (`critical`), no pisa la bandeja original.
//
// El bot elige la bandeja con [BANDEJA:clave] al derivar y marca [CRITICO]
// si el cliente está muy enojado o el reclamo es grave. Sin marcador, la
// bandeja sale del motivo de la derivación (escalationReasons.js).

export const BANDEJAS = {
  preventa:             'Preventa: stock, modelos, productos, envíos o asesoramiento antes de comprar',
  postventa_no_recibio: 'Postventa — no recibió su pedido: seguimiento, demora o problema de entrega',
  postventa_recibio:    'Postventa — recibió su pedido: cambio, devolución, falla u otro reclamo',
};

const REASON_TO_BANDEJA = {
  pedido_envio:      'postventa_no_recibio',
  cambio_devolucion: 'postventa_recibio',
  reclamo:           'postventa_recibio',
  producto_stock:    'preventa',
  mayorista:         'preventa',
  pago:              'preventa',
  propuesta:         'preventa',
};

export function isBandeja(key) {
  return Object.prototype.hasOwnProperty.call(BANDEJAS, key);
}

/**
 * Bandeja por defecto cuando no vino el marcador (charlas viejas, derivaciones
 * a mano). Si el motivo no alcanza, un pedido consultado en la charla la
 * manda a postventa; si no, preventa.
 */
export function bandejaFromReason(reason, lastOrderRef = null) {
  if (reason && REASON_TO_BANDEJA[reason]) return REASON_TO_BANDEJA[reason];
  return lastOrderRef ? 'postventa_no_recibio' : 'preventa';
}

const BANDEJA_MARKER = /\[BANDEJA:\s*([a-z_]+)\s*\]/i;
const CRITICO_MARKER = /\[CR[IÍ]TICO\]/i;

/** Saca [BANDEJA:x] y [CRITICO] del texto. Clave desconocida = null. */
export function parseBandejaMarkers(text) {
  const src = String(text ?? '');
  const m = BANDEJA_MARKER.exec(src);
  const key = m ? m[1].toLowerCase() : null;
  const critical = CRITICO_MARKER.test(src);
  const cleanText = src
    .replace(new RegExp(BANDEJA_MARKER.source, 'gi'), '')
    .replace(new RegExp(CRITICO_MARKER.source, 'gi'), '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { bandeja: key && isBandeja(key) ? key : null, critical, cleanText };
}

export function bandejaPromptBlock() {
  const lines = Object.entries(BANDEJAS).map(([k, v]) => `  - ${k}: ${v}`).join('\n');
  return `IMPORTANTE — BANDEJA: Cada vez que derivás, agregá también en una línea separada [BANDEJA:clave] con una de estas claves:
${lines}
Si el cliente ya compró, es postventa aunque pregunte por otro producto. El cliente no lo ve.

IMPORTANTE — CRÍTICO: Si el cliente está muy enojado, amenaza con denunciar o escrachar, el reclamo es grave (producto roto o peligroso, cobro duplicado, pedido perdido) o ya reclamó varias veces sin solución, derivá y agregá [CRITICO] en una línea separada. No lo uses para consultas normales. El cliente no lo ve.`;
}
