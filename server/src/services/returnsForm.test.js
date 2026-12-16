import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildFormOptions, buildFormData, buildFormState, groupSelected, formResponseToToolInput,
  buildFormDoneMessage, isAwaitingEvidence, returnsFormFlowId, formSummaryForHistory, MAX_FORM_OPTIONS,
  isInPersonChoice, inPersonMessage,
} from './returnsForm.js';
import { buildWebReturnBody, matchPurchaseLines } from './returnsFlow.js';
import { createReturnsToolRunner } from './returnsTool.js';

const PURCHASE = {
  ref: '65999', date: '2026-12-14', late: false, customerName: 'Malena Ducrey', address: 'Olivares 212, Tigre',
  returnable: [
    { purchaseLineId: 257572, sku: 'IME067CL', name: 'LAMPARA LED INALAMBRICA METAL FORMA CÚPULA CELESTE', available: 1, unitValue: 39990 },
    { purchaseLineId: 300, sku: 'SIL', name: 'Silla Tube', available: 3, unitValue: 100 },
  ],
};

test('opciones: una por unidad, título corto y nombre completo en la descripción', () => {
  const o = buildFormOptions(PURCHASE.returnable);
  assert.equal(o.length, 4);
  assert.equal(o[0].id, '257572#1');
  assert.ok(o[0].title.length <= 30);
  assert.match(o[0].description, /LAMPARA LED INALAMBRICA METAL FORMA CÚPULA CELESTE \(IME067CL\)/);
  assert.equal(o[3].id, '300#3');
  assert.match(o[3].description, /unidad 3 de 3/);
});

test('opciones: sin nada para devolver o demasiadas → null (sigue por chat)', () => {
  assert.equal(buildFormOptions([]), null);
  assert.equal(buildFormOptions([{ purchaseLineId: 1, name: 'X', available: 0 }]), null);
  assert.equal(buildFormOptions([{ purchaseLineId: 1, name: 'X', available: MAX_FORM_OPTIONS + 1 }]), null);
});

test('datos del formulario: pedido, nombre y dirección de la compra; aviso de fuera de plazo', () => {
  const d = buildFormData(PURCHASE, { contactName: 'Male' });
  assert.equal(d.titulo, 'Pedido #65999');
  assert.equal(d.nombre, 'Malena Ducrey');
  assert.equal(d.direccion, 'Olivares 212, Tigre');
  assert.match(buildFormData({ ...PURCHASE, late: true }).plazo, /fuera del plazo/);
  assert.equal(buildFormData({ ...PURCHASE, customerName: '' }, { contactName: 'Male' }).nombre, 'Male');
});

const FORM = buildFormState(PURCHASE, { ref: '65999', email: 'm@x.com', token: 't1' });

test('agrupa las unidades marcadas por línea de compra', () => {
  assert.deepEqual(groupSelected(['300#1', '300#3', '257572#1', 'xx#1'], FORM.lines), [
    { purchaseLineId: '300', nombre: 'Silla Tube', cantidad: 2 },
    { purchaseLineId: '257572', nombre: 'LAMPARA LED INALAMBRICA METAL FORMA CÚPULA CELESTE', cantidad: 1 },
  ]);
});

