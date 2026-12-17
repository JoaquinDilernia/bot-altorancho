import { getDb } from './firebase.service.js';
import { isBandeja, bandejaFromReason } from './bandejas.js';
import admin from 'firebase-admin';
import { findOrder } from './tiendanube.service.js';
import { findOdooOrder, getPartnerContact } from './odoo.service.js';
import { createLiveQuery } from './liveQuery.js';
import { createSearchIndex } from './searchIndex.js';
import { NOTE_ROLE, derivationNoteText, isInternalNote } from './internalNotes.js';
import { getAllDepartments } from './department.service.js';
import { listUsers } from './auth.service.js';
import { BOT_REASONS } from './escalationReasons.js';

const COLLECTION = 'bot-altorancho_conversations';

// Valid statuses: bot, escalated, bot_archived, resolved
// 'urgent' is now a boolean flag (data.urgent), not a status
// Legacy docs with status === 'urgent' are treated as status: 'bot', urgent: true

// broadcast: la crea una difusión. Sin updatedAt no entra en el listado del
// panel (orderBy updatedAt) hasta que el cliente responda.
export async function getOrCreateConversation(contactId, channel, contactName = null, { broadcast = false } = {}) {
  const db = getDb();
  const docRef = db.collection(COLLECTION).doc(contactId);
  const doc = await docRef.get();

  if (doc.exists) {
    const data = doc.data();
    // "Cliente" era el nombre fijo que se guardaba antes para IG: se pisa
    // apenas tengamos el nombre real.
    if (contactName && (!data.contactName || data.contactName === 'Cliente')) {
      await docRef.update({ contactName });
      data.contactName = contactName;
    }
    return { id: doc.id, ...data };
  }

  const newConversation = {
    contactId,
    channel,
    contactName: contactName ?? null,
    messages: [],
    status: 'bot',
    humanMode: false,
    assignedTo: null,
    urgent: false,
    unread: 0,
    consecutiveClientMessages: 0,
    lastClientMessageAt: null,
    menuShown: false,
    pendingMenuTopic: null,
    pendingLocalStore: null,
    createdAt: new Date(),
    ...(broadcast ? {} : { updatedAt: new Date() }),
  };

  await docRef.set(newConversation);
  console.log(`[conv] Nueva conversación creada: ${contactId} (${channel})`);
  return { id: contactId, ...newConversation };
}

// broadcast: mensaje de una difusión. Queda en el historial del chat pero NO
// toca updatedAt (si no, una difusión de miles de contactos llena las 200
// conversaciones recientes del panel y los chats reales desaparecen) ni las
// métricas de espera (no cuenta como respuesta del equipo).
export async function appendMessage(contactId, message, { broadcast = false } = {}) {
  const db = getDb();
  const docRef = db.collection(COLLECTION).doc(contactId);

  const doc = await docRef.get();
  const docData = doc.exists ? doc.data() : {};
  const current = docData.messages ?? [];
  const { messageId, ...rest } = message;
  const stored = { ...rest, timestamp: new Date() };
  if (message.role === 'user' && messageId) stored.waMsgId = messageId;
  const updated = [...current, stored].slice(-200);

  if (broadcast) {
    await docRef.update({ messages: updated, lastBroadcastAt: new Date() });
    return;
  }

  const CRITICAL_THRESHOLD = 4;

  const extra = {};
  if (message.role === 'user') {
    const nextConsecutive = (docData.consecutiveClientMessages ?? 0) + 1;
    extra.unread = admin.firestore.FieldValue.increment(1);
    extra.lastClientMessageAt = new Date();
    extra.consecutiveClientMessages = nextConsecutive;
    // SLA: start waiting timer when client writes to an agent-handled conversation
    if (docData.humanMode && !docData.waitingSince) {
      extra.waitingSince = new Date();
    }
    // Auto-critical: 4+ consecutive messages without agent response
    if (nextConsecutive >= CRITICAL_THRESHOLD && !docData.critical) {
      extra.critical = true;
      extra.criticalAt = new Date();
      console.log(`[conv] Conversación ${contactId} marcada como crítica (${nextConsecutive} msgs consecutivos)`);
    }
  } else {
    // Any non-user message (bot or agent) resets the consecutive counter
    extra.consecutiveClientMessages = 0;
    // SLA: response received — clear waiting timer
    if (docData.waitingSince) extra.waitingSince = null;
    // Track first agent response after escalation (for response-time metrics)
    if (message.role === 'admin' && docData.humanMode && !docData.firstAgentResponseAt) {
      extra.firstAgentResponseAt = new Date();
    }
    // Clear critical flag when agent responds
    if (message.role === 'admin' && docData.critical) {
      extra.critical = false;
    }
  }

  await docRef.update({ messages: updated, updatedAt: new Date(), ...extra });
}

