import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReturnsToolRunner, returnKey } from './returnsTool.js';
import { PosReturnsError } from './posReturns.js';

const PHONE = '5491155550000';
const PURCHASE = {
  ref: '20610', date: '2026-12-01', late: false, customerName: 'Ana Pérez',
  returnable: [{ purchaseLineId: 11, sku: 'SIL', name: 'Silla Tube Verde', available: 2, unitValue: 100 }],
};

function setup({ conv = {}, client = {}, media = {} } = {}) {
  const calls = { find: [], web: [], local: [], upload: [], saved: [], evidenceIds: [] };
  const deps = {
    client: {
      findPurchase: async (q) => { calls.find.push(q); return PURCHASE; },
      createWebReturn: async (b) => { calls.web.push(b); return { id: 'r1', number: 'CW-000123', status: 'pendiente_aprobacion', duplicate: false }; },
      createLocalReturn: async (b) => { calls.local.push(b); return { id: 'r2', number: 'CW-000124', status: 'pendiente_aprobacion', duplicate: false }; },
      uploadEvidence: async (id, f) => { calls.upload.push({ id, ...f }); return { evidence: calls.upload.length }; },
      ...client,
    },
    getConversation: async () => conv,
    saveReturnRef: async (id, f) => { calls.saved.push({ id, ...f }); },
    addEvidenceIds: async (id, ids) => { calls.evidenceIds.push(...ids); },
    downloadMedia: async (mediaId) => media[mediaId] ?? { buffer: Buffer.from(`img-${mediaId}`), mimeType: 'image/jpeg' },
    readStoredMedia: async (path) => ({ buffer: Buffer.from(`ig-${path}`), mimeType: 'image/jpeg' }),
    waitForEvidence: true,
    now: () => new Date('2026-12-16T12:00:00Z'),
    log: { info: () => {}, error: () => {} },
  };
  return { run: createReturnsToolRunner(deps), calls };
}

const webInput = {
  canal_compra: 'web', numero_pedido: '20610', tipo: 'cambio', motivo: 'falla', detalle_motivo: 'Pata rota',
  productos: [{ nombre: 'Silla Tube Verde', color: 'verde', cantidad: 1, motivo: 'pata rota' }],
  reemplazo: [{ nombre: 'Silla Tube Verde', color: 'verde', cantidad: 1 }],
  logistica: 'retiro_domicilio', direccion: 'Calle 123, San Isidro', nombre_cliente: 'Ana Pérez',
};
const ctx = { contactId: PHONE, channel: 'whatsapp' };

test('buscar_compra_para_cambio: pasa teléfono y email, devuelve texto para Claude', async () => {
  const { run, calls } = setup();
  const out = await run('buscar_compra_para_cambio', { numero_pedido: '#20610', email: 'a@b.com' }, ctx);
  assert.deepEqual(calls.find, [{ ref: '20610', phone: PHONE, email: 'a@b.com' }]);
  assert.match(out.resultado, /purchaseLineId 11/);
});

test('buscar_compra_para_cambio: 403 pide email, 404 pide revisar el número, 5xx error', async () => {
  const fail = (status) => setup({ client: { findPurchase: async () => { throw new PosReturnsError('x', { status, code: 'http' }); } } }).run;
  assert.match((await fail(403)('buscar_compra_para_cambio', { numero_pedido: '1' }, ctx)).resultado, /email/);
  assert.match((await fail(404)('buscar_compra_para_cambio', { numero_pedido: '1' }, ctx)).resultado, /No encontré/);
  assert.match((await fail(500)('buscar_compra_para_cambio', { numero_pedido: '1' }, ctx)).error, /cambio_devolucion/);
});

