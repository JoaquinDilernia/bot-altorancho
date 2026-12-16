import axios from 'axios';
import crypto from 'crypto';
import sharp from 'sharp';

import { hasInstagramLoginToken, getInstagramToken } from './instagramToken.service.js';

const META_API_URL = 'https://graph.facebook.com/v20.0';
const INSTAGRAM_API_URL = 'https://graph.instagram.com/v24.0';
// Límite real de WhatsApp Cloud API para mensajes de imagen (no está
// documentado en el multer del router, que acepta hasta 16MB para poder
// cubrir video/audio/documento — sin este recompresión, una foto de celular
// moderna (8-12MB) se guarda en el panel pero Meta la rechaza al enviarla.
const WHATSAPP_MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const SEND_MAX_RETRIES = 3;
// Solo reintentamos casos donde es seguro asumir que el mensaje NUNCA llegó
// a Meta: la conexión ni se estableció (DNS/conexión rechazada), o Meta
// respondió con un error propio (5xx) o rate-limit (429) — nunca en un
// timeout ambiguo, para evitar mandar el mismo mensaje dos veces.
const SAFE_RETRY_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);
const SAFE_RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

async function postWithSafeRetry(url, data, config) {
  let lastErr;
  for (let attempt = 1; attempt <= SEND_MAX_RETRIES; attempt++) {
    try {
      return await axios.post(url, data, config);
    } catch (err) {
      lastErr = err;
      const status = err.response?.status;
      const retryable = SAFE_RETRY_STATUSES.has(status) || (!err.response && SAFE_RETRY_CODES.has(err.code));
      if (!retryable || attempt === SEND_MAX_RETRIES) throw err;
      const waitMs = Math.min(1000 * attempt, 4000);
      console.warn(`[meta] Envío a ${url} intento ${attempt}/${SEND_MAX_RETRIES} falló (${status ?? err.code}) — reintentando en ${waitMs}ms`);
      await new Promise(r => setTimeout(r, waitMs));
    }
  }
  throw lastErr;
}

// Los webhooks de WhatsApp vienen firmados con el secreto de la app de
// Facebook; los de Instagram (inicio de sesión con Instagram), con el secreto
// de la app de Instagram, que es otro (META_IG_APP_SECRET).
export function verifyWebhookSignature(rawBody, signature) {
  if (!signature) return false;
  const secrets = [process.env.META_APP_SECRET, process.env.META_IG_APP_SECRET].filter(Boolean);
  return secrets.some(secret => {
    const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    return expected.length === signature.length
      && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  });
}

// Returns WA message ID on success, null if tokens not configured.
// `replyToWaMsgId`: si se pasa, el mensaje aparece como respuesta citada
// (context.message_id) en WhatsApp — misma función nativa de "responder" que
// ya se lee de los mensajes entrantes, ahora también disponible al enviar.
export async function sendWhatsAppMessage(to, text, replyToWaMsgId = null) {
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_PHONE_NUMBER_ID) {
    console.log('[meta] sendWhatsAppMessage skipped — tokens not configured');
    return null;
  }
  const { data } = await postWithSafeRetry(
    `${META_API_URL}/${process.env.META_PHONE_NUMBER_ID}/messages`,
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      text: { body: text },
      ...(replyToWaMsgId && { context: { message_id: replyToWaMsgId } }),
    },
    {
      headers: {
        Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
    }
  );
  return data.messages?.[0]?.id ?? null;
}

// Returns WA message ID on success, null if tokens not configured
export async function sendWhatsAppInteractiveList(to, bodyText, buttonText, sections) {
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_PHONE_NUMBER_ID) {
    console.log('[meta] sendWhatsAppInteractiveList skipped — tokens not configured');
    return null;
  }
  const { data } = await postWithSafeRetry(
    `${META_API_URL}/${process.env.META_PHONE_NUMBER_ID}/messages`,
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: bodyText },
        action: { button: buttonText, sections },
      },
    },
    {
      headers: {
        Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
    }
  );
  return data.messages?.[0]?.id ?? null;
}

