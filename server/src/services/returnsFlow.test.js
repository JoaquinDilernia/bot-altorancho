import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  returnsFlowMode, isReturnsFlowOn, buildReturnsFlowInstructions, RETURNS_TOOLS,
  buildWebReturnBody, buildLocalReturnBody, ReturnsInputError, resolvePriority, logisticsFor,
  matchPurchaseLines, pickEvidenceMessages, normalizeEvidenceMime, buildRegistrationResult,
  formatPurchaseForClaude, normalizeOrderRef,
} from './returnsFlow.js';

const PHONE = '5491155550000';

test('flag: apagado por defecto y ante valores desconocidos', () => {
  assert.equal(returnsFlowMode({}), 'off');
  assert.equal(returnsFlowMode({ WEB_RETURNS_ENABLED: 'true' }), 'off');
  assert.equal(returnsFlowMode({ WEB_RETURNS_ENABLED: ' ON ' }), 'on');
  assert.equal(isReturnsFlowOn(PHONE, {}), false);
  assert.equal(isReturnsFlowOn(PHONE, { WEB_RETURNS_ENABLED: 'off', WEB_RETURNS_TEST_PHONES: PHONE }), false);
});

test('flag: test solo para los teléfonos de la lista (canonicalizados)', () => {
  const env = { WEB_RETURNS_ENABLED: 'test', WEB_RETURNS_TEST_PHONES: ' 541155550000 , 5491166660000' };
  assert.equal(isReturnsFlowOn(PHONE, env), true, 'sin el 9 en la lista igual matchea');
  assert.equal(isReturnsFlowOn('5491166660000', env), true);
  assert.equal(isReturnsFlowOn('5491177770000', env), false);
  assert.equal(isReturnsFlowOn(null, env), false);
  assert.equal(isReturnsFlowOn(PHONE, { WEB_RETURNS_ENABLED: 'test' }), false, 'test sin lista = nadie');
});

test('flag: on para todos', () => {
  assert.equal(isReturnsFlowOn('5491177770000', { WEB_RETURNS_ENABLED: 'on' }), true);
  assert.equal(isReturnsFlowOn('17841400000000000', { WEB_RETURNS_ENABLED: 'on' }), true, 'Instagram también');
});

test('instrucciones: Alcorta nunca se ofrece como lugar de cambio', () => {
  const text = buildReturnsFlowInstructions();
  const alcortaLines = text.split('\n').filter(l => /alcorta/i.test(l));
  assert.ok(alcortaLines.length > 0);
  for (const line of alcortaLines) {
    assert.match(line, /\b(NO|nunca|no)\b/, `línea con Alcorta sin negación: ${line}`);
  }
  assert.match(text, /Alcorta NO hace cambios: nunca lo ofrezcas/);
  assert.match(text, /San Isidro \(Las Lomas\) y Belgrano/);
});

test('instrucciones: anulan el formulario de la KB y no prometen aprobación ni fechas', () => {
  const text = buildReturnsFlowInstructions();
  assert.match(text, /REEMPLAZAN cualquier cosa que diga la sección "INFORMACIÓN DE LA TIENDA"/);
  assert.match(text, /NO mandes el formulario de Google/);
  assert.ok(!/forms\.gle/.test(text), 'no incluye el link del formulario');
  assert.match(text, /NUNCA prometas que se va a aprobar/);
  assert.match(text, /Domingo Savio 3011, Las Lomas de San Isidro/);
  assert.match(text, /30 días hábiles/);
  assert.match(text, /"critica"/);
});

test('tools: nombres y esquemas', () => {
  assert.deepEqual(RETURNS_TOOLS.map(t => t.name), ['buscar_compra_para_cambio', 'registrar_cambio_devolucion']);
  const reg = RETURNS_TOOLS[1].input_schema;
  assert.deepEqual(reg.properties.canal_compra.enum, ['web', 'local']);
  assert.deepEqual(reg.properties.logistica.enum, ['retiro_domicilio', 'envio_cliente', 'derivado_local']);
  assert.deepEqual(reg.properties.prioridad.enum, ['critica', 'alta', 'normal']);
  for (const t of RETURNS_TOOLS) JSON.stringify(t); // serializable
});

