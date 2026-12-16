import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isWithholdingRequest } from './billingRoute.js';

test('retenciones: detecta los pedidos de pago sin retenciones', () => {
  assert.ok(isWithholdingRequest('Hola! Quiero pagar por transferencia sin retenciones.'));
  assert.ok(isWithholdingRequest('el monto que habíamos transferido es menor por las retenciones'));
  assert.ok(isWithholdingRequest('con factura A y sin retención'));
  assert.ok(isWithholdingRequest('Te mando el certificado de exención'));
  assert.ok(!isWithholdingRequest('Quiero pagar por transferencia'));
  assert.ok(!isWithholdingRequest('¿Tienen stock de la mesa?'));
  assert.ok(!isWithholdingRequest(null));
});