// Mensaje con botón que abre un WhatsApp Flow (formulario), con datos para la
// primera pantalla. Devuelve el wamid o null si no hay tokens. Con draft: true
// manda la versión borrador (para probar antes de publicar).
const INTERACTIVE_BODY_MAX = 1024;
export async function sendWhatsAppFlow(to, bodyText, { flowId, flowToken, cta, screen, data, draft = false }) {
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_PHONE_NUMBER_ID) {
    console.log('[meta] sendWhatsAppFlow skipped — tokens not configured');
    return null;
  }
  const { data: res } = await postWithSafeRetry(
    `${META_API_URL}/${process.env.META_PHONE_NUMBER_ID}/messages`,
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive: {
        type: 'flow',
        body: { text: String(bodyText).slice(0, INTERACTIVE_BODY_MAX) },
        action: {
          name: 'flow',
          parameters: {
            flow_message_version: '3',
            flow_id: flowId,
            flow_token: flowToken,
            flow_cta: cta,
            flow_action: 'navigate',
            flow_action_payload: { screen, ...(data && { data }) },
            ...(draft && { mode: 'draft' }),
          },
        },
      },
    },
    {
      headers: {
        Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
    }
  );
  return res.messages?.[0]?.id ?? null;
}

// Returns WA message ID on success, null if tokens not configured
export async function sendWhatsAppInteractiveButtons(to, bodyText, buttons) {
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_PHONE_NUMBER_ID) {
    console.log('[meta] sendWhatsAppInteractiveButtons skipped — tokens not configured');
    return null;
  }
  const { data } = await postWithSafeRetry(
    `${META_API_URL}/${process.env.META_PHONE_NUMBER_ID}/messages`,
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: bodyText },
        action: {
          buttons: buttons.map(b => ({ type: 'reply', reply: { id: b.id, title: b.title } })),
        },
      },
    },
    {
      headers: {
        Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
    }
  );
  return data.messages?.[0]?.id ?? null;
}

// META_IG_PAGE_ID es el id de la cuenta de Instagram (1784…), pero la
// Messenger Platform solo acepta enviar DMs de IG vía /{facebook-page-id}/messages
// con el token de ESA página — con el id de IG o el token del system user
// responde "(#3) Application does not have the capability". Resolvemos la
// página vinculada a la cuenta de IG (y su token) una vez y la cacheamos.
let igPageCache = null;