const webInput = {
  canal_compra: 'web', numero_pedido: '#20610', email: 'Ana@Mail.com', tipo: 'cambio', motivo: 'falla',
  detalle_motivo: 'Llegó con una pata rota', notas: 'Tiene perro',
  productos: [{ nombre: 'Silla Tube', color: 'verde', cantidad: 2, motivo: 'pata rota', purchaseLineId: 'L1' }],
  reemplazo: [{ nombre: 'Silla Tube', color: 'verde', cantidad: 2 }],
  logistica: 'retiro_domicilio', direccion: 'Av. Siempre Viva 742, San Isidro', nombre_cliente: 'Ana Pérez',
};

test('cuerpo web: mapea todo al contrato del backend', () => {
  const body = buildWebReturnBody(webInput, { contactId: PHONE, channel: 'whatsapp' });
  assert.deepEqual(body, {
    channel: 'whatsapp',
    botConversationId: PHONE,
    tnNumber: '20610',
    phone: PHONE,
    email: 'Ana@Mail.com',
    kind: 'cambio',
    reason: 'falla',
    reasonNote: 'Llegó con una pata rota — Notas: Tiene perro',
    returnLines: [{ purchaseLineId: 'L1', qty: 2, color: 'verde', reasonNote: 'pata rota' }],
    requestedNewLines: [{ name: 'Silla Tube', color: 'verde', qty: 2 }],
    logistics: { mode: 'retiro_domicilio', payer: 'altorancho' },
    customer: { name: 'Ana Pérez', phone: PHONE, address: 'Av. Siempre Viva 742, San Isidro', zone: 'amba' },
    priority: 'alta',
  });
});

test('cuerpo web: validaciones legibles', () => {
  const ctx = { contactId: PHONE, channel: 'whatsapp' };
  assert.throws(() => buildWebReturnBody({ ...webInput, reemplazo: [] }, ctx), /falta qué quiere a cambio/);
  assert.throws(() => buildWebReturnBody({ ...webInput, direccion: '' }, ctx), /dirección/);
  assert.throws(() => buildWebReturnBody({ ...webInput, numero_pedido: '' }, ctx), /número de pedido/);
  assert.throws(() => buildWebReturnBody({ ...webInput, logistica: 'otra' }, ctx), /logística/);
  assert.throws(() => buildWebReturnBody({ ...webInput, nombre_cliente: ' ' }, ctx), /nombre y apellido/);
  assert.throws(() => buildWebReturnBody({ ...webInput, productos: [{ nombre: 'X', cantidad: 1 }] }, ctx), /buscar_compra_para_cambio/);
  assert.throws(() => buildWebReturnBody({ ...webInput, tipo: 'regalo' }, ctx), ReturnsInputError);
});

test('cuerpo web: devolución sin reemplazo, Instagram sin teléfono, disconformidad paga el cliente', () => {
  const body = buildWebReturnBody({
    ...webInput, tipo: 'devolucion', motivo: 'disconformidad', reemplazo: [{ nombre: 'Otra', cantidad: 1 }],
    logistica: 'derivado_local', direccion: '', notas: '', zona: 'interior',
  }, { contactId: 'ig-123', channel: 'instagram' });
  assert.deepEqual(body.requestedNewLines, []);
  assert.equal(body.phone, '');
  assert.equal(body.customer.phone, '');
  assert.equal(body.customer.zone, 'interior');
  assert.deepEqual(body.logistics, { mode: 'derivado_local', payer: 'cliente' });
  assert.equal(body.priority, 'normal');
  assert.equal(body.reasonNote, 'Llegó con una pata rota');
});

