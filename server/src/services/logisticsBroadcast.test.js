import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRecipientList, toLogisticsBody, resolveLogisticsParams, renderLogisticsText,
  logisticsTemplateName, assertRecipients, chatLogLine,
} from './logisticsBroadcast.js';

test('un número por línea, con formatos variados', () => {
  const { recipients, invalid } = parseRecipientList('11 5555-1234\n+54 9 11 4444 3333\n0351 15 516 3920');
  assert.deepEqual(recipients.map(r => r.phone), ['5491155551234', '5491144443333', '5493515163920']);
  assert.equal(invalid.length, 0);
});

test('columnas pegadas desde Excel: nombre, teléfono y pedido en cualquier orden', () => {
  const text = 'Nombre\tTeléfono\tPedido\nJuan Pérez\t1155551234\t60044\n#60045;María;11 4444 3333';
  const { recipients } = parseRecipientList(text);
  assert.deepEqual(recipients, [
    { phone: '5491155551234', name: 'Juan Pérez', order: '60044' },
    { phone: '5491144443333', name: 'María', order: '60045' },
  ]);
});

test('ignora encabezados y vacías, marca inválidas y cuenta duplicados', () => {
  const text = 'telefono,nombre\n\n1155551234,Juan\n541155551234,Juan otra vez\npedido 123\n';
  const { recipients, invalid, duplicates } = parseRecipientList(text);
  assert.equal(recipients.length, 1);
  assert.equal(duplicates, 1);
  assert.equal(invalid.length, 1);
  assert.equal(invalid[0].line, 5);
});

test('assertRecipients exige al menos uno', () => {
  assert.throws(() => assertRecipients({ recipients: [] }), /ningún teléfono/);
});

test('toLogisticsBody numera los datos y rechaza desconocidos', () => {
  const { body, order } = toLogisticsBody('Hola {{primer_nombre}}, tu pedido #{{pedido}} no se pudo entregar {{detalle}}. {{primer_nombre}}, te escribimos pronto.');
  assert.equal(body, 'Hola {{1}}, tu pedido #{{2}} no se pudo entregar {{3}}. {{1}}, te escribimos pronto.');
  assert.deepEqual(order, ['primer_nombre', 'pedido', 'detalle']);
  assert.throws(() => toLogisticsBody('Hola {{gastado}}.'), /desconocido/);
  assert.throws(() => toLogisticsBody('{{nombre}} hola.'), /empezar ni terminar/);
});

test('parámetros con fallbacks', () => {
  const params = resolveLogisticsParams(['primer_nombre', 'pedido', 'detalle'], { name: null, order: null }, '');
  assert.deepEqual(params, ['Cliente', '-', '-']);
  const p2 = resolveLogisticsParams(['primer_nombre', 'detalle'], { name: 'Ana  María', order: '1' }, 'por\nlluvia');
  assert.deepEqual(p2, ['Ana', 'por lluvia']);
});

test('renderLogisticsText arma el texto que ve el cliente', () => {
  const t = renderLogisticsText('Hola {{nombre}}, pedido #{{pedido}} {{detalle}}.', { name: 'Juan', order: '60044' }, 'reprogramado');
  assert.equal(t, 'Hola Juan, pedido #60044 reprogramado.');
});

test('nombre técnico válido para Meta', () => {
  assert.equal(logisticsTemplateName('Tanda no entregada (lluvia)', 'ab12'), 'logistica_tanda_no_entregada_lluvia_ab12');
  assert.match(logisticsTemplateName('', 'x1'), /^logistica_aviso_x1$/);
});

test('línea del chat', () => {
  assert.equal(chatLogLine('logistica_x', { order: '9' }, 'Hola'), '[Aviso logística: logistica_x] pedido #9 — Hola');
  assert.equal(chatLogLine('logistica_x', { order: null }, 'Hola'), '[Aviso logística: logistica_x] — Hola');
});
