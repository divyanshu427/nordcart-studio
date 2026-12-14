/**
 * HTTP ↔ service. Each handler: read validated input → call the service →
 * send the response. No SQL, no business rules. Errors simply propagate:
 * Express 5 forwards them to the error handler.
 *
 * Status codes are decided HERE (HTTP is the controller's job): the service
 * says "created: true", the controller turns that into 201.
 */
import type { RequestHandler } from 'express';
import { getValidated } from '../../middleware/validate.js';
import { currentUser } from '../auth/auth.middleware.js';
import type { CampaignIdParams, CreateCampaignBody, ListCampaignsQuery, SaveDraftBody } from './campaign.schemas.js';
import type { CampaignService } from './campaign.service.js';

export function createCampaignController(service: CampaignService) {
  /**
   * The body stays a plain array (the CampaignSummary[] contract is unchanged);
   * the next page's URL goes in a standard Link header (RFC 8288), the way
   * GitHub's API paginates. No header = last page.
   */
  const list: RequestHandler = async (req, res) => {
    const { query } = getValidated<unknown, ListCampaignsQuery>(res);
    const page = await service.listCampaigns(query);
    if (page.nextAfter) {
      const next = new URLSearchParams({ limit: String(query.limit), after: page.nextAfter });
      res.set('Link', `<${req.baseUrl}${req.path}?${next}>; rel="next"`);
    }
    res.json(page.items);
  };

  const listVersions: RequestHandler = async (_req, res) => {
    const { params } = getValidated<CampaignIdParams>(res);
    res.json(await service.listVersions(params.campaignId));
  };

  const create: RequestHandler = async (_req, res) => {
    const { body } = getValidated<unknown, unknown, CreateCampaignBody>(res);
    res.status(201).json(await service.createCampaign(body, currentUser(res)));
  };

  const saveDraft: RequestHandler = async (_req, res) => {
    const { params, body } = getValidated<CampaignIdParams, unknown, SaveDraftBody>(res);
    const result = await service.saveDraft(params.campaignId, body, currentUser(res));
    res.status(result.created ? 201 : 200).json(result.body);
  };

  const publish: RequestHandler = async (_req, res) => {
    const { params } = getValidated<CampaignIdParams>(res);
    res.json(await service.publish(params.campaignId));
  };

  const remove: RequestHandler = async (_req, res) => {
    const { params } = getValidated<CampaignIdParams>(res);
    res.json(await service.deleteCampaign(params.campaignId));
  };

  return { list, listVersions, create, saveDraft, publish, remove };
}
