// Resumen de plantillas enviadas desde una fecha: entregadas vs. fallidas, por código de error.
// Uso: node scripts/templates-today.mjs 2026-12-04
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import admin from 'firebase-admin';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });
const { FIREBASE_PROJECT_ID, FIREBASE_PRIVATE_KEY, FIREBASE_CLIENT_EMAIL } = process.env;
admin.initializeApp({
  credential: admin.credential.cert({ projectId: FIREBASE_PROJECT_ID, privateKey: FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'), clientEmail: FIREBASE_CLIENT_EMAIL }),
});
const db = admin.firestore();
const since = new Date(`${process.argv[2] || new Date().toISOString().slice(0, 10)}T00:00:00-03:00`);

const snap = await db.collection('bot-altorancho_conversations').where('updatedAt', '>=', since).get();
const byStatus = {};
const byErr = {};
const failedChats = new Map();
for (const doc of snap.docs) {
  for (const m of doc.data().messages || []) {
    const ts = m.timestamp?.toDate?.() ?? new Date(m.timestamp);
    if (!(ts >= since) || !/^\[Plantilla/.test(String(m.content || ''))) continue;
    byStatus[m.msgStatus || 'sin estado'] = (byStatus[m.msgStatus || 'sin estado'] || 0) + 1;
    if (m.msgStatus === 'error') {
      const code = String(m.msgError || '').split(' ')[0];
      byErr[code] = (byErr[code] || 0) + 1;
      failedChats.set(doc.id, code);
    }
  }
}
console.log('chats tocados desde', since.toISOString(), ':', snap.size);
console.log('plantillas por estado:', JSON.stringify(byStatus));
console.log('errores por código:', JSON.stringify(byErr));
console.log('chats con fallas:', [...failedChats].map(([id, c]) => `${id}(${c})`).join(', '));
process.exit(0);