async function resolveInstagramPage() {
  if (igPageCache) return igPageCache;
  const igId = process.env.META_IG_PAGE_ID;
  const { data } = await axios.get(`${META_API_URL}/me/accounts`, {
    params: { fields: 'id,access_token,instagram_business_account', limit: 100 },
    headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` },
  });
  const page = (data.data ?? []).find(p => p.id === igId || p.instagram_business_account?.id === igId);
  if (!page) throw new Error(`[meta] No hay página de Facebook vinculada a la cuenta de IG ${igId}`);
  igPageCache = { pageId: page.id, token: page.access_token };
  return igPageCache;
}

// Con META_IG_ACCESS_TOKEN se usa la API de Instagram con inicio de sesión
// con Instagram (graph.instagram.com) — es la que tiene acceso avanzado y
// llega a cualquier cliente. Sin él, queda el flujo viejo vía página de
// Facebook, que solo funciona con cuentas que tienen rol en la app.
//
// `humanAgent`: manda con la etiqueta HUMAN_AGENT, que permite responder hasta
// 7 días después del último mensaje del cliente (sin ella son 24 h). Solo para
// mensajes escritos por una persona del equipo, nunca del bot (política de
// Meta), y requiere el permiso "Human Agent" aprobado en la app.
async function postInstagramMessage(recipientId, message, { humanAgent = false } = {}) {
  const tagFields = humanAgent
    ? { messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' }
    : { messaging_type: 'RESPONSE' };
  if (hasInstagramLoginToken()) {
    const token = await getInstagramToken();
    const { data } = await postWithSafeRetry(
      `${INSTAGRAM_API_URL}/me/messages`,
      { recipient: { id: recipientId }, message, ...(humanAgent && tagFields) },
      { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }
    );
    return data.message_id ?? null;
  }
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_IG_PAGE_ID) {
    console.log('[meta] envío por Instagram omitido — tokens no configurados');
    return null;
  }
  const { pageId, token } = await resolveInstagramPage();
  const { data } = await postWithSafeRetry(
    `${META_API_URL}/${pageId}/messages`,
    { recipient: { id: recipientId }, message, ...tagFields },
    { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }
  );
  return data.message_id ?? null;
}

export async function sendInstagramMessage(recipientId, text, opts = {}) {
  return postInstagramMessage(recipientId, { text }, opts);
}

// Adjunto por URL pública (la API de IG no acepta subir el archivo directo).
// type: image | audio | video | file.
export async function sendInstagramAttachment(recipientId, type, url, opts = {}) {
  return postInstagramMessage(recipientId, { attachment: { type, payload: { url } } }, opts);
}

// Error de Meta por mensaje fuera de la ventana permitida (24 h, o 7 días con
// HUMAN_AGENT). Code 10 + subcode 2534022 en la Messenger Platform.
export function isInstagramWindowError(err) {
  const e = err?.response?.data?.error ?? {};
  return e.error_subcode === 2534022 || /outside of (the )?allowed window/i.test(e.message ?? '');
}

// Envío de un agente: primero normal (funciona aunque Meta todavía no haya
// aprobado "Human Agent"); si Meta lo rechaza por ventana vencida, reintenta
// con HUMAN_AGENT para llegar hasta los 7 días.
export async function sendInstagramAsAgent(send) {
  try {
    return await send({ humanAgent: false });
  } catch (err) {
    if (!isInstagramWindowError(err)) throw err;
    return send({ humanAgent: true });
  }
}

// El webhook de IG solo trae el id del cliente (IGSID); el nombre y el
// @usuario hay que pedirlos aparte. "sylvie (@sylvierossi16)" o "@usuario".
export function formatInstagramName({ name, username } = {}) {
  const n = name?.trim();
  const u = username?.trim();
  if (n && u) return `${n} (@${u})`;
  if (u) return `@${u}`;
  return n || null;
}

const igProfileCache = new Map();

export async function getInstagramContactName(igsid) {
  if (!igsid || !hasInstagramLoginToken()) return null;
  if (igProfileCache.has(igsid)) return igProfileCache.get(igsid);
  try {
    const token = await getInstagramToken();
    const { data } = await axios.get(`${INSTAGRAM_API_URL}/${igsid}`, {
      params: { fields: 'name,username' },
      headers: { Authorization: `Bearer ${token}` },
      timeout: 5000,
    });
    const display = formatInstagramName(data);
    if (display) igProfileCache.set(igsid, display);
    return display;
  } catch (err) {
    console.error(`[meta] No se pudo leer el perfil de IG ${igsid}:`, err.response?.data?.error?.message ?? err.message);
    return null;
  }
}

export async function downloadMediaAsBase64(mediaId) {
  if (!process.env.META_ACCESS_TOKEN) return null;
  try {
    const { data: info } = await axios.get(`${META_API_URL}/${mediaId}`, {
      headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` },
    });
    const { data: buffer } = await axios.get(info.url, {
      headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` },
      responseType: 'arraybuffer',
    });
    return {
      base64: Buffer.from(buffer).toString('base64'),
      mimeType: info.mime_type ?? 'image/jpeg',
    };
  } catch (err) {
    console.error('[meta] Error descargando media:', err.message);
    return null;
  }
}

// Arma el objeto `template` del payload de Meta. `urlButtonParam`: si se pasa,
// agrega el parámetro dinámico del botón de URL en la posición 0 (la plantilla
// tiene que tener un botón URL con {{1}} aprobado en Meta).
// `headerImageId`: si se pasa, agrega el header de imagen antes que body/botón.
export function buildTemplateObject(templateName, language, params = [], urlButtonParam = null, headerImageId = null) {
  const template = { name: templateName, language: { code: language } };
  const components = [];
  if (headerImageId) {
    components.push({ type: 'header', parameters: [{ type: 'image', image: { id: headerImageId } }] });
  }
  if (params.length > 0) {
    components.push({ type: 'body', parameters: params.map(p => ({ type: 'text', text: String(p) })) });
  }
  if (urlButtonParam) {
    components.push({
      type: 'button',
      sub_type: 'url',
      index: '0',
      parameters: [{ type: 'text', text: String(urlButtonParam) }],
    });
  }
  if (components.length > 0) template.components = components;
  return template;
}

export async function sendWhatsAppTemplate(to, templateName, language = 'es_AR', params = [], urlButtonParam = null, headerImageId = null) {
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_PHONE_NUMBER_ID) {
    console.log('[meta] sendWhatsAppTemplate skipped — tokens not configured');
    return null;
  }
  const template = buildTemplateObject(templateName, language, params, urlButtonParam, headerImageId);
  const { data } = await axios.post(
    `${META_API_URL}/${process.env.META_PHONE_NUMBER_ID}/messages`,
    { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template', template },
    { headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`, 'Content-Type': 'application/json' } }
  );
  return data.messages?.[0]?.id ?? null;
}

