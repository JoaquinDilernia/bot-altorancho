// Cliente HTTP de la API de cambios web del punto de venta (backend Reportes,
// rutas /api/pos/bot/web-returns…). Se autentica con la clave compartida del
// bot (header x-pos-bot-key). Todos los errores salen como PosReturnsError
// con un mensaje legible en castellano, para loguear o pasárselo a Claude.
//
// Env: POS_API_URL (URL del backend; con o sin /api/pos al final) y
// POS_BOT_SECRET (misma clave que POS_BOT_SECRET en el backend).

export const POS_TIMEOUT_MS = 20_000;

export class PosReturnsError extends Error {
  constructor(message, { status = null, code = null } = {}) {
    super(message);
    this.name = 'PosReturnsError';
    this.status = status;
    this.code = code; // not_configured | timeout | network | http | bad_response
  }
}

// Acepta "https://x.app", "https://x.app/" o "https://x.app/api/pos".
export function posApiBase(url) {
  const base = String(url ?? '').trim().replace(/\/+$/, '');
  if (!base) return '';
  return base.endsWith('/api/pos') ? base : `${base}/api/pos`;
}

export function createPosReturnsClient({ baseUrl, secret, fetchImpl = globalThis.fetch, timeoutMs = POS_TIMEOUT_MS } = {}) {
  const base = posApiBase(baseUrl);

  async function request(method, path, { query = null, body = undefined } = {}) {
    if (!base || !secret) {
      throw new PosReturnsError('El sistema de cambios no está configurado (faltan POS_API_URL o POS_BOT_SECRET)', { code: 'not_configured' });
    }
    let url = `${base}${path}`;
    if (query) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null && String(v).trim() !== '') qs.set(k, String(v).trim());
      }
      const s = qs.toString();
      if (s) url += `?${s}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers: {
          'x-pos-bot-key': secret,
          Accept: 'application/json',
          ...(body !== undefined && { 'Content-Type': 'application/json' }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) {
        throw new PosReturnsError(`El sistema de cambios no respondió a tiempo (${Math.round(timeoutMs / 1000)} s)`, { code: 'timeout' });
      }
      throw new PosReturnsError(`No se pudo conectar con el sistema de cambios: ${err?.message ?? err}`, { code: 'network' });
    } finally {
      clearTimeout(timer);
    }

    const raw = await res.text().catch(() => '');
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); } catch { data = null; }
    }
    if (!res.ok) {
      const detail = (data && typeof data.error === 'string' && data.error.trim()) || `error ${res.status}`;
      throw new PosReturnsError(`Sistema de cambios: ${detail}`, { status: res.status, code: 'http' });
    }
    if (data === null || typeof data !== 'object') {
      throw new PosReturnsError('El sistema de cambios devolvió una respuesta inválida', { status: res.status, code: 'bad_response' });
    }
    return data;
  }

  const enc = encodeURIComponent;
  return {
    findPurchase: ({ ref, phone, email } = {}) =>
      request('GET', '/bot/web-returns/purchase', { query: { ref, phone, email } }),
    createWebReturn: (body) => request('POST', '/bot/web-returns', { body }),
    createLocalReturn: (body) => request('POST', '/bot/web-returns/local', { body }),
    uploadEvidence: (id, { base64, mimetype }) =>
      request('POST', `/bot/web-returns/${enc(id)}/evidence`, { body: { base64, mimetype } }),
    getReturnStatus: (id) => request('GET', `/bot/web-returns/${enc(id)}`),
  };
}

// Cliente con la configuración del entorno, leída en cada llamada (así un
// cambio de variables en Railway no exige tocar código).
const envClient = () => createPosReturnsClient({ baseUrl: process.env.POS_API_URL, secret: process.env.POS_BOT_SECRET });

export const findPurchase = (q) => envClient().findPurchase(q);
export const createWebReturn = (body) => envClient().createWebReturn(body);
export const createLocalReturn = (body) => envClient().createLocalReturn(body);
export const uploadEvidence = (id, file) => envClient().uploadEvidence(id, file);
export const getReturnStatus = (id) => envClient().getReturnStatus(id);