test('falla + mismo producto → retiro a domicilio y reemplazo con el nombre exacto', () => {
  const input = formResponseToToolInput({
    productos: ['257572#1'], tipo: 'cambio', motivo: 'falla', detalle: 'No prende',
    reemplazo: 'mismo', direccion: 'Olivares 212 depto 421, Tigre', nombre: 'Malena Ducrey', logistica: 'envio_cliente',
  }, FORM);
  assert.equal(input.logistica, 'retiro_domicilio');
  assert.equal(input.email, 'm@x.com');
  assert.deepEqual(input.reemplazo, [{ nombre: 'LAMPARA LED INALAMBRICA METAL FORMA CÚPULA CELESTE', cantidad: 1 }]);
  // y el cuerpo para el backend se arma igual que con la tool de Claude
  const productos = matchPurchaseLines(input.productos, PURCHASE.returnable);
  const body = buildWebReturnBody({ ...input, productos }, { contactId: '5491164212370' });
  assert.equal(body.tnNumber, '65999');
  assert.equal(body.logistics.payer, 'altorancho');
  assert.equal(body.customer.address, 'Olivares 212 depto 421, Tigre');
  assert.equal(body.priority, 'alta');
  assert.match(formSummaryForHistory(input), /Pedido #65999/);
});

test('disconformidad online: siempre por correo; otro producto sin detalle deja nota', () => {
  const dev = formResponseToToolInput({ productos: ['300#1'], tipo: 'devolucion', motivo: 'disconformidad', detalle: 'No me gustó', logistica: 'envio_cliente', nombre: 'Ana' }, FORM);
  assert.equal(dev.logistica, 'envio_cliente');
  assert.deepEqual(dev.reemplazo, []);
  const cam = formResponseToToolInput({ productos: ['300#1'], tipo: 'cambio', motivo: 'disconformidad', detalle: 'Color', logistica: 'envio_cliente', reemplazo: 'otro', reemplazo_detalle: 'Silla Tube negra x1', nombre: 'Ana' }, FORM);
  assert.deepEqual(cam.reemplazo, [{ nombre: 'Silla Tube negra x1', cantidad: 1 }]);
  const otro = formResponseToToolInput({ productos: ['300#1'], tipo: 'cambio', motivo: 'disconformidad', detalle: 'x', reemplazo: 'otro', nombre: 'Ana' }, FORM);
  assert.match(otro.notas, /no dijo cuál/);
});

test('falla con retiro sin dirección: se registra y queda la nota para pedirla', () => {
  const i = formResponseToToolInput({ productos: ['257572#1'], tipo: 'cambio', motivo: 'falla', detalle: 'x', logistica_falla: 'retiro_domicilio', reemplazo: 'mismo', direccion: '' }, FORM);
  assert.equal(i.direccion, 'A confirmar con el cliente');
  assert.match(i.notas, /dirección/);
});

test('ir al local: se detecta por motivo y no se registra', () => {
  assert.equal(isInPersonChoice({ motivo: 'falla', logistica_falla: 'presencial' }), true);
  assert.equal(isInPersonChoice({ motivo: 'falla', logistica_falla: 'retiro_domicilio', logistica: 'presencial' }), false);
  assert.equal(isInPersonChoice({ motivo: 'disconformidad', logistica: 'presencial' }), true);
  assert.equal(isInPersonChoice({ motivo: 'disconformidad', logistica: 'envio_cliente' }), false);
  assert.match(inPersonMessage({ nombre: 'Malena Ducrey' }), /¡Perfecto, Malena! Acercate con el producto a San Isidro \(Las Lomas\) o Belgrano/);
});

test('respuesta incompleta → error', () => {
  assert.throws(() => formResponseToToolInput({ productos: [], tipo: 'cambio', motivo: 'falla' }, FORM), /productos/);
  assert.throws(() => formResponseToToolInput({ productos: ['300#1'], tipo: 'x', motivo: 'falla' }, FORM), /cambio o devolución/);
});

test('mensaje final: número, y pide fotos solo si es falla', () => {
  const falla = buildFormDoneMessage({ number: 'CW-000002', input: { nombre_cliente: 'Malena Ducrey', motivo: 'falla' } });
  assert.match(falla, /¡Listo, Malena! Tu solicitud \*CW-000002\* quedó registrada/);
  assert.match(falla, /fotos o un video/);
  const envio = buildFormDoneMessage({ number: 'CW-3', input: { motivo: 'disconformidad', tipo: 'cambio', logistica: 'envio_cliente' } });
  assert.doesNotMatch(envio, /fotos/);
  assert.match(envio, /Domingo Savio/);
});

test('espera de evidencia: solo con solicitud y dentro del plazo', () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  assert.equal(isAwaitingEvidence({ webReturnId: 'r', returnForm: { evidenceUntil: new Date(now + 1000) } }, now), true);
  assert.equal(isAwaitingEvidence({ webReturnId: 'r', returnForm: { evidenceUntil: new Date(now - 1000) } }, now), false);
  assert.equal(isAwaitingEvidence({ returnForm: { evidenceUntil: new Date(now + 1000) } }, now), false);
  assert.equal(isAwaitingEvidence({ webReturnId: 'r', returnForm: { evidenceUntil: { _seconds: now / 1000 + 60 } } }, now), true);
});