// Plantilla ya armada (p. ej. con botón de formulario, returnsForm.js).
export async function sendWhatsAppTemplateObject(to, template) {
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_PHONE_NUMBER_ID) {
    console.log('[meta] sendWhatsAppTemplateObject skipped — tokens not configured');
    return null;
  }
  const { data } = await axios.post(
    `${META_API_URL}/${process.env.META_PHONE_NUMBER_ID}/messages`,
    { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'template', template },
    { headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`, 'Content-Type': 'application/json' } }
  );
  return data.messages?.[0]?.id ?? null;
}

// Si es una imagen y supera el límite de WhatsApp, la re-comprime como JPEG
// bajando resolución/calidad hasta entrar. No toca video/audio/documento.
export async function ensureWhatsAppImageSize(buffer, mimeType) {
  if (!mimeType?.startsWith('image/') || buffer.length <= WHATSAPP_MAX_IMAGE_BYTES) {
    return { buffer, mimeType };
  }
  let output = buffer;
  let width = 2000;
  let quality = 82;
  for (let attempt = 0; attempt < 6; attempt++) {
    output = await sharp(buffer)
      .rotate() // respeta la orientación EXIF antes de reescalar
      .resize({ width, withoutEnlargement: true })
      .jpeg({ quality })
      .toBuffer();
    if (output.length <= WHATSAPP_MAX_IMAGE_BYTES) {
      return { buffer: output, mimeType: 'image/jpeg' };
    }
    width = Math.round(width * 0.75);
    quality = Math.max(quality - 15, 40);
  }
  return { buffer: output, mimeType: 'image/jpeg' };
}

// Meta sólo acepta JPEG o PNG como imagen de header de plantilla. Un formato
// distinto (webp, heic, etc.) puede colarse acá porque ensureWhatsAppImageSize
// sólo recomprime si supera el límite de tamaño — si ya pesaba poco, llega
// intacto y Meta lo rechaza sin avisar bien. Lo convertimos siempre a JPEG.
const ALLOWED_HEADER_MIME_TYPES = new Set(['image/jpeg', 'image/png']);

export async function normalizeHeaderImage(buffer, mimeType) {
  if (ALLOWED_HEADER_MIME_TYPES.has(mimeType)) return { buffer, mimeType };
  const output = await sharp(buffer).rotate().jpeg({ quality: 85 }).toBuffer();
  return { buffer: output, mimeType: 'image/jpeg' };
}

export async function uploadMetaMedia(buffer, mimeType) {
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_PHONE_NUMBER_ID) return null;
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', mimeType);
  form.append('file', new Blob([buffer], { type: mimeType }), 'upload');
  const { data } = await axios.post(
    `${META_API_URL}/${process.env.META_PHONE_NUMBER_ID}/media`,
    form,
    { headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` } }
  );
  return data.id;
}

