// Ejecuta las tools de cambios y devoluciones (returnsFlow.js) contra el
// backend del punto de venta. Las dependencias se inyectan (cliente HTTP,
// lectura/escritura de la conversación, descarga de media de Meta) para
// poder testearlo sin Firestore ni red; bot.service.js arma las reales.

import {
  ReturnsInputError,
  normalizeOrderRef,
  matchPurchaseLines,
  buildWebReturnBody,
  formatPurchaseForClaude,
  buildRegistrationResult,
  pickEvidenceMessages,
  normalizeEvidenceMime,
  MAX_EVIDENCE_BYTES,
  toMillis,
} from './returnsFlow.js';
import { buildFormData, buildFormState, newFormToken, formSentToolResult, formRecentlySent, manualFormLookupMessage } from './returnsForm.js';

// Identifica "la misma solicitud" dentro de una charla: web + pedido, o local.
export function returnKey(input = {}) {
  const canal = String(input.canal_compra ?? '').trim();
  if (canal === 'web') {
    const ref = normalizeOrderRef(input.numero_pedido);
    return ref ? `web:${ref}` : null;
  }
  return canal === 'local' ? 'local' : null;
}

// Charlas sin cycleStartedAt (nunca se reabrieron): vale lo de los últimos 7 días.
function isInCurrentCycle(at, cycleStartedAt, now = Date.now()) {
  const t = toMillis(at);
  if (t == null) return false;
  const since = toMillis(cycleStartedAt) ?? (now - 7 * 24 * 60 * 60 * 1000);
  return t >= since;
}

const DERIVE_HINT = 'Si vuelve a fallar, disculpate y derivá a Atención al cliente con [MOTIVO:cambio_devolucion|detalle].';

function purchaseLookupError(err) {
  if (err?.status === 403) {
    return { resultado: 'No pude validar que esa compra sea de quien escribe (el teléfono no coincide con el de la compra). Pedile el email con el que hizo la compra y volvé a buscar pasando email.' };
  }
  if (err?.status === 404) {
    return { resultado: 'No encontré esa compra web. Pedile que revise el número de pedido (el que figura en el mail de confirmación de la compra).' };
  }
  if (err?.status === 400) {
    return { resultado: `El sistema no aceptó la búsqueda: ${err.message}. Revisá el número con el cliente.` };
  }
  return { error: `${err?.message ?? 'Error consultando la compra'}. ${DERIVE_HINT}` };
}

/**
 * deps:
 *  - client: { findPurchase, createWebReturn, createLocalReturn, uploadEvidence }
 *  - getConversation(contactId) → { messages, cycleStartedAt, webReturnEvidenceIds }
 *  - saveReturnRef(contactId, { webReturnId, webReturnNumber })
 *  - addEvidenceIds(contactId, mediaIds[])
 *  - downloadMedia(mediaId) → { buffer, mimeType }
 *  - formFlowId(contactId) → id del formulario de WhatsApp, o null (sin formulario)
 *  - saveReturnForm(contactId, state) → guarda lo que hace falta para leer la respuesta
 *  - waitForEvidence: true → espera la subida (tests); si no, corre en segundo plano
 *  - log: { info, error }
 */
