/**
 * Campaign business logic. Knows nothing about HTTP (no req/res): it takes plain
 * values and returns plain objects, or throws AppErrors.
 *
 * THE WRITE PATTERN (every write on an existing campaign):
 *
 *   withTransaction(pool, async (tx) => {
 *     const campaign = await repository.lockCampaign(tx, publicId);   // 1. lock FIRST
 *     if (!campaign) throw new NotFoundError(...);                     //    (404 if missing)
 *     ...read, decide, write, all with `tx`...                         // 2. safe: we hold the lock
 *   });                                                                // 3. commit releases the lock
 *
 * Two requests for the same campaign can't interleave: the second waits at
 * step 1 until the first commits, then sees its result. Without the lock, both
 * could read "no draft" and both insert one; the unique keys would reject the
 * second (409), but the lock means it never gets that far.
 */
import { campaignConfigSchema, type CampaignSummary } from '@nordcart/shared';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'mysql2/promise';
import { withTransaction } from '../../db/transaction.js';
import { ConflictError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { formatZodIssues } from '../../middleware/errorHandler.js';
import {
  toCampaignSummary,
  toCampaignVersion,
  type CampaignVersionResponse,
  type CreatedCampaignResponse,
  type PublishedResponse,
  type SavedDraftResponse,
} from './campaign.mapper.js';
import type { AuthUser } from '../auth/auth.service.js';
import * as repository from './campaign.repository.js';
import type { CreateCampaignBody, ListCampaignsQuery, SaveDraftBody } from './campaign.schemas.js';

const campaignNotFound = () => new NotFoundError('Campaign not found', { code: 'CAMPAIGN_NOT_FOUND' });

export interface SaveDraftResult {
  /** true = a new draft version was created; false = the existing draft was updated. */
  created: boolean;
  body: SavedDraftResponse;
}

export class CampaignService {
  constructor(private readonly pool: Pool) {}

  // ---------------------------------------------------------------- reads

  /**
   * One page, plus where the next one starts (undefined = this was the last page).
   * Asks for limit + 1 rows: the extra row only answers "is there more?", which
   * is cheaper than a separate COUNT(*) over the whole table.
   */
  async listCampaigns(query: ListCampaignsQuery): Promise<{ items: CampaignSummary[]; nextAfter?: string }> {
    let after: repository.ListPosition | undefined;
    if (query.after) {
      after = await repository.findListPosition(this.pool, query.after);
      if (!after) {
        throw new ValidationError('Invalid request', {
          details: [{ location: 'query', path: 'after', message: 'no campaign has this id' }],
        });
      }
    }

    const rows = await repository.listCampaigns(this.pool, { limit: query.limit + 1, after });
    const items = rows.slice(0, query.limit).map(toCampaignSummary);
    return rows.length > query.limit ? { items, nextAfter: items.at(-1)!.campaignId } : { items };
  }

  /** 404 if the campaign doesn't exist or was deleted. A campaign always has ≥ 1 version. */
  async listVersions(publicId: string): Promise<CampaignVersionResponse[]> {
    const campaign = await repository.findCampaignByPublicId(this.pool, publicId);
    if (!campaign) throw campaignNotFound();
    const rows = await repository.listVersions(this.pool, campaign.id);
    return rows.map((row) => toCampaignVersion(campaign, row));
  }

  // --------------------------------------------------------------- writes

  /**
   * A new campaign always starts with version 1 as an empty draft.
   * Both rows in ONE transaction: there is never a campaign without a version.
   * (No lock needed: nobody else can know this brand-new id yet.)
   */
  async createCampaign(input: CreateCampaignBody, actor: AuthUser): Promise<CreatedCampaignResponse> {
    return withTransaction(this.pool, async (tx) => {
      // Generated INSIDE the transaction: if a deadlock retry runs this again,
      // it simply gets a fresh id (nothing from the failed attempt was committed).
      const publicId = randomUUID();
      const campaignId = await repository.insertCampaign(tx, { publicId, name: input.name, createdBy: actor.id });
      const emptyDraft = { config: { blocks: [] }, startsAt: null, endsAt: null };
      await repository.insertDraft(tx, campaignId, 1, emptyDraft, actor.id);
      return { campaignId: publicId, name: input.name, version: 1, status: 'draft' };
    });
  }

  /**
   * Save the editor's work.
   *   - draft exists → overwrite it                  → created: false (HTTP 200)
   *   - no draft     → new draft with version MAX+1  → created: true  (HTTP 201)
   * Published versions are never touched: editing after a publish starts a new draft.
   */
  async saveDraft(publicId: string, input: SaveDraftBody, actor: AuthUser): Promise<SaveDraftResult> {
    return withTransaction(this.pool, async (tx) => {
      const campaign = await repository.lockCampaign(tx, publicId);
      if (!campaign) throw campaignNotFound();

      if (input.name !== undefined && input.name !== campaign.name) {
        await repository.renameCampaign(tx, campaign.id, input.name);
      }

      const draft = await repository.findDraft(tx, campaign.id);

      // Schedule: a field the client didn't send keeps its current value
      // (undefined = "unchanged", null = "clear"). A new draft starts unscheduled.
      const startsAt = input.startsAt !== undefined ? input.startsAt : (draft?.starts_at ?? null);
      const endsAt = input.endsAt !== undefined ? input.endsAt : (draft?.ends_at ?? null);
      // The schema checked this when BOTH were sent; here one may come from the
      // database. (chk_cv_schedule would also reject it, but with a vaguer message.)
      if (startsAt && endsAt && endsAt <= startsAt) {
        throw new ValidationError('Invalid request', {
          details: [{ location: 'body', path: 'endsAt', message: 'endsAt must be after startsAt' }],
        });
      }

      const content = { config: input.configJson, startsAt, endsAt };

      if (draft) {
        await repository.updateDraft(tx, draft.id, content);
        return {
          created: false,
          body: { campaignId: publicId, version: draft.version, status: 'draft', message: 'Draft updated' },
        };
      }

      // Safe ONLY because we hold the lock: nobody else can insert a version
      // of this campaign between reading MAX and inserting MAX + 1.
      const version = await repository.nextVersionNumber(tx, campaign.id);
      await repository.insertDraft(tx, campaign.id, version, content, actor.id);
      return {
        created: true,
        body: { campaignId: publicId, version, status: 'draft', message: 'Draft created' },
      };
    });
  }

  /**
   * Promote the draft to published, in place (same row, same version number).
   * Two people clicking Publish at once: the first locks, publishes and commits;
   * the second then gets the lock, finds no draft, and gets 409. Exactly one
   * publish happens.
   */
  async publish(publicId: string): Promise<PublishedResponse> {
    return withTransaction(this.pool, async (tx) => {
      const campaign = await repository.lockCampaign(tx, publicId);
      if (!campaign) throw campaignNotFound();

      const draft = await repository.findDraft(tx, campaign.id);
      if (!draft) throw new ConflictError('No draft to publish', { code: 'NO_DRAFT' });

      // Re-validate what's STORED, not what a client once sent. The row may
      // predate a schema change, or have been written by another tool. The
      // storefront renders this JSON directly: never publish something it can't render.
      const check = campaignConfigSchema.safeParse(draft.config_json);
      if (!check.success) {
        throw new ConflictError('The draft is not valid and cannot be published', {
          code: 'DRAFT_INVALID',
          details: formatZodIssues(check.error.issues, 'draft.configJson'),
        });
      }

      await repository.publishDraft(tx, draft.id);
      return { campaignId: publicId, version: draft.version, status: 'published', message: 'Campaign published' };
    });
  }

  /** Soft delete. Deleting an already-deleted (or unknown) campaign → 404. */
  async deleteCampaign(publicId: string): Promise<{ message: string }> {
    const deleted = await repository.softDeleteCampaign(this.pool, publicId);
    if (!deleted) throw campaignNotFound();
    return { message: 'Campaign deleted' };
  }
}