// Mapea un MIME type al tipo de mensaje que espera la API de WhatsApp.
// Cualquier archivo que no sea audio/video/imagen (PDFs, Word, etc.) es 'document' —
// enviarlo como 'image' hace que Meta acepte el request pero el cliente nunca reciba el archivo.
export function resolveMetaMediaType(mimeType) {
  if (mimeType?.startsWith('audio/')) return 'audio';
  if (mimeType?.startsWith('video/')) return 'video';
  if (mimeType?.startsWith('image/')) return 'image';
  return 'document';
}

// Returns WA message ID on success, null if tokens not configured (mismo
// contrato que sendWhatsAppMessage — antes no devolvía nada, así que un
// archivo/audio enviado nunca podía recibir tildes de entregado/leído ni
// ser citado más adelante).
export async function sendWhatsAppMedia(to, mediaId, mimeType, fileName = null, replyToWaMsgId = null) {
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_PHONE_NUMBER_ID) return null;
  const type = resolveMetaMediaType(mimeType);
  const mediaObject = type === 'document' && fileName ? { id: mediaId, filename: fileName } : { id: mediaId };
  const { data } = await axios.post(
    `${META_API_URL}/${process.env.META_PHONE_NUMBER_ID}/messages`,
    {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type,
      [type]: mediaObject,
      ...(replyToWaMsgId && { context: { message_id: replyToWaMsgId } }),
    },
    { headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`, 'Content-Type': 'application/json' } }
  );
  return data.messages?.[0]?.id ?? null;
}

async function fetchMetaMediaInfo(mediaId) {
  const { data: info } = await axios.get(`${META_API_URL}/${mediaId}`, {
    headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` },
  });
  return info; // { url, mime_type, ... }
}

export async function getMetaMediaStream(mediaId, res) {
  if (!process.env.META_ACCESS_TOKEN) throw new Error('No META_ACCESS_TOKEN');
  const info = await fetchMetaMediaInfo(mediaId);
  const response = await axios.get(info.url, {
    headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` },
    responseType: 'stream',
  });
  res.setHeader('Content-Type', info.mime_type || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  response.data.pipe(res);
}

export async function downloadMetaMedia(mediaId) {
  if (!process.env.META_ACCESS_TOKEN) throw new Error('No META_ACCESS_TOKEN');
  const info = await fetchMetaMediaInfo(mediaId);
  const response = await axios.get(info.url, {
    headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` },
    responseType: 'arraybuffer',
  });
  return { buffer: Buffer.from(response.data), mimeType: info.mime_type || 'application/octet-stream' };
}

/** Arma el body de POST /{waba}/message_templates. Pura para poder testearla. */
export function buildTemplateCreatePayload({ name, language, category, bodyText, params = [], bodyExamples = null, header = null, button = null }) {
  const components = [];
  if (header?.format === 'IMAGE') {
    components.push({ type: 'HEADER', format: 'IMAGE', example: { header_handle: [header.handle] } });
  }
  const bodyComponent = { type: 'BODY', text: bodyText };
  // Meta exige un valor de ejemplo por cada variable del body
  const examples = bodyExamples ?? params.map((_, i) => `ejemplo${i + 1}`);
  if (examples.length > 0) bodyComponent.example = { body_text: [examples] };
  components.push(bodyComponent);
  if (button) {
    components.push({
      type: 'BUTTONS',
      buttons: [{
        type: 'URL',
        text: button.text,
        url: `${button.urlBase}/r/{{1}}`,
        example: [`${button.urlBase}/r/ejemplo1`],
      }],
    });
  }
  return { name, language, category, components };
}

