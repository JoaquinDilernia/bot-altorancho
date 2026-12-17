import crypto from 'crypto';
import admin from 'firebase-admin';
import { getDb } from './firebase.service.js';
import { getOrCreateConversation, appendMessage, updateMessageStatus } from './conversation.service.js';
import { sendWhatsAppTemplate } from './meta.service.js';
import { getAllTemplates, createTemplate, syncTemplateStatus } from './template.service.js';
import {
  LOGISTICS_VARS, toLogisticsBody, sampleLogisticsValues, logisticsTemplateName,
  parseRecipientList, assertRecipients, resolveLogisticsParams, renderLogisticsText, chatLogLine,
} from './logisticsBroadcast.js';
import { toWaContactId } from './phone.js';

// Avisos masivos de Logística: un listado de teléfonos cargado a mano + una
// plantilla. Va aparte de Difusiones (campaign.service.js) porque no sale de
// un segmento de contactos ni lleva links/atribución de ventas, y porque lo
// usa Logística (cualquier rol), no sólo Atención/Marketing.

const BROADCASTS = 'bot-altorancho_logistics_broadcasts';
const SENDS = 'bot-altorancho_logistics_sends';
const ORIGIN = 'logistica';
const SEND_THROTTLE_MS = 250;
// Meta frena por spam (131048) o por ritmo (130429/131056): si se repite
// seguido, cortar y dejar el resto para "Reintentar" en vez de quemar la lista.
const RATE_LIMIT_CODES = new Set([131048, 130429, 131056, 80007]);
const MAX_CONSECUTIVE_RATE_LIMITS = 3;

const running = new Set(); // envíos en curso en ESTE proceso

function inc(n) { return admin.firestore.FieldValue.increment(n); }

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// ─────────────────────────── Plantillas ────────────────────────────────────

export async function listLogisticsTemplates() {
  return (await getAllTemplates()).filter(t => t.origin === ORIGIN);
}

async function getLogisticsTemplate(id) {
  const doc = await getDb().collection('bot-altorancho_whatsapp_templates').doc(String(id ?? '')).get();
  if (!doc.exists || doc.data().origin !== ORIGIN) throw httpError(404, 'Plantilla no encontrada');
  return { id: doc.id, ...doc.data() };
}

export async function createLogisticsTemplate({ displayName, bodyText }) {
  if (!displayName?.trim()) throw httpError(400, 'Poné un nombre para la plantilla');
  const { body, order } = toLogisticsBody(bodyText);
  const labels = Object.fromEntries(LOGISTICS_VARS.map(v => [v.key, v.label]));
  return createTemplate({
    name: logisticsTemplateName(displayName, crypto.randomBytes(2).toString('hex')),
    displayName: displayName.trim(),
    bodyText: body,
    language: 'es_AR',
    // Aviso sobre un pedido ya hecho → utilidad (más barata y la aprueban más rápido).
    category: 'UTILITY',
    params: order.map(k => labels[k]),
    bodyExamples: sampleLogisticsValues(order),
    varOrder: order,
    linkMode: 'none',
    strict: true,
    origin: ORIGIN,
  });
}

export async function refreshLogisticsTemplate(id) {
  const tpl = await getLogisticsTemplate(id);
  await syncTemplateStatus(tpl.name, tpl.language);
  return getLogisticsTemplate(id);
}

/** El texto original con {{1}}… vuelto a {{nombre}}… para mostrar y renderizar. */
function readableBody(tpl) {
  return String(tpl.bodyText ?? '').replace(/\{\{(\d+)\}\}/g, (m, n) => {
    const key = tpl.varOrder?.[Number(n) - 1];
    return key ? `{{${key}}}` : m;
  });
}

async function getApprovedTemplate(id) {
  const tpl = await getLogisticsTemplate(id);
  if (tpl.metaStatus !== 'APPROVED') throw httpError(409, 'La plantilla todavía no está aprobada por Meta');
  return tpl;
}

// ─────────────────────────── Envío ─────────────────────────────────────────

export function previewList({ listText, templateBody, detalle }) {
  const parsed = parseRecipientList(listText);
  return {
    count: parsed.recipients.length,
    duplicates: parsed.duplicates,
    invalid: parsed.invalid.slice(0, 50),
    invalidCount: parsed.invalid.length,
    sample: parsed.recipients.slice(0, 10).map(r => ({
      ...r,
      text: templateBody ? renderLogisticsText(templateBody, r, detalle) : null,
    })),
  };
}

