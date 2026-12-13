/**
 * Public storefront routes, mounted at /storefront.
 *
 *   GET /storefront/campaigns/active → { campaignId, name, version, configJson, publishedAt } | 404
 */
import { Router } from 'express';
import type { StorefrontService } from './storefront.service.js';

/** Seconds browsers/CDNs may reuse the active campaign before asking again. */
export const STOREFRONT_CACHE_SECONDS = 30;

export function createStorefrontRouter(service: StorefrontService): Router {
  const router = Router();

  router.get('/campaigns/active', async (_req, res) => {
    const campaign = await service.getActiveCampaign();
    // Public, identical for every visitor, read on every page view: cache it
    // briefly. Thousands of shoppers then cost a few database queries per
    // minute instead of one each. Trade-off: a newly published campaign can
    // take up to 30 s to appear. (Only successful responses are cached.)
    res.setHeader('Cache-Control', `public, max-age=${STOREFRONT_CACHE_SECONDS}`);
    res.json(campaign);
  });

  return router;
}