export async function createMetaTemplate(opts) {
  const wabaId = process.env.META_WHATSAPP_BUSINESS_ACCOUNT_ID;
  const token  = process.env.META_ACCESS_TOKEN;
  if (!wabaId || !token) {
    throw new Error('META_WHATSAPP_BUSINESS_ACCOUNT_ID o META_ACCESS_TOKEN no configurados');
  }
  const { data } = await axios.post(
    `${META_API_URL}/${wabaId}/message_templates`,
    buildTemplateCreatePayload(opts),
    { headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }
  );
  return data; // { id, status, ... }
}

let cachedAppId = null;

/** La Resumable Upload API cuelga del App ID, no del WABA. Se saca del
    propio token (debug_token) para no pedir otra variable en Railway;
    META_APP_ID la pisa si alguna vez el token no alcanza. */
export async function getMetaAppId() {
  if (process.env.META_APP_ID) return process.env.META_APP_ID;
  if (cachedAppId) return cachedAppId;
  const token = process.env.META_ACCESS_TOKEN;
  try {
    const { data } = await axios.get(`${META_API_URL}/debug_token`, {
      params: { input_token: token, access_token: token },
    });
    cachedAppId = data?.data?.app_id ?? null;
  } catch (err) {
    console.error('[meta] getMetaAppId error:', err.response?.data ?? err.message);
  }
  if (!cachedAppId) throw new Error('No se pudo obtener el App ID de Meta; cargá META_APP_ID en Railway');
  return cachedAppId;
}

/** Sube la imagen de ejemplo que Meta exige para aprobar un header IMAGE y
    devuelve el handle. No sirve para enviar — para eso está uploadMetaMedia. */
export async function uploadTemplateSampleImage(buffer, mimeType) {
  const token = process.env.META_ACCESS_TOKEN;
  if (!token) throw new Error('META_ACCESS_TOKEN no configurado');
  const appId = await getMetaAppId();
  const { data: session } = await axios.post(`${META_API_URL}/${appId}/uploads`, null, {
    params: { file_name: 'header', file_length: buffer.length, file_type: mimeType, access_token: token },
  });
  const { data } = await axios.post(`${META_API_URL}/${session.id}`, buffer, {
    headers: { Authorization: `OAuth ${token}`, file_offset: '0', 'Content-Type': mimeType },
    maxBodyLength: Infinity,
  });
  if (!data?.h) throw new Error('Meta no devolvió el handle de la imagen');
  return data.h;
}

export async function fetchMetaTemplateStatuses() {
  if (!process.env.META_ACCESS_TOKEN || !process.env.META_WHATSAPP_BUSINESS_ACCOUNT_ID) return [];
  try {
    const { data } = await axios.get(
      `${META_API_URL}/${process.env.META_WHATSAPP_BUSINESS_ACCOUNT_ID}/message_templates`,
      {
        headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` },
        params: { fields: 'name,status,language,category,components,rejected_reason', limit: 100 },
      }
    );
    return data.data ?? [];
  } catch (err) {
    console.error('[meta] fetchMetaTemplateStatuses error:', err.response?.data ?? err.message);
    return [];
  }
}

// A diferencia de fetchMetaTemplateStatuses (todas, hasta 100, sin paginar —
// una difusión con más de 100 plantillas en la cuenta podía quedar afuera y
// el polling de "esperando aprobación" nunca la encontraba), esta busca una
// sola plantilla por nombre. No traga errores: el polling necesita enterarse
// si Meta no respondió, en vez de asumir silenciosamente que sigue pendiente.
export async function fetchMetaTemplateByName(name) {
  const { data } = await axios.get(
    `${META_API_URL}/${process.env.META_WHATSAPP_BUSINESS_ACCOUNT_ID}/message_templates`,
    {
      headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` },
      params: { name, fields: 'name,status,language,category,components,rejected_reason', limit: 100 },
    }
  );
  return data.data ?? [];
}