test('registrar web: relee la compra, completa purchaseLineId, guarda la referencia y sube la evidencia del ciclo', async () => {
  const conv = {
    cycleStartedAt: new Date('2026-12-15T00:00:00Z'),
    messages: [
      { role: 'user', mediaType: 'image', mediaId: 'viejo', timestamp: new Date('2026-12-01T00:00:00Z') },
      { role: 'user', mediaType: 'image', mediaId: 'f1', timestamp: new Date('2026-12-16T10:00:00Z') },
      { role: 'user', mediaType: 'video', mediaId: 'v1', timestamp: new Date('2026-12-16T10:01:00Z') },
      { role: 'user', mediaType: 'video', mediaId: 'v3gp', timestamp: new Date('2026-12-16T10:02:00Z') },
    ],
  };
  const { run, calls } = setup({ conv, media: { v1: { buffer: Buffer.from('vid'), mimeType: 'video/mp4' }, v3gp: { buffer: Buffer.from('x'), mimeType: 'video/3gpp' } } });
  const out = await run('registrar_cambio_devolucion', webInput, ctx);
  assert.equal(calls.web.length, 1);
  assert.equal(calls.web[0].returnLines[0].purchaseLineId, 11);
  assert.equal(calls.web[0].tnNumber, '20610');
  assert.equal(calls.web[0].priority, 'alta');
  assert.deepEqual(calls.saved, [{ id: PHONE, webReturnId: 'r1', webReturnNumber: 'CW-000123', webReturnKey: 'web:20610', webReturnAt: new Date('2026-12-16T12:00:00Z') }]);
  assert.deepEqual(calls.upload.map(u => [u.id, u.mimetype, Buffer.from(u.base64, 'base64').toString()]), [
    ['r1', 'image/jpeg', 'img-f1'],
    ['r1', 'video/mp4', 'vid'],
  ]);
  assert.deepEqual(calls.evidenceIds, ['f1', 'v1']);
  assert.match(out.resultado, /CW-000123/);
  assert.match(out.resultado, /No prometas/);
  assert.equal(out.error, undefined);
});

test('registrar web: producto que no está en la compra → error para Claude, sin crear', async () => {
  const { run, calls } = setup();
  const out = await run('registrar_cambio_devolucion', { ...webInput, productos: [{ nombre: 'Lámpara', cantidad: 1 }] }, ctx);
  assert.match(out.error, /No pude identificar "Lámpara"/);
  assert.equal(calls.web.length, 0);
});

test('registrar web: error 400 del backend se le explica a Claude', async () => {
  const { run } = setup({ client: { createWebReturn: async () => { throw new PosReturnsError('Sistema de cambios: Solo se puede devolver 1', { status: 400, code: 'http' }); } } });
  const out = await run('registrar_cambio_devolucion', webInput, ctx);
  assert.match(out.error, /no aceptó la solicitud: Sistema de cambios: Solo se puede devolver 1/);
});

test('registrar local: no se registra, se resuelve en el local', async () => {
  const { run, calls } = setup();
  const out = await run('registrar_cambio_devolucion', {
    canal_compra: 'local', tipo: 'cambio', motivo: 'disconformidad', detalle_motivo: 'No le gustó',
    productos: [{ nombre: 'Lámpara Sol', cantidad: 1 }], reemplazo: [{ nombre: 'Lámpara Luna', cantidad: 1 }], nombre_cliente: 'Juan',
  }, { contactId: 'ig-1', channel: 'instagram' });
  assert.equal(calls.local.length, 0);
  assert.equal(calls.web.length, 0);
  assert.match(out.error, /no se registran/);
});

test('registrar dos veces en el mismo ciclo: no crea otra, solo sube fotos nuevas', async () => {
  const conv = {
    cycleStartedAt: new Date('2026-12-15T00:00:00Z'),
    webReturnId: 'r1', webReturnNumber: 'CW-000123', webReturnKey: 'web:20610', webReturnAt: new Date('2026-12-16T11:00:00Z'),
    webReturnEvidenceIds: ['f1'],
    messages: [
      { role: 'user', mediaType: 'image', mediaId: 'f1', timestamp: new Date('2026-12-16T10:00:00Z') },
      { role: 'user', mediaType: 'image', mediaId: 'f2', timestamp: new Date('2026-12-16T11:30:00Z') },
    ],
  };
  const { run, calls } = setup({ conv });
  const out = await run('registrar_cambio_devolucion', webInput, ctx);
  assert.equal(calls.web.length, 0);
  assert.equal(calls.find.length, 0);
  assert.deepEqual(calls.saved, []);
  assert.deepEqual(calls.upload.map(u => u.id), ['r1']);
  assert.deepEqual(calls.evidenceIds, ['f2']);
  assert.match(out.resultado, /Ya había una solicitud abierta para esta charla: CW-000123/);
});

test('returnKey', () => {
  assert.equal(returnKey({ canal_compra: 'web', numero_pedido: '#123' }), 'web:123');
  assert.equal(returnKey({ canal_compra: 'web' }), null);
  assert.equal(returnKey({ canal_compra: 'local' }), 'local');
  assert.equal(returnKey({}), null);
});