const localInput = {
  canal_compra: 'local', local_compra: 'Belgrano', motivo_no_puede_ir_al_local: 'Vive en Mar del Plata',
  tipo: 'cambio', motivo: 'disconformidad', detalle_motivo: 'No combina', prioridad: 'critica',
  productos: [{ nombre: 'Mesa Nova', color: 'natural', cantidad: 1, motivo: 'no combina' }],
  reemplazo: [{ nombre: 'Mesa Nova', color: 'negra' }],
  nombre_cliente: 'Juan Gómez',
};

test('cuerpo local (CAMBIO LOCAL): mapea al contrato de /local', () => {
  const body = buildLocalReturnBody(localInput, { contactId: PHONE, channel: 'whatsapp' });
  assert.deepEqual(body, {
    channel: 'whatsapp',
    botConversationId: PHONE,
    phone: PHONE,
    customer: { name: 'Juan Gómez', phone: PHONE },
    localName: 'Belgrano',
    localReason: 'Vive en Mar del Plata',
    kind: 'cambio',
    reason: 'disconformidad',
    reasonNote: 'No combina',
    returnLines: [{ name: 'Mesa Nova', color: 'natural', qty: 1, reasonNote: 'no combina' }],
    requestedNewLines: [{ name: 'Mesa Nova', color: 'negra', qty: 1 }],
    priority: 'critica',
  });
});

test('cuerpo local: Alcorta sin motivo usa el motivo por defecto; los demás lo exigen; no hay devolución', () => {
  const ctx = { contactId: PHONE };
  const alcorta = buildLocalReturnBody({ ...localInput, local_compra: 'Alcorta', motivo_no_puede_ir_al_local: '' }, ctx);
  assert.match(alcorta.localReason, /Alcorta/);
  assert.throws(() => buildLocalReturnBody({ ...localInput, motivo_no_puede_ir_al_local: '' }, ctx), /no puede hacer el cambio en el local/);
  assert.throws(() => buildLocalReturnBody({ ...localInput, local_compra: '' }, ctx), /en qué local/);
  assert.throws(() => buildLocalReturnBody({ ...localInput, tipo: 'devolucion' }, ctx), /solo se hacen cambios/);
});

test('prioridad y logística', () => {
  assert.equal(resolvePriority(undefined, 'falla'), 'alta');
  assert.equal(resolvePriority('', 'disconformidad'), 'normal');
  assert.equal(resolvePriority('CRITICA', 'disconformidad'), 'critica');
  assert.equal(resolvePriority('urgente', 'disconformidad'), 'normal');
  assert.deepEqual(logisticsFor('envio_cliente', 'falla'), { mode: 'envio_cliente', payer: 'cliente' });
  assert.deepEqual(logisticsFor('derivado_local', 'falla'), { mode: 'derivado_local', payer: 'altorancho' });
  assert.equal(normalizeOrderRef(' #20 610 '), '20610');
});

test('matchPurchaseLines: por id, por nombre y error si es ambiguo', () => {
  const returnable = [
    { purchaseLineId: 11, name: 'Silla Tube Verde' },
    { purchaseLineId: 12, name: 'Mesa Nova' },
    { purchaseLineId: 13, name: 'Mesa Nova Ratona' },
  ];
  const out = matchPurchaseLines([
    { nombre: 'x', cantidad: 1, purchaseLineId: '12' },
    { nombre: 'silla tube verde', cantidad: 1 },
    { nombre: 'Mesa Nova', cantidad: 1 },
  ], returnable);
  assert.deepEqual(out.map(p => p.purchaseLineId), [12, 11, 12]);
  assert.throws(() => matchPurchaseLines([{ nombre: 'Lámpara', cantidad: 1 }], returnable), /No pude identificar "Lámpara".*Silla Tube Verde/);
  assert.throws(() => matchPurchaseLines([{ nombre: 'Nova', cantidad: 1 }], returnable), ReturnsInputError);
});