export function parseWhatsAppMessage(webhookBody) {
  try {
    const entry = webhookBody.entry?.[0];
    const change = entry?.changes?.[0];
    const value = change?.value;

    if (!value?.messages?.[0]) return null;

    const msg = value.messages[0];
    const contactName = value.contacts?.[0]?.profile?.name ?? 'Cliente';
    const replyToWaMsgId = msg.context?.id ?? null;

    // Respuesta de un WhatsApp Flow (formulario): los campos vienen en
    // response_json como string (incluye flow_token).
    if (msg.type === 'interactive' && msg.interactive?.type === 'nfm_reply') {
      let flowResponse = {};
      try { flowResponse = JSON.parse(msg.interactive.nfm_reply?.response_json ?? '{}') ?? {}; } catch { flowResponse = {}; }
      return {
        channel: 'whatsapp',
        from: msg.from,
        messageId: msg.id,
        text: '',
        type: 'flow_reply',
        flowResponse,
        mediaId: null,
        timestamp: msg.timestamp,
        contactName,
        replyToWaMsgId,
      };
    }

    if (msg.type === 'interactive') {
      const reply = msg.interactive?.list_reply ?? msg.interactive?.button_reply;
      return {
        channel: 'whatsapp',
        from: msg.from,
        messageId: msg.id,
        text: reply?.title ?? '',
        type: 'interactive',
        interactiveId: reply?.id ?? null,
        mediaId: null,
        timestamp: msg.timestamp,
        contactName,
        replyToWaMsgId,
      };
    }

    const MEDIA_TYPES = ['image', 'audio', 'video', 'document', 'sticker'];
    const mediaId = MEDIA_TYPES.includes(msg.type) ? msg[msg.type]?.id : null;
    const caption = MEDIA_TYPES.includes(msg.type) ? (msg[msg.type]?.caption ?? '') : '';

    return {
      channel: 'whatsapp',
      from: msg.from,
      messageId: msg.id,
      text: msg.text?.body ?? caption,
      type: msg.type,
      mediaId,
      timestamp: msg.timestamp,
      contactName,
      replyToWaMsgId,
    };
  } catch {
    return null;
  }
}

// Parses WA delivery status updates from webhook
export function parseWhatsAppStatusUpdate(webhookBody) {
  try {
    const entry = webhookBody.entry?.[0];
    const change = entry?.changes?.[0];
    const value = change?.value;
    if (!value?.statuses?.[0]) return null;
    const s = value.statuses[0];
    return {
      waMsgId: s.id,
      status: s.status, // 'sent', 'delivered', 'read', 'failed'
      recipientId: s.recipient_id,
      timestamp: s.timestamp,
      errors: s.errors ?? [],
    };
  } catch {
    return null;
  }
}

export function parseInstagramMessage(webhookBody) {
  try {
    const entry = webhookBody.entry?.[0];
    const messaging = entry?.messaging?.[0];

    if (!messaging?.message) return null;
    // Cada mensaje que mandamos vuelve como "echo" con nuestra propia cuenta
    // de IG como sender — si no lo ignoramos, el bot se contesta a sí mismo.
    if (messaging.message.is_echo) return null;
    if (process.env.META_IG_PAGE_ID && messaging.sender?.id === process.env.META_IG_PAGE_ID) return null;

    const attachments = messaging.message.attachments ?? [];
    const imageAttachment = attachments.find(a => a.type === 'image');
    const mainAttachment = imageAttachment ?? attachments[0];
    // IG llama "file" a los documentos; el resto del bot usa "document".
    const igType = mainAttachment?.type === 'file' ? 'document' : mainAttachment?.type;

    return {
      channel: 'instagram',
      from: messaging.sender.id,
      messageId: messaging.message.mid,
      text: messaging.message.text ?? '',
      type: igType ?? 'text',
      mediaUrl: mainAttachment?.payload?.url ?? null,
      timestamp: messaging.timestamp,
      contactName: null,
    };
  } catch {
    return null;
  }
}
