/**
 * Admin campaign routes, mounted at /admin.
 *
 *   GET /admin/campaigns                          → CampaignSummary[]
 *   GET /admin/campaigns/:campaignId/versions     → CampaignVersion[] (newest first)
 *
 * Phase 6 adds: POST /campaigns, POST /:id/draft, POST /:id/publish, DELETE /:id.
 */
import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { createCampaignController } from './campaign.controller.js';
import { campaignIdParams } from './campaign.schemas.js';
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

  router.get('/campaigns', controller.list);
  router.get('/campaigns/:campaignId/versions', validate({ params: campaignIdParams }), controller.listVersions);

  return router;
}
