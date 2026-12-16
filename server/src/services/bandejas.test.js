import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBandejaMarkers, bandejaFromReason, isBandeja } from './bandejas.js';

test('saca [BANDEJA:x] y [CRITICO] y deja el texto limpio', () => {
  const r = parseBandejaMarkers('Te paso con el equipo.\n[ESCALAR_ATENCION]\n[BANDEJA:postventa_recibio]\n[CRITICO]');
  assert.equal(r.bandeja, 'postventa_recibio');
  assert.equal(r.critical, true);
  assert.equal(r.cleanText, 'Te paso con el equipo.\n[ESCALAR_ATENCION]');
});

test('acepta CRÍTICO con tilde y mayúsculas raras', () => {
  const r = parseBandejaMarkers('hola [crítico] [Bandeja:Preventa]');
  assert.equal(r.critical, true);
  assert.equal(r.bandeja, 'preventa');
  assert.equal(r.cleanText, 'hola');
});

test('bandeja desconocida = null, sin marcadores no toca nada', () => {
  assert.equal(parseBandejaMarkers('[BANDEJA:cualquiera]').bandeja, null);
  const r = parseBandejaMarkers('Hola, ¿cómo estás?');
  assert.deepEqual(r, { bandeja: null, critical: false, cleanText: 'Hola, ¿cómo estás?' });
});

test('bandeja por motivo y por pedido consultado', () => {
  assert.equal(bandejaFromReason('pedido_envio'), 'postventa_no_recibio');
  assert.equal(bandejaFromReason('cambio_devolucion'), 'postventa_recibio');
  assert.equal(bandejaFromReason('producto_stock'), 'preventa');
  assert.equal(bandejaFromReason('pide_humano'), 'preventa');
  assert.equal(bandejaFromReason('pide_humano', '54123'), 'postventa_no_recibio');
  assert.equal(bandejaFromReason(null, null), 'preventa');
});

test('isBandeja', () => {
  assert.equal(isBandeja('preventa'), true);
  assert.equal(isBandeja('toString'), false);
});
