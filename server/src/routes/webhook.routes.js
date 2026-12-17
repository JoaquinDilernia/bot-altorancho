import { Router } from 'express';
import {
  verifyWebhookSignature,
  parseWhatsAppMessage,
  parseInstagramMessage,
  parseWhatsAppStatusUpdate,
  getInstagramContactName,
} from '../services/meta.service.js';
import { processIncomingMessage } from '../services/bot.service.js';
import { updateMessageStatusByWaMsgId } from '../services/conversation.service.js';
import { updateCampaignSendStatusByWaMsgId } from '../services/campaign.service.js';
import { updateLogisticsSendStatusByWaMsgId } from '../services/logisticsBroadcast.service.js';
import { toWaContactId } from '../services/phone.js';

const router = Router();

// Para cuentas con rol en la app, Meta puede mandar el mismo DM de Instagram
// por las dos suscripciones (la de la página de Facebook y la de la app de
// Instagram) — sin esto el bot contestaría dos veces.
const recentIgMessageIds = new Map();
const IG_DEDUP_TTL_MS = 10 * 60 * 1000;

function isDuplicateInstagramMessage(messageId) {
  if (!messageId) return false;
  const now = Date.now();
  for (const [id, seenAt] of recentIgMessageIds) {
    if (now - seenAt > IG_DEDUP_TTL_MS) recentIgMessageIds.delete(id);
  }
  if (recentIgMessageIds.has(messageId)) return true;
  recentIgMessageIds.set(messageId, now);
  return false;
}

router.get('/', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.META_VERIFY_TOKEN) {
    console.log('[webhook] Verificación exitosa');
    return res.status(200).send(challenge);
  }

  console.warn('[webhook] Verificación fallida');
  return res.sendStatus(403);
});

router.post('/', async (req, res) => {
  const signature = req.headers['x-hub-signature-256'];
  if (!verifyWebhookSignature(req.body, signature)) {
    console.warn('[webhook] Firma inválida, request rechazado');
    return res.sendStatus(401);
  }

  // Respond 200 immediately (Meta requires fast response)
  res.sendStatus(200);

  try {
    const body = JSON.parse(req.body.toString());
    const object = body.object;

    if (object === 'whatsapp_business_account') {
      // Handle delivery status updates
      const statusUpdate = parseWhatsAppStatusUpdate(body);
      if (statusUpdate) {
        const { waMsgId, status, recipientId: rawRecipientId, errors } = statusUpdate;
        // Mismo motivo que en processIncomingMessage: el recipient_id que
        // devuelve Meta puede venir con o sin el 9, y la conversación está
        // indexada por el teléfono canónico.
        const recipientId = toWaContactId(rawRecipientId) ?? rawRecipientId;
        // Map WA statuses to our internal statuses
        // 'sent' → 'sent', 'delivered' → 'delivered', 'read' → 'read', 'failed' → 'error'
        const mapped = status === 'failed' ? 'error' : status;
        // Meta acepta el envío y avisa DESPUÉS que falló: el motivo viene acá
        // y es lo único que explica por qué no llegó (ej. audio rechazado).
        const msgError = mapped === 'error' && errors?.length
          ? errors.map(e => [e.code, e.title, e.error_data?.details].filter(Boolean).join(' — ')).join(' | ')
          : null;
        if (msgError) console.error(`[webhook] Envío fallido a ${rawRecipientId} (${waMsgId}): ${msgError}`);
        if (['delivered', 'read', 'error'].includes(mapped)) {
          // Un waMsgId es de una conversación normal O de un envío de
          // difusión, nunca de las dos — probar ambas rutas es barato (cada
          // una no hace nada si no encuentra su documento) y evita tener que
          // distinguir el origen del mensaje en este punto.
          updateMessageStatusByWaMsgId(recipientId, waMsgId, mapped, msgError).catch(err =>
            console.error('[webhook] Error actualizando estado de mensaje:', err.message)
          );
          updateCampaignSendStatusByWaMsgId(waMsgId, mapped).catch(err =>
            console.error('[webhook] Error actualizando estado de difusión:', err.message)
          );
          updateLogisticsSendStatusByWaMsgId(waMsgId, mapped).catch(err =>
            console.error('[webhook] Error actualizando estado de aviso de logística:', err.message)
          );
        }
        return;
      }

      // Handle incoming messages
      const msg = parseWhatsAppMessage(body);
      if (msg) {
        console.log(`[webhook] WPP entrante de ${msg.from}: ${msg.text?.substring(0, 50)}`);
        await processIncomingMessage(msg);
      }
    } else if (object === 'instagram') {
      const msg = parseInstagramMessage(body);
      if (msg && isDuplicateInstagramMessage(msg.messageId)) return;
      if (msg) {
        msg.contactName = await getInstagramContactName(msg.from);
        console.log(`[webhook] IG entrante de ${msg.from}: ${msg.text?.substring(0, 50)}`);
        await processIncomingMessage(msg);
      }
    }
  } catch (err) {
    console.error('[webhook] Error procesando mensaje:', err);
  }
});

export default router;