test('evidencia: solo fotos/videos del ciclo con mediaId, sin repetir, máximo 10', () => {
  const cycle = new Date('2026-12-10T00:00:00Z');
  const at = (d) => ({ _seconds: Date.parse(d) / 1000 });
  const messages = [
    { role: 'user', mediaType: 'image', mediaId: 'old', timestamp: at('2026-12-01T00:00:00Z') },
    { role: 'user', mediaType: 'image', mediaId: 'a', timestamp: at('2026-12-11T00:00:00Z') },
    { role: 'assistant', mediaType: 'image', mediaId: 'bot', timestamp: at('2026-12-11T00:00:00Z') },
    { role: 'user', mediaType: 'audio', mediaId: 'aud', timestamp: at('2026-12-11T00:00:00Z') },
    { role: 'user', mediaType: 'image', mediaId: null, timestamp: at('2026-12-11T00:00:00Z') },
    { role: 'user', mediaType: 'video', mediaId: 'v', timestamp: new Date('2026-12-12T00:00:00Z') },
    { role: 'user', mediaType: 'image', mediaId: 'done', timestamp: at('2026-12-12T00:00:00Z') },
    { role: 'user', mediaType: 'image', mediaId: 'a', timestamp: at('2026-12-12T00:00:00Z') },
  ];
  assert.deepEqual(pickEvidenceMessages(messages, { cycleStartedAt: { toMillis: () => cycle.getTime() }, alreadyUploaded: ['done'] }), [
    { mediaId: 'a', mediaType: 'image' },
    { mediaId: 'v', mediaType: 'video' },
  ]);
  const many = Array.from({ length: 14 }, (_, i) => ({ role: 'user', mediaType: 'image', mediaId: `m${i}`, timestamp: new Date() }));
  const picked = pickEvidenceMessages(many, { cycleStartedAt: cycle });
  assert.equal(picked.length, 10);
  assert.equal(picked[9].mediaId, 'm13', 'se quedan las más recientes');
  // Sin cycleStartedAt: últimos 7 días
  const now = Date.parse('2026-12-16T00:00:00Z');
  assert.deepEqual(pickEvidenceMessages(messages, { now }).map(p => p.mediaId), ['a', 'v', 'done']);
});

test('mime de evidencia', () => {
  assert.equal(normalizeEvidenceMime('image/jpeg; charset=binary'), 'image/jpeg');
  assert.equal(normalizeEvidenceMime('VIDEO/MP4'), 'video/mp4');
  assert.equal(normalizeEvidenceMime('video/3gpp'), null);
  assert.equal(normalizeEvidenceMime(undefined), null);
});

test('resultado del registro: número + sin promesas', () => {
  const r = buildRegistrationResult({ number: 'CW-000123', evidenceCount: 2 }).resultado;
  assert.match(r, /Solicitud registrada: CW-000123\./);
  assert.match(r, /Tu solicitud CW-000123 quedó registrada; el equipo la revisa y te escribe\./);
  assert.match(r, /No prometas que se aprueba, ni fechas/);
  assert.match(r, /2 foto\(s\)\/video\(s\)/);
  assert.match(buildRegistrationResult({ number: 'CW-000124', duplicate: true }).resultado, /Ya había una solicitud abierta para esta charla: CW-000124/);
});

test('compra formateada para Claude', () => {
  const t = formatPurchaseForClaude({
    ref: '20610', date: '2026-10-01T12:00:00Z', late: true, customerName: 'Ana',
    returnable: [{ purchaseLineId: 11, sku: 'SIL01VE', name: 'Silla Tube Verde', available: 2, unitValue: 100 }],
  });
  assert.match(t, /Compra web #20610 encontrada a nombre de Ana\. Fecha: 2026-10-01/);
  assert.match(t, /FUERA DEL PLAZO.*no lo rechaces/);
  assert.match(t, /Silla Tube Verde \(SIL01VE\) · se pueden devolver 2 · purchaseLineId 11/);
});