function sendDocId(broadcastId, phone) {
  return `${broadcastId}__${phone}`;
}

function metaError(err) {
  const e = err.response?.data?.error;
  return { message: e?.error_user_msg ?? e?.message ?? err.message, code: e?.code ?? null };
}

async function sendOne({ tpl, recipient, detalle, sentBy, broadcast = true }) {
  const phone = toWaContactId(recipient.phone) ?? recipient.phone;
  const params = resolveLogisticsParams(tpl.varOrder ?? [], recipient, detalle);
  const text = renderLogisticsText(readableBody(tpl), recipient, detalle);

  await getOrCreateConversation(phone, 'whatsapp', recipient.name ?? null, { broadcast });
  const msgId = crypto.randomUUID();
  await appendMessage(phone, { role: 'admin', content: chatLogLine(tpl.name, recipient, text), msgId, msgStatus: 'sending', sentBy }, { broadcast });

  let error = null;
  let waMsgId = null;
  try {
    waMsgId = await sendWhatsAppTemplate(phone, tpl.name, tpl.language ?? 'es_AR', params);
  } catch (err) {
    error = metaError(err);
  }
  await updateMessageStatus(phone, msgId, error ? 'error' : 'sent', waMsgId).catch(() => {});
  return { phone, waMsgId, error };
}

/** Prueba a un solo número (no crea aviso ni cuenta en estadísticas). */
export async function sendLogisticsTest({ templateId, detalle, phone, sentBy }) {
  const tpl = await getApprovedTemplate(templateId);
  const id = toWaContactId(phone);
  if (!id || !/^\d{10,15}$/.test(id)) throw httpError(400, 'Número de prueba inválido');
  const { error } = await sendOne({ tpl, recipient: { phone: id, name: null, order: null }, detalle, sentBy, broadcast: false });
  if (error) throw httpError(502, `WhatsApp rechazó el envío: ${error.message}`);
  return { ok: true, phone: id };
}

export async function listBroadcasts() {
  const snap = await getDb().collection(BROADCASTS).orderBy('createdAt', 'desc').limit(50).get();
  // El listado completo de destinatarios no hace falta en la lista.
  return snap.docs.map(d => {
    const { recipients, ...rest } = d.data();
    return { id: d.id, ...rest, running: running.has(d.id) };
  });
}

export async function getBroadcast(id) {
  const db = getDb();
  const doc = await db.collection(BROADCASTS).doc(id).get();
  if (!doc.exists) throw httpError(404, 'Aviso no encontrado');
  const snap = await db.collection(SENDS).where('broadcastId', '==', id).get();
  const sends = new Map(snap.docs.map(d => [d.data().phone, d.data()]));
  const { recipients = [], ...rest } = doc.data();
  return {
    broadcast: { id: doc.id, ...rest, running: running.has(doc.id) },
    rows: recipients.map(r => ({ ...r, ...(sends.get(r.phone) ?? { status: 'pending' }) })),
  };
}

export async function createBroadcast({ name, templateId, detalle, listText, createdBy }) {
  if (!name?.trim()) throw httpError(400, 'Poné un nombre para identificar el aviso');
  const tpl = await getApprovedTemplate(templateId);
  if ((tpl.varOrder ?? []).includes('detalle') && !detalle?.trim()) {
    throw httpError(400, 'Esta plantilla usa {{detalle}}: completá el detalle del aviso');
  }
  const parsed = parseRecipientList(listText);
  assertRecipients(parsed);

  const doc = {
    name: name.trim(),
    templateId: tpl.id,
    templateName: tpl.name,
    templateDisplayName: tpl.displayName ?? tpl.name,
    detalle: detalle?.trim() || null,
    recipients: parsed.recipients,
    status: 'sending',
    createdBy: createdBy ?? null,
    createdAt: new Date(),
    finishedAt: null,
    stoppedReason: null,
    stats: { total: parsed.recipients.length, sent: 0, failed: 0, delivered: 0, read: 0 },
  };
  const ref = await getDb().collection(BROADCASTS).add(doc);
  runSend(ref.id, tpl, doc, parsed.recipients, createdBy);
  return { id: ref.id, total: parsed.recipients.length };
}

