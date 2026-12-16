import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interpretAnswer, readAnswer, nextGateStep, shouldAskGate, isGateButton } from './purchaseGate.js';

test('interpreta respuestas cortas', () => {
  for (const t of ['si', 'Sí', 'siii', 'sí, ya compré', 'ya', 'claro', 'ya lo recibí']) assert.equal(interpretAnswer(t), 'yes', t);
  for (const t of ['no', 'No todavía', 'todavía no', 'aun no', 'nop']) assert.equal(interpretAnswer(t), 'no', t);
  for (const t of ['hola', 'quiero saber el precio de la silla tube', '', 'nota de crédito', 'sillón']) assert.equal(interpretAnswer(t), null, t);
  assert.equal(interpretAnswer('sí, pero quiero saber si me llega antes de navidad porque es un regalo'), null);
});

test('botones solo valen para su paso', () => {
  assert.equal(readAnswer({ step: 'bought', interactiveId: 'gate_bought_yes' }), 'yes');
  assert.equal(readAnswer({ step: 'received', interactiveId: 'gate_bought_yes' }), null);
  assert.equal(readAnswer({ step: 'received', interactiveId: 'gate_received_no' }), 'no');
  assert.equal(readAnswer({ step: 'bought', text: 'no' }), 'no');
  assert.equal(isGateButton('gate_received_yes'), true);
  assert.equal(isGateButton('menu_stock'), false);
});

test('árbol de bandejas', () => {
  assert.deepEqual(nextGateStep('bought', 'no'), { bandeja: 'preventa' });
  assert.deepEqual(nextGateStep('bought', 'yes'), { ask: 'received' });
  assert.deepEqual(nextGateStep('received', 'yes'), { bandeja: 'postventa_recibio' });
  assert.deepEqual(nextGateStep('received', 'no'), { bandeja: 'postventa_no_recibio' });
});

test('cuándo preguntar', () => {
  const now = Date.UTC(2026, 11, 16, 15);
  assert.equal(shouldAskGate({ historyLength: 0, now }), true);
  assert.equal(shouldAskGate({ historyLength: 5, now }), false, 'charla en curso');
  assert.equal(shouldAskGate({ historyLength: 5, justReopened: true, now }), true);
  assert.equal(shouldAskGate({ historyLength: 0, botConfig: { purchaseGate: false }, now }), false);
  assert.equal(shouldAskGate({ historyLength: 0, conversation: { gate: { step: 'done' } }, now }), false);
  // contesta un aviso de SimpliRoute / difusión de ayer
  const notifiedAt = new Date(now - 24 * 3600e3);
  assert.equal(shouldAskGate({ historyLength: 3, justReopened: true, conversation: { notifiedAt }, now }), false);
  // ya había contestado ese aviso antes → charla nueva normal
  const lastClientMessageAt = new Date(now - 3600e3);
  assert.equal(shouldAskGate({ historyLength: 3, justReopened: true, conversation: { notifiedAt, lastClientMessageAt }, now }), true);
});
