/**
 * Admin campaign routes, mounted at /admin.
 *
 *   GET /admin/campaigns?limit=&after=            → CampaignSummary[] (+ Link: rel="next")
 *   GET    /admin/campaigns/:campaignId/versions  → CampaignVersion[] (newest first)
 *   POST   /admin/campaigns                       → 201 new campaign (v1 empty draft)
 *   POST   /admin/campaigns/:campaignId/draft     → 200 draft updated / 201 draft created
 *   POST   /admin/campaigns/:campaignId/publish   → 200 published / 409 no draft
 *   DELETE /admin/campaigns/:campaignId           → 200 soft-deleted / 404 (admins only: 403 for editors)
 *
 * app.ts mounts this behind requireAuth: every route here has a logged-in user.
 */
import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { requireRole } from '../auth/auth.middleware.js';
import { createCampaignController } from './campaign.controller.js';
import { campaignIdParams, createCampaignBody, listCampaignsQuery, saveDraftBody } from './campaign.schemas.js';
import type { CampaignService } from './campaign.service.js';

export function createCampaignRouter(service: CampaignService): Router {
  const router = Router();
  const controller = createCampaignController(service);

  // Admin data changes constantly and is private: never cache it anywhere
  // (browser, proxy, CDN).
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/campaigns', validate({ query: listCampaignsQuery }), controller.list);
  router.get('/campaigns/:campaignId/versions', validate({ params: campaignIdParams }), controller.listVersions);

  router.post('/campaigns', validate({ body: createCampaignBody }), controller.create);
  router.post(
    '/campaigns/:campaignId/draft',
    validate({ params: campaignIdParams, body: saveDraftBody }),
    controller.saveDraft,
  );
  router.post('/campaigns/:campaignId/publish', validate({ params: campaignIdParams }), controller.publish);
  router.delete('/campaigns/:campaignId', requireRole('admin'), validate({ params: campaignIdParams }), controller.remove);

  return router;
}
