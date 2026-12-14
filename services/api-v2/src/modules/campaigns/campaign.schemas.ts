/**
 * Zod schemas for campaign requests. Validation happens at the edge (the route),
 * so services can trust their inputs.
 *
 * Unknown body keys are stripped (Zod's default): a client sending
 * { status: 'published' } can't sneak a field past us.
 */
import { campaignConfigSchema } from '@nordcart/shared';
import { z } from 'zod';

/** :campaignId in the URL is the campaign's PUBLIC id: a UUID. */
export const campaignIdParams = z.object({
  campaignId: z.string().uuid('campaignId must be a UUID'),
});
export type CampaignIdParams = z.infer<typeof campaignIdParams>;

/**
 * GET /admin/campaigns?limit=50&after=<campaignId>
 *
 *   limit  page size, 1-100 (default 50): a list endpoint must never return "everything"
 *   after  the campaignId of the LAST item of the previous page (keyset cursor).
 *          A public id, not created_at/id: internal ids never leave the API.
 */
export const LIST_PAGE_SIZE = { default: 50, max: 100 } as const;
export const listCampaignsQuery = z.object({
  limit: z.coerce
    .number({ invalid_type_error: 'limit must be a number' })
    .int('limit must be a whole number')
    .min(1, 'limit must be at least 1')
    .max(LIST_PAGE_SIZE.max, `limit must be at most ${LIST_PAGE_SIZE.max}`)
    .default(LIST_PAGE_SIZE.default),
  after: z.string().uuid('after must be a campaignId (UUID)').optional(),
});
export type ListCampaignsQuery = z.infer<typeof listCampaignsQuery>;

export const DEFAULT_CAMPAIGN_NAME = 'Untitled Campaign';

/**
 * Surrounding spaces are removed first, so "   " counts as empty.
 * 255 = campaigns.name VARCHAR(255). (JS counts an emoji as 2, MySQL as 1, so
 * this check is slightly stricter than the column: it can never let an
 * over-long name through.)
 */
const campaignName = z
  .string({ invalid_type_error: 'name must be a string' })
  .trim()
  .min(1, 'name must not be empty')
  .max(255, 'name must be at most 255 characters');

/**
 * An ISO 8601 date-time WITH a time zone ("2027-01-01T09:00:00Z" or
 * "...T10:00:00+01:00"), converted to a Date (stored in UTC).
 * Without a zone, "09:00" would be ambiguous: whose 09:00?
 * null = "no limit" (clears the value).
 */
const scheduleTime = z
  .string()
  .datetime({ offset: true, message: 'must be an ISO 8601 date-time with a time zone, e.g. 2027-01-01T09:00:00Z' })
  .transform((value) => new Date(value))
  .nullable();

/** POST /admin/campaigns. The whole body is optional: `curl -X POST` alone works too. */
export const createCampaignBody = z
  .object({
    name: campaignName.default(DEFAULT_CAMPAIGN_NAME),
  })
  .default({});
export type CreateCampaignBody = z.infer<typeof createCampaignBody>;

/**
 * POST /admin/campaigns/:campaignId/draft
 *
 *   name        optional; renames the campaign
 *   configJson  required; must pass the same schema the admin editor uses
 *   startsAt    optional; undefined = keep the current value, null = clear it
 *   endsAt      optional; same rules; must be after startsAt
 */
export const saveDraftBody = z
  .object({
    name: campaignName.optional(),
    configJson: campaignConfigSchema,
    startsAt: scheduleTime.optional(),
    endsAt: scheduleTime.optional(),
  })
  .superRefine((body, ctx) => {
    // Only checkable here when BOTH are in the request. If one comes from the
    // database, the service checks it (and the CHECK constraint is the last line).
    if (body.startsAt && body.endsAt && body.endsAt <= body.startsAt) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['endsAt'], message: 'endsAt must be after startsAt' });
    }
  });
export type SaveDraftBody = z.infer<typeof saveDraftBody>;
