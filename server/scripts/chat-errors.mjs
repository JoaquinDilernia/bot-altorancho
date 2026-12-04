// Diagnóstico de envíos fallidos de un chat: estado, error de Meta y datos del contacto.
// Uso: node scripts/chat-errors.mjs 5491134590842 [5411...]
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

for (const id of process.argv.slice(2)) {
  const doc = await db.collection('bot-altorancho_conversations').doc(id).get();
  console.log(`\n=== ${id}: ${doc.exists ? 'existe' : 'NO existe'}`);
  if (!doc.exists) continue;
  const d = doc.data();
  const { messages = [], ...rest } = d;
  console.log('campos:', JSON.stringify(Object.fromEntries(Object.entries(rest).filter(([k]) => !/summary|history/i.test(k)).map(([k, v]) => [k, v?.toDate ? v.toDate() : v]))).slice(0, 800));
  console.log('mensajes:', messages.length, '| del cliente:', messages.filter((m) => m.role === 'user').length);
  for (const m of messages.slice(-12)) {
    const ts = m.timestamp?.toDate?.() ?? m.timestamp;
    console.log(`[${ts}] (${m.role}) ${String(m.content || '').slice(0, 80)} | status=${m.msgStatus || '-'} | err=${m.msgError || '-'} | waMsgId=${m.waMsgId || '-'}`);
  }
}
process.exit(0);