export function createReturnsToolRunner(deps) {
  const log = deps.log ?? { info: console.log, error: console.error };

  async function uploadEvidenceFor(contactId, requestId, picks) {
    const uploaded = [];
    for (const pick of picks) {
      try {
        const media = pick.storagePath ? await deps.readStoredMedia(pick.storagePath) : await deps.downloadMedia(pick.mediaId);
        const mimetype = normalizeEvidenceMime(media?.mimeType);
        if (!media?.buffer || !mimetype) {
          log.info(`[returns] ${contactId}: media ${pick.mediaId} con formato no soportado (${media?.mimeType ?? '?'}), se saltea`);
          continue;
        }
        if (media.buffer.length > MAX_EVIDENCE_BYTES) {
          log.info(`[returns] ${contactId}: media ${pick.mediaId} supera 15 MB, se saltea`);
          continue;
        }
        await deps.client.uploadEvidence(requestId, { base64: Buffer.from(media.buffer).toString('base64'), mimetype });
        uploaded.push(pick.mediaId);
      } catch (err) {
        log.error(`[returns] ${contactId}: no se pudo subir la evidencia ${pick.mediaId}:`, err?.message ?? err);
      }
    }
    if (uploaded.length) {
      await deps.addEvidenceIds(contactId, uploaded)
        .catch(err => log.error(`[returns] ${contactId}: no se pudo guardar la evidencia subida:`, err?.message ?? err));
    }
    log.info(`[returns] ${contactId}: evidencia subida a ${requestId}: ${uploaded.length}/${picks.length}`);
    return uploaded;
  }

  async function findPurchaseTool(input, ctx = {}) {
    const { contactId, channel } = ctx;
    const ref = normalizeOrderRef(input?.numero_pedido);
    if (!ref) return { error: 'Falta el número de pedido.' };
    const phone = channel === 'whatsapp' ? String(contactId ?? '') : '';
    try {
      const purchase = await deps.client.findPurchase({ ref, phone, email: input?.email });
      // Con formulario configurado (solo WhatsApp): en vez de seguir
      // preguntando, el texto de Claude sale con un botón que abre el
      // formulario cargado con los productos de esta compra.
      const flowId = channel === 'whatsapp' ? deps.formFlowId?.(contactId) : null;
      const data = flowId ? buildFormData(purchase, { contactName: ctx?.contactName }) : null;
      if (flowId && data && ctx?.turn) {
        // Ya se le mandó el formulario de este pedido y no lo completó: no se
        // manda otro (pasaba cuando validaba con el email y después mandaba el teléfono).
        const conv = await readConversation(contactId);
        if (formRecentlySent(conv.returnForm, ref, toMillis(deps.now?.() ?? new Date()))) {
          return { resultado: `Ya le mandaste el formulario del pedido #${ref} hace un momento: NO lo mandes de nuevo. Recordale en una línea que toque el botón "Completar solicitud" del mensaje anterior.` };
        }
        const token = newFormToken(ref, toMillis(deps.now?.() ?? new Date()));
        const state = buildFormState(purchase, { ref, email: input?.email, token, now: deps.now?.() ?? new Date() });
        try {
          await deps.saveReturnForm(contactId, state);
          ctx.turn.returnForm = { flowId, token, data };
          return formSentToolResult(purchase);
        } catch (err) {
          log.error(`[returns] ${contactId}: no se pudo preparar el formulario, sigue por chat:`, err?.message ?? err);
        }
      }
      return { resultado: formatPurchaseForClaude(purchase) };
    } catch (err) {
      return purchaseLookupError(err);
    }
  }

  async function readConversation(contactId) {
    try {
      return (await deps.getConversation(contactId)) ?? {};
    } catch (err) {
      log.error(`[returns] ${contactId}: no se pudo leer la charla:`, err?.message ?? err);
      return {};
    }
  }

  async function registerTool(input, { contactId, channel }) {
    const ctx = { contactId, channel };
    const canal = String(input?.canal_compra ?? '').trim();
    const key = returnKey(input);
    const conv = await readConversation(contactId);
    let created;
    // Instagram: en una falla la foto es obligatoria (en WhatsApp la pide el formulario).
    const evidenceBefore = pickEvidenceMessages(conv.messages, { cycleStartedAt: conv.cycleStartedAt, alreadyUploaded: conv.webReturnEvidenceIds });
    try {
      if (channel === 'instagram' && String(input?.motivo ?? '').trim() === 'falla' && !evidenceBefore.length && !conv.webReturnId) {
        throw new ReturnsInputError('Es una falla y el cliente todavía no mandó ninguna foto: NO registres. Pedile que mande por acá al menos una foto (o un video) donde se vea el problema y, cuando llegue, volvé a registrar.');
      }
      if (key && conv.webReturnId && conv.webReturnKey === key && isInCurrentCycle(conv.webReturnAt, conv.cycleStartedAt, toMillis(deps.now?.() ?? new Date()))) {
        // Ya se registró en esta charla (ej: Claude vuelve a llamar para
        // sumar fotos que llegaron después): no se crea otra, solo se suben
        // las fotos/videos nuevos.
        created = { id: conv.webReturnId, number: conv.webReturnNumber, duplicate: true };
      } else if (canal === 'web') {
        const ref = normalizeOrderRef(input?.numero_pedido);
        if (!ref) throw new ReturnsInputError('Falta el número de pedido web.');
        // Siempre se relee la compra: valida identidad y completa/normaliza
        // los purchaseLineId (los resultados de tools no quedan en el historial).
        let purchase;
        try {
          purchase = await deps.client.findPurchase({ ref, phone: channel === 'whatsapp' ? String(contactId ?? '') : '', email: input?.email });
        } catch (err) {
          return purchaseLookupError(err);
        }
        const productos = matchPurchaseLines(input.productos ?? [], purchase.returnable ?? []);
        created = await deps.client.createWebReturn(buildWebReturnBody({ ...input, numero_pedido: ref, productos }, ctx));
      } else if (canal === 'local') {
        // Las compras de local se resuelven en el local: no se registran.
        throw new ReturnsInputError('Las compras de local no se registran: indicale que se acerque con el producto al local en su horario habitual y que ahí le hacen el cambio o la devolución.');
      } else {
        throw new ReturnsInputError('Falta canal_compra: "web" o "local".');
      }
    } catch (err) {
      if (err instanceof ReturnsInputError) return { error: err.message };
      if (err?.status && err.status < 500) return { error: `El sistema no aceptó la solicitud: ${err.message}. Corregí el dato con el cliente y probá de nuevo; ${DERIVE_HINT}` };
      return { error: `${err?.message ?? 'Error registrando la solicitud'}. ${DERIVE_HINT}` };
    }

    const requestId = created?.id;
    const number = created?.number;
    if (requestId && conv.webReturnId !== requestId) {
      await deps.saveReturnRef(contactId, { webReturnId: requestId, webReturnNumber: number ?? null, webReturnKey: key, webReturnAt: deps.now?.() ?? new Date() })
        .catch(err => log.error(`[returns] ${contactId}: no se pudo guardar la solicitud en la conversación:`, err?.message ?? err));
    }
    log.info(`[returns] ${contactId}: solicitud ${number} (${requestId})${created?.duplicate ? ' ya existía' : ' creada'}`);

    // Evidencia: fotos/videos de WhatsApp del ciclo actual (máx. 10), una sola vez cada una.
    let picks = [];
    if (requestId && ['whatsapp', 'instagram'].includes(channel)) {
      picks = pickEvidenceMessages(conv.messages, { cycleStartedAt: conv.cycleStartedAt, alreadyUploaded: conv.webReturnEvidenceIds });
      if (picks.length) {
        const job = uploadEvidenceFor(contactId, requestId, picks);
        if (deps.waitForEvidence) await job;
        else job.catch(() => {});
      }
    }
    return { ...buildRegistrationResult({ number, duplicate: !!created?.duplicate, evidenceCount: picks.length }), number, id: requestId, duplicate: !!created?.duplicate };
  }

  // Sube a la solicitud ya registrada las fotos/videos nuevos de la charla.
  async function attachEvidence(contactId) {
    const conv = await readConversation(contactId);
    if (!conv.webReturnId) return [];
    const picks = pickEvidenceMessages(conv.messages, { cycleStartedAt: conv.cycleStartedAt, alreadyUploaded: conv.webReturnEvidenceIds });
    return picks.length ? uploadEvidenceFor(contactId, conv.webReturnId, picks) : [];
  }

  // Envío manual desde el panel: valida la compra y deja guardado el estado
  // del formulario. No respeta formRecentlySent (lo pide una persona).
  async function prepareManualForm(contactId, { ref: rawRef, email = '', contactName = '' } = {}) {
    const flowId = deps.formFlowId?.(contactId);
    if (!flowId) throw new ReturnsInputError('El formulario de cambios no está activo.');
    const ref = normalizeOrderRef(rawRef);
    if (!ref) throw new ReturnsInputError('Falta el número de pedido.');
    const mail = String(email ?? '').trim();
    let purchase;
    try {
      purchase = await deps.client.findPurchase({ ref, phone: String(contactId ?? ''), email: mail || undefined });
    } catch (err) {
      throw new ReturnsInputError(manualFormLookupMessage(err));
    }
    const data = buildFormData(purchase, { contactName });
    if (!data) throw new ReturnsInputError('Ese pedido no tiene productos para cambiar o devolver en el formulario (o tiene más de 20 unidades): cargalo a mano.');
    const now = deps.now?.() ?? new Date();
    const token = newFormToken(ref, toMillis(now));
    await deps.saveReturnForm(contactId, buildFormState(purchase, { ref, email: mail, token, now }));
    return { flowId, token, data, ref, purchase };
  }

  const runReturnsTool = async function runReturnsTool(name, input, ctx = {}) {
    if (name === 'buscar_compra_para_cambio') return findPurchaseTool(input ?? {}, ctx);
    if (name === 'registrar_cambio_devolucion') return registerTool(input ?? {}, ctx);
    return { error: `Herramienta desconocida: ${name}` };
  };
  runReturnsTool.attachEvidence = attachEvidence;
  runReturnsTool.prepareManualForm = prepareManualForm;
  // Fotos del formulario: [{ mediaId }] → se suben a la solicitud (espera a terminar).
  runReturnsTool.uploadMedia = (contactId, requestId, picks) => uploadEvidenceFor(contactId, requestId, picks);
  return runReturnsTool;
}
