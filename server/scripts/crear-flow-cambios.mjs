// Alta / actualización del WhatsApp Flow de cambios y devoluciones
// (returnsForm.js). Sube src/data/cambios-flow.json a la cuenta de WhatsApp.
// Lee todo de las variables de entorno; correrlo con las de Railway:
//
//   railway run node scripts/crear-flow-cambios.mjs              → crea (o actualiza) y valida
//   railway run node scripts/crear-flow-cambios.mjs --publicar   → además lo publica
//
// Si ya existe, pasar FLOW_ID=<id> (o tener META_RETURNS_FLOW_ID) para
// actualizar ese en vez de crear otro. Un Flow publicado no se puede editar:
// para cambiarlo, correr con --nuevo (ignora META_RETURNS_FLOW_ID y crea otro)
// y después cambiar META_RETURNS_FLOW_ID en Railway.
import { readFileSync } from 'node:fs';

const { META_ACCESS_TOKEN: token, META_WHATSAPP_BUSINESS_ACCOUNT_ID: wabaId } = process.env;
const nuevo = process.argv.includes('--nuevo');
const existingId = nuevo ? null : (process.env.FLOW_ID || process.env.META_RETURNS_FLOW_ID || null);
const publicar = process.argv.includes('--publicar');
if (!token || !wabaId) { console.error('Faltan META_ACCESS_TOKEN / META_WHATSAPP_BUSINESS_ACCOUNT_ID'); process.exit(1); }

const API = 'https://graph.facebook.com/v21.0';
async function call(method, path, body) {
  const isForm = body instanceof FormData;
  const res = await fetch(`${API}/${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(isForm ? {} : { 'Content-Type': 'application/json' }) },
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${JSON.stringify(data.error ?? data)}`);
  return data;
}

const flowJson = readFileSync(new URL('../src/data/cambios-flow.json', import.meta.url), 'utf8');

let flowId = existingId;
if (!flowId) {
  const created = await call('POST', `${wabaId}/flows`, { name: `altorancho_cambios_${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}`, categories: ['OTHER'] });
  flowId = created.id;
  console.log('Flow creado:', flowId);
} else {
  console.log('Actualizando flow existente:', flowId);
}

const form = new FormData();
form.append('file', new Blob([flowJson], { type: 'application/json' }), 'flow.json');
form.append('name', 'flow.json');
form.append('asset_type', 'FLOW_JSON');
const upload = await call('POST', `${flowId}/assets`, form);
const errors = upload.validation_errors ?? [];
if (errors.length) {
  console.error('Errores de validación de Meta:');
  for (const e of errors) console.error(' -', JSON.stringify(e));
  process.exit(1);
}
console.log('JSON subido sin errores de validación');

if (publicar) {
  await call('POST', `${flowId}/publish`);
  console.log('Flow publicado');
}
const info = await call('GET', `${flowId}?fields=name,status,validation_errors,preview.invalidate(false)`);
console.log('Estado:', info.status, '| preview:', info.preview?.preview_url ?? '-');
console.log(`\nMETA_RETURNS_FLOW_ID=${flowId}`);