test('tool desconocida', async () => {
  const { run } = setup();
  assert.match((await run('otra', {}, ctx)).error, /desconocida/);
});

test('instagram: falla sin foto no se registra; con foto de IG (storagePath) se registra y se adjunta', async () => {
  const igCtx = { contactId: '1849', channel: 'instagram' };
  const sin = setup({ conv: { cycleStartedAt: new Date('2026-12-16T00:00:00Z'), messages: [{ role: 'user', content: 'hola', timestamp: new Date('2026-12-16T10:00:00Z') }] } });
  const out1 = await sin.run('registrar_cambio_devolucion', webInput, igCtx);
  assert.match(out1.error, /foto/);
  assert.equal(sin.calls.web.length, 0);

  const disc = await sin.run('registrar_cambio_devolucion', { ...webInput, motivo: 'disconformidad', logistica: 'envio_cliente' }, igCtx);
  assert.equal(disc.error, undefined);

  const con = setup({ conv: { cycleStartedAt: new Date('2026-12-16T00:00:00Z'), messages: [
    { role: 'user', mediaType: 'image', mediaId: null, storagePath: 'media/2026-12/a.jpg', timestamp: new Date('2026-12-16T10:00:00Z') },
  ] } });
  const out2 = await con.run('registrar_cambio_devolucion', webInput, igCtx);
  assert.equal(out2.error, undefined);
  assert.equal(con.calls.web.length, 1);
  assert.deepEqual(con.calls.upload.map(u => Buffer.from(u.base64, 'base64').toString()), ['ig-media/2026-12/a.jpg']);
  assert.deepEqual(con.calls.evidenceIds, ['storage:media/2026-12/a.jpg']);
});

test('whatsapp: la falla no exige foto en el registro (la pide el formulario)', async () => {
  const { run, calls } = setup({ conv: { messages: [] } });
  const out = await run('registrar_cambio_devolucion', webInput, ctx);
  assert.equal(out.error, undefined);
  assert.equal(calls.web.length, 1);
});

test('prepareManualForm: valida la compra, guarda el estado y devuelve los datos del formulario', async () => {
  const saved = [];
  const { run, calls } = setup();
  // setup() no trae formFlowId ni saveReturnForm: se arma uno con esas deps.
  const run2 = createReturnsToolRunner({
    client: { findPurchase: async (q) => { calls.find.push(q); return PURCHASE; } },
    formFlowId: () => 'FLOW1',
    saveReturnForm: async (id, s) => { saved.push({ id, ...s }); },
    now: () => new Date('2026-12-16T12:00:00Z'),
    log: { info: () => {}, error: () => {} },
  });
  const out = await run2.prepareManualForm(PHONE, { ref: '#20610', contactName: 'Ana' });
  assert.deepEqual(calls.find, [{ ref: '20610', phone: PHONE, email: undefined }]);
  assert.equal(out.flowId, 'FLOW1');
  assert.equal(out.ref, '20610');
  assert.equal(out.data.productos.length, 2);
  assert.equal(saved[0].token, out.token);
  assert.equal(saved[0].ref, '20610');
  assert.equal(typeof run.prepareManualForm, 'function');
});

test('prepareManualForm: errores claros (sin formulario, sin pedido, teléfono no coincide)', async () => {
  const base = { saveReturnForm: async () => {}, log: { info: () => {}, error: () => {} } };
  const off = createReturnsToolRunner({ ...base, client: {}, formFlowId: () => null });
  await assert.rejects(off.prepareManualForm(PHONE, { ref: '1' }), { name: 'ReturnsInputError', message: /no está activo/ });
  const on = (findPurchase) => createReturnsToolRunner({ ...base, client: { findPurchase }, formFlowId: () => 'F' });
  await assert.rejects(on(async () => PURCHASE).prepareManualForm(PHONE, { ref: '' }), { message: /Falta el número/ });
  await assert.rejects(on(async () => { throw new PosReturnsError('x', { status: 403, code: 'http' }); }).prepareManualForm(PHONE, { ref: '5' }), { message: /email/ });
  await assert.rejects(on(async () => ({ ...PURCHASE, returnable: [] })).prepareManualForm(PHONE, { ref: '5' }), { message: /no tiene productos/ });
});