export async function getConversationHistory(contactId) {
  const db = getDb();
  const doc = await db.collection(COLLECTION).doc(contactId).get();
  return doc.exists ? doc.data().messages ?? [] : [];
}

export async function updateConversationStatus(contactId, status) {
  const db = getDb();
  const update = { status, updatedAt: new Date() };
  if (status === 'resolved' || status === 'bot_archived') {
    update.resolvedAt = new Date();
    update.waitingSince = null;
    // Archivada = nada pendiente: sin esto quedaba el globito de no leídos.
    update.unread = 0;
  }
  await db.collection(COLLECTION).doc(contactId).update(update);
}

export async function updateHumanMode(contactId, humanMode) {
  const db = getDb();
  await db.collection(COLLECTION).doc(contactId).update({
    humanMode: !!humanMode,
    updatedAt: new Date(),
  });
}

export async function updateAssignment(contactId, assignedTo) {
  const db = getDb();
  await db.collection(COLLECTION).doc(contactId).update({
    assignedTo: assignedTo ?? null,
    updatedAt: new Date(),
  });
}

export async function setMenuState(contactId, { menuShown, pendingMenuTopic, pendingLocalStore } = {}) {
  const db = getDb();
  const update = { updatedAt: new Date() };
  if (menuShown !== undefined) update.menuShown = !!menuShown;
  if (pendingMenuTopic !== undefined) update.pendingMenuTopic = pendingMenuTopic;
  if (pendingLocalStore !== undefined) update.pendingLocalStore = pendingLocalStore;
  await db.collection(COLLECTION).doc(contactId).update(update);
}

export async function setUrgentFlag(contactId, urgent) {
  const db = getDb();
  await db.collection(COLLECTION).doc(contactId).update({
    urgent: !!urgent,
    updatedAt: new Date(),
  });
}

export async function markNotified(contactId) {
  const db = getDb();
  await db.collection(COLLECTION).doc(contactId).update({
    notifiedAt: new Date(),
    updatedAt: new Date(),
  });
}