/** Vuelve a mandar a los que fallaron o quedaron sin mandar (corte por
    límite de Meta o reinicio del servidor en medio del envío). */
export async function retryBroadcast(id, sentBy) {
  if (running.has(id)) throw httpError(409, 'Este aviso se está enviando todavía');
  const { broadcast, rows } = await getBroadcast(id);
  const pending = rows.filter(r => r.status === 'pending' || r.status === 'error')
    .map(({ phone, name, order }) => ({ phone, name, order }));
  if (pending.length === 0) throw httpError(409, 'No hay envíos fallidos ni pendientes');
  const tpl = await getApprovedTemplate(broadcast.templateId);
  // Los fallidos se vuelven a contar cuando se reintentan.
  const failedBefore = rows.filter(r => r.status === 'error').length;
  await getDb().collection(BROADCASTS).doc(id).update({
    status: 'sending', stoppedReason: null, 'stats.failed': inc(-failedBefore),
  });
  runSend(id, tpl, broadcast, pending, sentBy ?? broadcast.createdBy);
  return { ok: true, total: pending.length };
}

function runSend(broadcastId, tpl, broadcast, recipients, sentBy) {
  const db = getDb();
  const ref = db.collection(BROADCASTS).doc(broadcastId);
  running.add(broadcastId);
  (async () => {
    let consecutiveRateLimits = 0;
    let stoppedReason = null;
    for (const recipient of recipients) {
      const sendRef = db.collection(SENDS).doc(sendDocId(broadcastId, recipient.phone));
      let result;
      try {
        result = await sendOne({ tpl, recipient, detalle: broadcast.detalle, sentBy });
      } catch (err) {
        result = { phone: recipient.phone, waMsgId: null, error: { message: err.message, code: null } };
      }
      const failed = !!result.error;
      await sendRef.set({
        broadcastId, phone: recipient.phone, name: recipient.name ?? null, order: recipient.order ?? null,
        waMsgId: result.waMsgId ?? null,
        status: failed ? 'error' : 'sent',
        error: result.error?.message ?? null,
        errorCode: result.error?.code ?? null,
        sentAt: new Date(), deliveredAt: null, readAt: null,
      });
      await ref.update({ [failed ? 'stats.failed' : 'stats.sent']: inc(1) });

      consecutiveRateLimits = failed && RATE_LIMIT_CODES.has(result.error.code) ? consecutiveRateLimits + 1 : 0;
      if (consecutiveRateLimits >= MAX_CONSECUTIVE_RATE_LIMITS) {
        stoppedReason = `WhatsApp frenó los envíos (${result.error.message}). Esperá un rato y tocá "Reintentar".`;
        break;
      }
      await new Promise(r => setTimeout(r, SEND_THROTTLE_MS));
    }
    await ref.update({ status: stoppedReason ? 'stopped' : 'sent', stoppedReason, finishedAt: new Date() });
  })()
    .catch(err => {
      console.error('[logistics-broadcast] Error en el envío:', err);
      return ref.update({ status: 'stopped', stoppedReason: err.message, finishedAt: new Date() }).catch(() => {});
    })
    .finally(() => running.delete(broadcastId));
}

/** Webhook de estados de Meta (delivered/read/error). */
export async function updateLogisticsSendStatusByWaMsgId(waMsgId, status) {
  const db = getDb();
  const snap = await db.collection(SENDS).where('waMsgId', '==', waMsgId).limit(1).get();
  if (snap.empty) return;
  const ref = snap.docs[0].ref;
  const current = snap.docs[0].data();
  const RANK = { sent: 1, delivered: 2, read: 3 };
  if (status !== 'error' && (RANK[status] ?? 0) <= (RANK[current.status] ?? 0)) return;
  if (current.status === status) return;
  const update = { status };
  if (status === 'delivered' && !current.deliveredAt) update.deliveredAt = new Date();
  if (status === 'read' && !current.readAt) update.readAt = new Date();
  await ref.update(update);
  const stats = {};
  if (status === 'error') {
    stats['stats.failed'] = inc(1);
    stats['stats.sent'] = inc(-1);
  } else {
    // "Leído" implica entregado: si Meta salteó el delivered, se cuenta igual.
    if (status === 'read') stats['stats.read'] = inc(1);
    if (!current.deliveredAt) stats['stats.delivered'] = inc(1);
  }
  await db.collection(BROADCASTS).doc(current.broadcastId).update(stats);
}
