import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import cron from 'node-cron';

import webhookRoutes from './routes/webhook.routes.js';
import simpliRouteRoutes from './routes/simpliroute.routes.js';
import knowledgeRoutes from './routes/knowledge.routes.js';
import conversationRoutes from './routes/conversation.routes.js';
import configRoutes, { brandRouter } from './routes/config.routes.js';
import tiendaNubeRoutes from './routes/tiendanube.routes.js';
import customerRoutes from './routes/customer.routes.js';
import testRoutes from './routes/test.routes.js';
import authRoutes from './routes/auth.routes.js';
import labelRoutes from './routes/label.routes.js';
import statsRoutes, { waitingRouter } from './routes/stats.routes.js';
import quickReplyRoutes from './routes/quickreply.routes.js';
import templateRoutes from './routes/template.routes.js';
import costsRoutes from './routes/costs.routes.js';
import { initFirebase } from './services/firebase.service.js';
import departmentRoutes from './routes/department.routes.js';
import notificationsRoutes from './routes/notifications.routes.js';
import campaignRoutes from './routes/campaign.routes.js';
import logisticsBroadcastRoutes from './routes/logisticsBroadcast.routes.js';
import redirectRoutes from './routes/redirect.routes.js';
import { seedAgentsIfNeeded } from './services/auth.service.js';
import { seedDepartmentsIfNeeded } from './services/department.service.js';
import { requireAuth, requireAtLeastAtencionCliente } from './middleware/requireAuth.js';
import { closeInactiveConversations } from './services/inactivity.service.js';
import { syncAllTiendaNubeCustomers } from './services/customer.service.js';
import { refreshRecentAttributions } from './services/campaign.service.js';
import { sendEscalationFollowups } from './services/escalation.service.js';
import { sendPickupFollowups } from './services/notifications.service.js';
import { sendPaymentReminders } from './services/paymentReminder.service.js';
import { reconcileBotCarts } from './services/botCart.service.js';
import { closeIdleBotConversations } from './services/botAutoClose.js';

const app = express();
const PORT = process.env.PORT || 3001;

// Init Firebase
initFirebase();
seedAgentsIfNeeded().catch(err => console.error('[seed] Error seeding agents:', err));
seedDepartmentsIfNeeded().catch(err => console.error('[seed] Error seeding departments:', err));

// Inactivity cron: runs every hour, closes bot-handled conversations idle >24h
cron.schedule('0 * * * *', () => {
  closeInactiveConversations().catch(err => console.error('[cron] inactivity error:', err));
});

// Escalation followup: every 30min, sends a reminder to clients waiting >2hs without agent response
cron.schedule('*/30 * * * *', () => {
  sendEscalationFollowups().catch(err => console.error('[cron] escalation followup error:', err));
});

// Pickup followups: once a day, sends day-3/day-7 reminder templates for
// orders still pending pickup after the initial notification
cron.schedule('0 10 * * *', () => {
  sendPickupFollowups().catch(err => console.error('[cron] pickup followup error:', err));
});

// Recordatorio de pago por transferencia: cada 10 min revisa pedidos de
// Pago Nube pendientes (aviso a los N min de la compra y otro al día
// siguiente). Apagado hasta que se prenda en Notificaciones.
// Cada hora: cruza los carritos que armó el bot con los pedidos pagados de
// TiendaNube (estadística de carritos).
cron.schedule('20 * * * *', () => {
  reconcileBotCarts().catch(err => console.error('[cron] carritos del bot:', err.message));
});

cron.schedule('*/10 * * * *', () => {
  sendPaymentReminders().catch(err => console.error('[cron] payment reminder error:', err.message));
});

// Token de Instagram (dura 60 días): se renueva solo, 1 vez por semana.
cron.schedule('30 3 * * *', () => {
  refreshInstagramTokenIfNeeded().catch(err => console.error('[cron] ig token refresh error:', err.response?.data?.error?.message ?? err.message));
});

// Sync masivo de contactos desde Tienda Nube, 1 vez al día (4am) — mantiene
// montos gastados / cantidad de pedidos / última compra al día para segmentar.
cron.schedule('0 4 * * *', () => {
  syncAllTiendaNubeCustomers().catch(err => console.error('[cron] tiendanube sync error:', err.message));
});