export async function dispatchConversation(contactId, patch, { by = null } = {}) {
  const db = getDb();
  const docRef = db.collection(COLLECTION).doc(contactId);

  // Read current state to detect transitions (needed for escalatedAt / resolvedAt)
  const docSnap = await docRef.get();
  const current = docSnap.exists ? docSnap.data() : {};

  const update = { updatedAt: new Date() };

  if (patch.status !== undefined) {
    update.status = patch.status;
    if (patch.status === 'resolved' || patch.status === 'bot_archived') update.unread = 0;
    const wasAlreadyClosed = ['resolved', 'bot_archived'].includes(current.status);
    if ((patch.status === 'resolved' || patch.status === 'bot_archived') && !wasAlreadyClosed) {
      update.resolvedAt = new Date();
      update.waitingSince = null;
      // Quién tenía la conversación asignada AL MOMENTO de cerrarla — se
      // guarda aparte porque el patch de cierre (ej. bot_archive) suele
      // resetear assignedTo a null en el mismo update, y las estadísticas
      // de "por agente/depto" necesitan saber quién la cerró, no que quedó
      // sin asignar. Sin esto, todo cierre manual se atribuye a "Bot".
      update.resolvedBy = current.assignedTo ?? null;
    }
  }
  if (patch.humanMode !== undefined) {
    update.humanMode = !!patch.humanMode;
    if (patch.humanMode === true && !current.humanMode) {
      // Conversation transitioning to human-handled — record escalation time
      update.escalatedAt = new Date();
      update.firstAgentResponseAt = null; // reset for this escalation cycle
      // Por qué pasó a humano (categorías en escalationReasons.js). Se pisa en
      // cada derivación.
      update.escalationReason = patch.escalationReason ?? null;
      update.escalationDetail = patch.escalationDetail ?? null;
      // Bandeja (bandejas.js): la que eligió el bot o, si no, la del motivo.
      // Manda lo que contestó el cliente al empezar (purchaseGate.js); si no
      // contestó, la que eligió el bot; si no, la del motivo.
      update.bandeja = isBandeja(current.gate?.bandeja)
        ? current.gate.bandeja
        : isBandeja(patch.bandeja)
          ? patch.bandeja
          : bandejaFromReason(patch.escalationReason, current.lastOrderRef);
    }
    if (patch.humanMode === false) {
      update.waitingSince = null;
    }
  }
  if (patch.assignedTo !== undefined) update.assignedTo = patch.assignedTo ?? null;
  if (patch.urgent !== undefined) update.urgent = !!patch.urgent;
  // Mover de bandeja a mano (panel) sin cambiar nada más.
  if (patch.humanMode === undefined && isBandeja(patch.bandeja)) update.bandeja = patch.bandeja;
  // Crítico: lo marca el bot (enojo, reclamo grave) o un agente. Se suma a la
  // regla de los 4 mensajes seguidos (appendMessage). No toca la bandeja.
  if (patch.critical !== undefined) {
    update.critical = !!patch.critical;
    if (patch.critical && !current.critical) update.criticalAt = new Date();
  }

  const note = await buildDerivationNote(current, patch, by).catch(err => {
    console.error(`[conv] No se pudo armar la nota de derivación de ${contactId}:`, err.message);
    return null;
  });
  if (note) update.messages = [...(current.messages ?? []), note].slice(-200);

  await docRef.update(update);
}

/**
 * Nota interna (solo panel) cuando la conversación pasa a otro sector o persona.
 * by = { name, email } del agente que derivó desde el panel; null = el bot.
 * Si el agente se la asigna a sí mismo no hace falta: ya aparece "X tomó la
 * conversación" cuando escribe.
 */
async function buildDerivationNote(current, patch, by) {
  const to = patch.assignedTo;
  if (patch.status !== 'escalated' || !to) return null;
  const wasEscalated = current.status === 'escalated' && current.humanMode;
  if (wasEscalated && current.assignedTo === to) return null;
  if (by?.email && by.email === to) return null;
  // Un agente que toma/arranca la charla (equipo_*) sin pasar `by`: no es el bot.
  if (!by && String(patch.escalationReason ?? '').startsWith('equipo_')) return null;
  const [departments, users] = await Promise.all([getAllDepartments(), to.includes('@') || current.assignedTo?.includes?.('@') ? listUsers() : []]);
  const nameOf = (id) => {
    if (!id) return null;
    return departments.find(d => d.id === id)?.name ?? users.find(u => u.email === id)?.name ?? id;
  };
  return {
    role: NOTE_ROLE,
    content: derivationNoteText({
      by: by ? (by.name || by.email) : null,
      fromName: wasEscalated ? nameOf(current.assignedTo) : null,
      toName: nameOf(to),
      toIsAgent: to.includes('@'),
      reason: by ? null : (BOT_REASONS[patch.escalationReason] ?? null),
    }),
    by: by?.email ?? 'bot',
    timestamp: new Date(),
  };
}

export async function addLabelToConversation(contactId, label) {
  const db = getDb();
  await db.collection(COLLECTION).doc(contactId).update({
    labels: admin.firestore.FieldValue.arrayUnion(label),
    updatedAt: new Date(),
  });
}

export async function removeLabelFromConversation(contactId, label) {
  const db = getDb();
  await db.collection(COLLECTION).doc(contactId).update({
    labels: admin.firestore.FieldValue.arrayRemove(label),
    updatedAt: new Date(),
  });
}