test('flag del formulario', () => {
  assert.equal(returnsFormFlowId({}), null);
  assert.equal(returnsFormFlowId({ META_RETURNS_FLOW_ID: ' 123 ' }), '123');
});

test('el JSON del formulario parsea y sus pantallas coinciden con el código', () => {
  const flow = JSON.parse(readFileSync(new URL('../data/cambios-flow.json', import.meta.url), 'utf8'));
  assert.deepEqual(flow.screens.map(s => s.id), ['CAMBIO', 'ENTREGA', 'FOTOS']);
  const fotos = flow.screens[2].layout.children.find(c => c.type === 'PhotoPicker');
  assert.equal(fotos['min-uploaded-photos'], 1);
});

// ---- runner: buscar compra con formulario ----

function runner({ flowId = 'F1', saveFail = false } = {}) {
  const saved = [];
  const run = createReturnsToolRunner({
    client: { findPurchase: async () => PURCHASE },
    getConversation: async () => ({}),
    saveReturnRef: async () => {},
    addEvidenceIds: async () => {},
    downloadMedia: async () => ({}),
    formFlowId: () => flowId,
    saveReturnForm: async (id, state) => { if (saveFail) throw new Error('x'); saved.push({ id, state }); },
    now: () => new Date('2026-12-16T12:00:00Z'),
    log: { info: () => {}, error: () => {} },
  });
  return { run, saved };
}

test('buscar compra con formulario: deja el formulario para después de la respuesta', async () => {
  const { run, saved } = runner();
  const turn = {};
  const out = await run('buscar_compra_para_cambio', { numero_pedido: '65999', email: 'm@x.com' }, { contactId: '549', channel: 'whatsapp', turn });
  assert.match(out.resultado, /formulario/);
  assert.equal(turn.returnForm.flowId, 'F1');
  assert.equal(turn.returnForm.data.productos.length, 4);
  assert.equal(saved[0].state.token, turn.returnForm.token);
  assert.equal(saved[0].state.email, 'm@x.com');
});

test('buscar compra sin formulario, por Instagram o si falla guardar: sigue por chat', async () => {
  for (const [opts, ctx] of [
    [{ flowId: null }, { channel: 'whatsapp' }],
    [{}, { channel: 'instagram' }],
    [{ saveFail: true }, { channel: 'whatsapp' }],
  ]) {
    const { run } = runner(opts);
    const turn = {};
    const out = await run('buscar_compra_para_cambio', { numero_pedido: '65999' }, { contactId: '549', turn, ...ctx });
    assert.match(out.resultado, /purchaseLineId 257572/);
    assert.equal(turn.returnForm, undefined);
  }
});

test('no se manda otro formulario del mismo pedido si ya se mandó hace poco', async () => {
  const now = Date.parse('2026-12-16T12:00:00Z');
  const { formRecentlySent } = await import('./returnsForm.js');
  assert.equal(formRecentlySent({ ref: '65602', sentAt: new Date(now - 60_000) }, '65602', now), true);
  assert.equal(formRecentlySent({ ref: '65602', sentAt: new Date(now - 60_000), submittedAt: new Date() }, '65602', now), false);
  assert.equal(formRecentlySent({ ref: '1', sentAt: new Date(now - 60_000) }, '65602', now), false);
  assert.equal(formRecentlySent({ ref: '65602', sentAt: new Date(now - 3 * 3600_000) }, '65602', now), false);

  const run = createReturnsToolRunner({
    client: { findPurchase: async () => PURCHASE },
    getConversation: async () => ({ returnForm: { ref: '65999', sentAt: new Date(now - 60_000) } }),
    saveReturnRef: async () => {}, addEvidenceIds: async () => {}, downloadMedia: async () => ({}),
    formFlowId: () => 'F1', saveReturnForm: async () => { throw new Error('no debería guardar'); },
    now: () => new Date(now), log: { info: () => {}, error: () => {} },
  });
  const turn = {};
  const out = await run('buscar_compra_para_cambio', { numero_pedido: '65999' }, { contactId: '549', channel: 'whatsapp', turn });
  assert.match(out.resultado, /NO lo mandes de nuevo/);
  assert.equal(turn.returnForm, undefined);
});

