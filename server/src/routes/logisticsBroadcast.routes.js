import { Router } from 'express';
import {
  listLogisticsTemplates, createLogisticsTemplate, refreshLogisticsTemplate,
  previewList, sendLogisticsTest, listBroadcasts, getBroadcast, createBroadcast, retryBroadcast,
} from '../services/logisticsBroadcast.service.js';

// Avisos masivos de Logística (pestaña de SimpliRoute). Abierto a todos los
// roles logueados, igual que la página de SimpliRoute.
const router = Router();

const handle = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (err) {
    if (!err.status) console.error('[logistics-broadcast]', err);
    res.status(err.status ?? 500).json({ error: err.message });
  }
};

router.get('/templates', handle(async () => ({ templates: await listLogisticsTemplates() })));
router.post('/templates', handle(async (req) => ({ template: await createLogisticsTemplate(req.body ?? {}) })));
router.post('/templates/:id/refresh', handle(async (req) => ({ template: await refreshLogisticsTemplate(req.params.id) })));

router.post('/preview', handle(async (req) => previewList(req.body ?? {})));
router.post('/test', handle(async (req) => sendLogisticsTest({ ...(req.body ?? {}), sentBy: req.agent?.email ?? null })));

router.get('/', handle(async () => ({ broadcasts: await listBroadcasts() })));
router.post('/', handle(async (req) => createBroadcast({ ...(req.body ?? {}), createdBy: req.agent?.email ?? null })));
router.get('/:id', handle(async (req) => getBroadcast(req.params.id)));
router.post('/:id/retry', handle(async (req) => retryBroadcast(req.params.id, req.agent?.email ?? null)));

export default router;