export async function markAsRead(contactId) {
  const db = getDb();
  await db.collection(COLLECTION).doc(contactId).update({ unread: 0 });
}

// Update a specific message's delivery status by local msgId
export async function updateMessageStatus(contactId, msgId, newStatus, waMsgId = null) {
  const db = getDb();
  const docRef = db.collection(COLLECTION).doc(contactId);
  const doc = await docRef.get();
  if (!doc.exists) return;
  const messages = doc.data().messages ?? [];
  const updated = messages.map(m => {
    if (m.msgId !== msgId) return m;
    const result = { ...m, msgStatus: newStatus };
    if (waMsgId) result.waMsgId = waMsgId;
    return result;
  });
  await docRef.update({ messages: updated });
}

// Update a specific message's transcript by mediaId (audios entrantes no tienen msgId)
export async function setMessageTranscript(contactId, mediaId, transcript) {
  const db = getDb();
  const docRef = db.collection(COLLECTION).doc(contactId);
  const doc = await docRef.get();
  if (!doc.exists) return;
  const messages = doc.data().messages ?? [];
  const updated = messages.map(m => m.mediaId === mediaId ? { ...m, transcript } : m);
  await docRef.update({ messages: updated });
}

// Update a specific message's delivery status by WA message ID (for webhook
// delivery receipts). `contactId` viene del `recipient_id` que manda Meta en
// el mismo webhook de status — como el documento de conversación está
// indexado por contactId, alcanza con un get() directo. Antes esto buscaba
// por un campo `lastWaMsgId` a nivel conversación que nunca se escribía en
// ningún lado: la búsqueda siempre volvía vacía y los estados 'delivered'/
// 'read' jamás se aplicaban (bug presente desde que existe esta función).
const STATUS_RANK = { sending: 0, sent: 1, delivered: 2, read: 3 };

export async function updateMessageStatusByWaMsgId(contactId, waMsgId, newStatus, msgError = null) {
  if (!contactId) return;
  const db = getDb();
  const docRef = db.collection(COLLECTION).doc(contactId);
  const doc = await docRef.get();
  if (!doc.exists) return;
  const messages = doc.data().messages ?? [];
  const updated = messages.map(m => {
    if (m.waMsgId !== waMsgId) return m;
    // No pisar un estado más avanzado si el webhook llega desordenado
    // (ej. 'delivered' después de 'read') — 'error' es terminal y siempre gana.
    if (newStatus !== 'error') {
      const currentRank = STATUS_RANK[m.msgStatus] ?? 0;
      const nextRank = STATUS_RANK[newStatus] ?? 0;
      if (nextRank < currentRank) return m;
    }
    return { ...m, msgStatus: newStatus, ...(msgError && { msgError: String(msgError).slice(0, 300) }) };
  });
  await docRef.update({ messages: updated });
}

function mapConversationDoc(doc, data) {
  const lastMsg = [...(data.messages ?? [])].reverse().find(m => !isInternalNote(m));

  // Legacy support: status === 'urgent' treated as status: 'bot', urgent: true
  const rawStatus = data.status ?? 'bot';
  const effectiveStatus = rawStatus === 'urgent' ? 'bot' : rawStatus;
  const isUrgent = data.urgent === true || rawStatus === 'urgent';

  return {
    id: doc.id,
    contactId: data.contactId,
    contactName: data.contactName ?? null,
    channel: data.channel,
    status: effectiveStatus,
    humanMode: data.humanMode ?? false,
    assignedTo: data.assignedTo ?? null,
    urgent: isUrgent,
    critical: data.critical === true,
    bandeja: isBandeja(data.bandeja) ? data.bandeja : bandejaFromReason(data.escalationReason, data.lastOrderRef),
    escalationReason: data.escalationReason ?? null,
    unread: data.unread ?? 0,
    labels: data.labels ?? [],
    messageCount: data.messages?.length ?? 0,
    lastMessage: lastMsg?.content ?? '',
    lastMessageAt: lastMsg?.timestamp ?? data.updatedAt,
    lastClientMessageAt: data.lastClientMessageAt ?? null,
    notifiedAt: data.notifiedAt ?? null,
    consecutiveClientMessages: data.consecutiveClientMessages ?? 0,
    waitingSince: data.waitingSince ?? null,
    escalatedAt: data.escalatedAt ?? null,
    firstAgentResponseAt: data.firstAgentResponseAt ?? null,
    updatedAt: data.updatedAt,
    createdAt: data.createdAt,
  };
}