test('fotos del formulario: lee los ids y el mensaje final las confirma', async () => {
  const { formPhotos } = await import('./returnsForm.js');
  assert.deepEqual(formPhotos({ fotos: [{ id: '36311', mime_type: 'image/jpeg', file_name: 'a.jpg', sha256: 'x' }, { file_name: 'sin id' }] }), [{ mediaId: '36311', mimeType: 'image/jpeg' }]);
  assert.deepEqual(formPhotos({ fotos: '[{"\u0069d":"9"}]' }).map(p => p.mediaId), ['9']);
  assert.deepEqual(formPhotos({}), []);
  const msg = buildFormDoneMessage({ number: 'CW-9', input: { motivo: 'falla', nombre_cliente: 'Ana' }, photos: 2 });
  assert.match(msg, /Recibimos 2 fotos/);
  assert.doesNotMatch(msg, /Mandanos por acá fotos/);
  assert.match(buildFormDoneMessage({ number: 'CW-9', input: { motivo: 'falla' }, photos: 0 }), /Mandanos por acá fotos/);
});

// ---- envío manual desde el panel ----
import {
  isWaWindowOpen, manualFormIntro, manualFormTemplateParams, buildFormTemplateObject, manualFormLookupMessage,
  returnsFormTemplateName, manualFormHistoryText,
} from './returnsForm.js';

test('isWaWindowOpen: 24 h desde el último mensaje del cliente', () => {
  const now = Date.parse('2026-12-16T20:00:00Z');
  assert.equal(isWaWindowOpen(new Date('2026-12-16T10:00:00Z'), now), true);
  assert.equal(isWaWindowOpen({ _seconds: Date.parse('2026-12-15T19:00:00Z') / 1000 }, now), false);
  assert.equal(isWaWindowOpen(null, now), false);
});

test('manualFormIntro / params: primer nombre y pedido', () => {
  assert.match(manualFormIntro({ name: 'Stefania Sivori', ref: '64216' }), /^¡Hola Stefania! .*pedido #64216/);
  assert.match(manualFormIntro({ name: '', ref: '1' }), /^¡Hola! /);
  assert.deepEqual(manualFormTemplateParams({ name: 'Ana Pérez', ref: '20610' }), ['Ana', '20610']);
  assert.deepEqual(manualFormTemplateParams({ name: '', ref: '20610' }), ['cliente', '20610']);
  assert.equal(manualFormHistoryText({ ref: '1', viaTemplate: true }), '[Formulario de cambios enviado (plantilla)] Pedido #1');
});

test('buildFormTemplateObject: cuerpo + botón flow con token y datos', () => {
  const t = buildFormTemplateObject({ template: 'formulario_cambio', params: ['Ana', '20610'], token: 'cambio:20610:1', data: { titulo: 'Pedido #20610' } });
  assert.deepEqual(t, {
    name: 'formulario_cambio', language: { code: 'es_AR' },
    components: [
      { type: 'body', parameters: [{ type: 'text', text: 'Ana' }, { type: 'text', text: '20610' }] },
      { type: 'button', sub_type: 'flow', index: '0', parameters: [{ type: 'action', action: { flow_token: 'cambio:20610:1', flow_action_data: { titulo: 'Pedido #20610' } } }] },
    ],
  });
});

test('returnsFormTemplateName y mensajes de error de la búsqueda', () => {
  assert.equal(returnsFormTemplateName({}), 'formulario_cambio');
  assert.equal(returnsFormTemplateName({ RETURNS_FORM_TEMPLATE: ' otra ' }), 'otra');
  assert.match(manualFormLookupMessage({ status: 403 }), /email/);
  assert.match(manualFormLookupMessage({ status: 404 }), /No encontré/);
});
