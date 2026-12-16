// Pagos sin retenciones (empresas que transfieren y les retienen impuestos):
// los resuelve Facturación, así que se derivan directo sin pasar por el bot
// ni por la pregunta de entrada. Pedido del 16/12/2026: entraban muchos a Preventa.

export const BILLING_DEPARTMENT = 'facturacion';

export const BILLING_HANDOFF_MESSAGE = '¡Hola! Para el pago por transferencia sin retenciones te paso con nuestro equipo de Facturación, que te va a indicar cómo hacerlo. En breve te escriben por acá 🙂';

const WITHHOLDING = /retenci[oó]n|retenciones|\bretienen\b|\bretuvieron\b|certificado de exenci[oó]n|exento de (?:iibb|ganancias|iva)/i;

export function isWithholdingRequest(text) {
  return WITHHOLDING.test(String(text ?? ''));
}