// Las tres queries que el panel repite cada pocos segundos, en memoria (ver
// liveQuery.js). Las usan también /api/stats y /api/stats/waiting.
const recentQuery = createLiveQuery(
  () => getDb().collection(COLLECTION).orderBy('updatedAt', 'desc').limit(200), 'recent');
const escalatedQuery = createLiveQuery(
  () => getDb().collection(COLLECTION).where('status', '==', 'escalated'), 'escalated');
const humanModeQuery = createLiveQuery(
  () => getDb().collection(COLLECTION).where('humanMode', '==', true), 'humanMode');

export async function getWaitingCandidateDocs() {
  return Promise.all([escalatedQuery.getDocs(), humanModeQuery.getDocs()]);
}

export async function listConversations(filters = {}) {
  const recentDocs = await recentQuery.getDocs();

  let docs = recentDocs.map((doc) => mapConversationDoc(doc, doc.data()));

  if (filters.channel) docs = docs.filter(d => d.channel === filters.channel);
  if (filters.status)  docs = docs.filter(d => d.status === filters.status);
  if (filters.assignedTo) {
    const targets = Array.isArray(filters.assignedTo) ? filters.assignedTo : [filters.assignedTo];
    docs = docs.filter(d => targets.includes(d.assignedTo));
  }

  return docs;
}

// Una conversación puntual (para abrirla por link directo, ej. desde Estadísticas).
export async function getConversationById(contactId) {
  const doc = await getDb().collection(COLLECTION).doc(contactId).get();
  return doc.exists ? mapConversationDoc(doc, doc.data()) : null;
}

// Candidatas a "esperando" (escaladas + legado con humanMode), sin el límite de
// 200 de listConversations: una escalada vieja tiene que aparecer igual.
// El filtro fino (isWaiting / visibleTo) lo hace quien llama.
export async function listWaitingCandidates() {
  const [escalatedDocs, humanModeDocs] = await getWaitingCandidateDocs();
  const byId = new Map();
  for (const doc of [...escalatedDocs, ...humanModeDocs]) {
    if (!byId.has(doc.id)) byId.set(doc.id, mapConversationDoc(doc, doc.data()));
  }
  return [...byId.values()];
}

export async function listArchivedConversations() {
  const db = getDb();
  const snapshot = await db.collection(COLLECTION)
    .where('status', 'in', ['resolved', 'bot_archived'])
    .get();
  return snapshot.docs
    .map(doc => mapConversationDoc(doc, doc.data()))
    .sort((a, b) => tsToMs(b.updatedAt) - tsToMs(a.updatedAt));
}

function tsToMs(ts) {
  if (!ts) return 0;
  if (ts._seconds) return ts._seconds * 1000;
  const d = new Date(ts);
  return isNaN(d) ? 0 : d.getTime();
}

// Compara dos teléfonos ignorando formato (código de país, ceros a la
// izquierda, el "9" de móvil argentino): si los últimos 8 dígitos
// coinciden, se consideran el mismo número.
function phoneDigitsMatch(a, b) {
  if (!a || !b) return false;
  const da = String(a).replace(/\D/g, '');
  const db_ = String(b).replace(/\D/g, '');
  if (da.length < 6 || db_.length < 6) return false;
  return da.slice(-8) === db_.slice(-8);
}

// Lo mínimo para buscar y devolver una conversación, sin el historial completo.
// Los mensajes se unen con un separador (\u0000) que nadie tipea, así un
// término no matchea pegando el final de un mensaje con el principio del otro.
const SEP = '\u0000';
function projectForSearch(id, data) {
  return {
    conversation: mapConversationDoc({ id }, data),
    channel: data.channel,
    contactId: data.contactId,
    nameL: (data.contactName || '').toLowerCase(),
    contactIdL: (data.contactId || '').toLowerCase(),
    textL: (data.messages ?? []).map(m => (m.content || '').toLowerCase()).join(SEP),
  };
}

