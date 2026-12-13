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