// Ventas atribuidas a difusiones: después del sync de Tienda Nube (4am), con
// margen por si el sync tarda.
cron.schedule('0 6 * * *', () => {
  refreshRecentAttributions().catch(err => console.error('[cron] attribution error:', err.message));
});

// Middleware
const allowedOrigins = [
  'http://localhost:5173',
  ...(process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(',').map(s => s.trim()) : []),
].filter(Boolean);
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || allowedOrigins.includes(origin)) cb(null, true);
    else cb(new Error('CORS not allowed'));
  },
  credentials: true,
}));
app.use(morgan('dev'));

// Raw body para validación de firma Meta (debe ir antes del JSON parser)
app.use('/api/webhook', express.raw({ type: 'application/json' }));
// 2mb: los avisos masivos de Logística mandan el listado de teléfonos entero.
app.use(express.json({ limit: '2mb' }));

// Routes (public)
app.use('/api/webhook', webhookRoutes);
app.use('/api/simpliroute-webhook', simpliRouteRoutes);
app.use('/api/auth', authRoutes);
// Redirect de links cortos de difusiones — lo clickea el destinatario final
// desde WhatsApp, no un agente logueado, así que va sin requireAuth.
app.use('/r', redirectRoutes);

// Routes (protected)
// Operador can access: conversations (filtered), labels
// atencion_cliente + admin: all of the below
app.use('/api/conversations', requireAuth, conversationRoutes);
app.use('/api/labels', requireAuth, labelRoutes);

// Livianos y sin datos sensibles: los usa el panel de cualquier rol (operadores
// incluidos) para el nombre/color de marca y el contador de "esperando".
// Van antes de /api/config y /api/stats (este último exige atencion_cliente).
app.use('/api/config/brand',  requireAuth, brandRouter);
app.use('/api/stats/waiting', requireAuth, waitingRouter);

// Requires at least atencion_cliente
app.use('/api/knowledge',    requireAuth, requireAtLeastAtencionCliente, knowledgeRoutes);
// Los operadores necesitan leer la config (ej: seguimiento de retiro en
// Notificaciones) — la restricción de escritura vive dentro del router.
app.use('/api/config',        requireAuth, configRoutes);
app.use('/api/tiendanube',    requireAuth, requireAtLeastAtencionCliente, tiendaNubeRoutes);
// Un operador que atiende una conversación derivada necesita ver el perfil
// del cliente (compras, notas) y poder actualizarlo — no es una acción de
// administración global como el resto de este bloque.
app.use('/api/customers',     requireAuth, customerRoutes);
app.use('/api/test',          requireAuth, requireAtLeastAtencionCliente, testRoutes);
app.use('/api/stats',         requireAuth, requireAtLeastAtencionCliente, statsRoutes);
app.use('/api/quick-replies', requireAuth, requireAtLeastAtencionCliente, quickReplyRoutes);
// Los operadores necesitan leer templates para usar Notificaciones — la
// restricción de escritura (crear/sincronizar/borrar) vive dentro del router.
app.use('/api/templates',     requireAuth, templateRoutes);
app.use('/api/costs',         requireAuth, requireAtLeastAtencionCliente, costsRoutes);
// El propio router ya restringe crear/editar/borrar a requireAdmin —
// la lectura la necesita cualquier operador para derivar conversaciones.
app.use('/api/departments',   requireAuth, departmentRoutes);
app.use('/api/notifications',  requireAuth, notificationsRoutes);
app.use('/api/campaigns',     requireAuth, requireAtLeastAtencionCliente, campaignRoutes);
// Avisos masivos de Logística (pestaña de SimpliRoute): cualquier rol, como esa página.
app.use('/api/logistics-broadcasts', requireAuth, logisticsBroadcastRoutes);

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', version: '1.0.0', service: 'bot-altorancho' });
});

app.listen(PORT, () => {
  console.log(`[server] BOT-ALTORANCHO corriendo en puerto ${PORT}`);
});

// Cada 30 min: archiva las charlas que atendió solo el bot y quedaron
// inactivas (ver botAutoClose.js) para que cuenten como resueltas por el bot.
const runAutoClose = () => closeIdleBotConversations().catch(err => console.error('[autoClose] Error:', err.message));
setTimeout(runAutoClose, 2 * 60 * 1000);
setInterval(runAutoClose, 30 * 60 * 1000);

export default app;