function matchesText(entry, qLower) {
  return entry.nameL.includes(qLower) || entry.contactIdL.includes(qLower) || entry.textL.includes(qLower);
}

const toChanges = (snap) => snap.docChanges().map(c => ({ type: c.type, id: c.doc.id, data: c.doc.data() }));

// Ver searchIndex.js. Escucha por updatedAt (todo lo que se mueve), createdAt
// (las conversaciones que crea una campaña nacen sin updatedAt) y
// lastBroadcastAt (los mensajes de campaña no tocan updatedAt).
const searchIndex = createSearchIndex({
  label: 'conversations',
  loadAll: async () => (await getDb().collection(COLLECTION).get()).docs.map(d => ({ id: d.id, data: d.data() })),
  listenSince: (since, onNext, onError) => {
    const col = getDb().collection(COLLECTION);
    const unsubs = [
      col.where('updatedAt', '>=', since).onSnapshot(s => onNext(toChanges(s)), onError),
      col.where('createdAt', '>=', since).onSnapshot(s => onNext(toChanges(s)), onError),
      col.where('lastBroadcastAt', '>=', since).onSnapshot(s => onNext(toChanges(s)), onError),
    ];
    return () => unsubs.forEach(u => u());
  },
  project: projectForSearch,
});

// Misma lógica de reconocimiento de formato de pedido que usa
// searchOrderByRef en bot.service.js (número puro, S-prefijo, TN-prefijo).
async function resolveOrderContactPhone(orderRef) {
  const isPureNumber = /^\d+$/.test(orderRef);
  const isOdooLocal  = /^S\d+$/i.test(orderRef);
  const isOdooTN     = /^TN\d+$/i.test(orderRef);

  if (isPureNumber) {
    const tnOrder = await findOrder(orderRef);
    return tnOrder?.customer?.phone ?? null;
  }

  if (isOdooLocal || isOdooTN) {
    const odooResult = await findOdooOrder(orderRef);
    const partnerId = Array.isArray(odooResult?.order?.partner_id) ? odooResult.order.partner_id[0] : null;
    if (!partnerId) return null;
    const contact = await getPartnerContact(partnerId);
    return contact?.phone || null;
  }

  return null;
}

export async function searchConversations(query) {
  const q = String(query ?? '').trim();
  if (q.length < 2) return [];
  const qLower = q.toLowerCase();

  const entries = await searchIndex.getEntries();

  const textMatchEntries = entries.filter(e => matchesText(e, qLower));

  const cleanedRef = q.replace(/^#/, '');
  const looksLikeOrderRef = /^\d+$/.test(cleanedRef) || /^S\d+$/i.test(cleanedRef) || /^TN\d+$/i.test(cleanedRef);

  let orderMatchEntries = [];
  if (looksLikeOrderRef) {
    const phone = await resolveOrderContactPhone(cleanedRef);
    if (phone) {
      orderMatchEntries = entries.filter(e =>
        e.channel === 'whatsapp' && phoneDigitsMatch(e.contactId, phone)
      );
    }
  }

  const merged = new Map();
  for (const { conversation } of [...textMatchEntries, ...orderMatchEntries]) {
    merged.set(conversation.id, conversation);
  }

  return [...merged.values()]
    .sort((a, b) => tsToMs(b.updatedAt) - tsToMs(a.updatedAt))
    .slice(0, 100);
}

/** Ids de las conversaciones donde el cliente escribió en las últimas `hours`
    horas. Query de rango sobre un solo campo (no pide índice compuesto) y con
    select() para no bajar el historial de mensajes de cada chat. */
export async function getRecentClientContactIds(hours) {
  const cutoff = new Date(Date.now() - hours * 3600 * 1000);
  const snap = await getDb().collection(COLLECTION)
    .where('lastClientMessageAt', '>=', cutoff)
    .select('channel')
    .get();
  return new Set(snap.docs.map(d => d.id));
}
