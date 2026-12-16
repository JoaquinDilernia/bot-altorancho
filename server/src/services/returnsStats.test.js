import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateReturns, actionTimes } from './returnsStats.js';

const D = (s) => new Date(s);
const req = (over = {}) => ({
  number: 'CW-1', kind: 'cambio', reason: 'falla', status: 'aprobada', channel: 'instagram',
  createdAt: { toDate: () => D('2026-12-16T15:56:00Z') },
  customer: { zone: 'interior' },
  returnLines: [{ sku: 'MSI043VI', name: 'Silla Vino', qty: 2, unitValue: 250000 }],
  money: { returnValue: 500000, newValue: 500000, net: 0, differenceToCollect: 0, refundPending: 0 },
  logistics: { mode: 'retiro_domicilio', cost: 0, shippingCharge: 0 },
  evidence: [{}, {}],
  history: [
    { at: '2026-12-16T15:56:00Z', action: 'created' },
    { at: '2026-12-16T17:56:00Z', action: 'approve' },
  ],
  ...over,
});

test('actionTimes: primera vez de cada acción', () => {
  const t = actionTimes(req({ history: [{ at: '2026-12-16T10:00:00Z', action: 'created' }, { at: '2026-12-16T11:00:00Z', action: 'edited' }, { at: '2026-12-16T12:00:00Z', action: 'edited' }] }));
  assert.equal(t.edited, Date.parse('2026-12-16T11:00:00Z'));
});

test('aggregateReturns: conteos, productos, plata, tiempos y pendientes', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const list = [
    req(),
    req({ number: 'CW-2', kind: 'devolucion', reason: 'disconformidad', status: 'reintegro_pendiente', channel: 'whatsapp', customer: { zone: 'amba' },
      createdAt: '2026-12-17T10:00:00Z',
      returnLines: [{ sku: 'LAM1', name: 'Lámpara', qty: 1, unitValue: 40000 }],
      money: { returnValue: 40000, newValue: 0, net: -40000, refundPending: 40000 },
      logistics: { mode: 'envio_cliente', cost: 0, shippingCharge: 0 }, evidence: [],
      history: [{ at: '2026-12-17T10:00:00Z', action: 'created' }, { at: '2026-12-17T14:00:00Z', action: 'approve' }, { at: '2026-12-19T14:00:00Z', action: 'receive' }] }),
    req({ number: 'CW-3', status: 'rechazada', createdAt: '2026-12-18T10:00:00Z', history: [{ at: '2026-12-18T10:00:00Z', action: 'created' }] }),
    req({ number: 'VIEJA', createdAt: '2026-10-01T10:00:00Z', status: 'pendiente_aprobacion', history: [{ at: '2026-10-01T10:00:00Z', action: 'created' }] }),
  ];
  const out = aggregateReturns(list, { start: D('2026-12-10T00:00:00Z'), end: D('2026-12-20T12:00:00Z'), now });
  assert.deepEqual(out.counts, { total: 3, cambio: 2, devolucion: 1, falla: 2, disconformidad: 1, rechazada: 1, derivada_local: 0 });
  assert.deepEqual(out.byChannel, { instagram: 2, whatsapp: 1 });
  assert.deepEqual(out.byZone, { interior: 2, amba: 1 });
  // La rechazada no suma productos ni plata.
  assert.equal(out.topProducts[0].sku, 'MSI043VI');
  assert.equal(out.topProducts[0].units, 2);
  assert.equal(out.topProducts[0].falla, 2);
  assert.equal(out.topProducts[1].sku, 'LAM1');
  assert.equal(out.money.returned, 540000);
  assert.equal(out.money.refunds, 40000);
  assert.equal(out.times.toApproveHours, 3); // (2 h + 4 h) / 2
  assert.equal(out.times.toReceiveHours, 48);
  // Pendientes: todas, no solo el período.
  assert.deepEqual(out.pending.toApprove, { count: 1, oldestDays: 80 });
  assert.equal(out.pending.toReceive.count, 1);
  assert.equal(out.pending.toRefund.count, 1);
  assert.equal(out.recent[0].number, 'CW-3');
  assert.equal(out.byWeek.length, 1);
  assert.deepEqual(out.byWeek[0], { week: '2026-12-14', cambio: 2, devolucion: 1, falla: 2 });
});
