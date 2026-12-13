/**
 * Campaign repository: ALL SQL for campaigns lives here, and nothing else does.
 *
 * Rules (Phase 4):
 *   - every function takes a Queryable (pool or transaction connection)
 *   - every value goes through a ? placeholder
 *   - explicit column lists, never SELECT *
 *   - soft-deleted campaigns (deleted_at IS NOT NULL) are invisible everywhere
 *   - returns raw rows; campaign.mapper.ts converts them for the API
 */
import type { Queryable } from '../../db/transaction.js';
import type { ActiveCampaignRow, CampaignRow, CampaignSummaryRow, CampaignVersionRow } from './campaign.mapper.js';

/**
 * Live campaigns, newest first, each with its LATEST version (highest number,
 * draft or published).
 *
 * Why a correlated subquery? Measured with EXPLAIN ANALYZE on 5,000 campaigns /
 * 25,000 versions (see docs/learning/phase-5-read-endpoints.md):
 *
 *   variant                     all rows   first 20 rows (LIMIT 20)
 *   correlated subquery (this)    35 ms        0.24 ms
 *   ROW_NUMBER() window           31 ms       29.5  ms
 *   GROUP BY derived table        21 ms       20    ms
 *
 * For the FULL list, GROUP BY is fastest. But this list is meant to be paginated,
 * and then the correlated subquery wins by ~100x: it walks
 * idx_campaigns_deleted_created already in the right order and stops after one
 * page, doing one index lookup per campaign, while the others must process every
 * version before returning anything.
 */
export async function listCampaigns(db: Queryable): Promise<CampaignSummaryRow[]> {
  const [rows] = await db.execute<CampaignSummaryRow[]>(
    `SELECT c.public_id,
            c.name,
            v.version                            AS latest_version,
            v.status                             AS latest_status,
            c.created_at,
            GREATEST(c.updated_at, v.updated_at) AS updated_at
       FROM campaigns c
       JOIN campaign_versions v
         ON v.campaign_id = c.id
        AND v.version = (SELECT MAX(v2.version) FROM campaign_versions v2 WHERE v2.campaign_id = c.id)
      WHERE c.deleted_at IS NULL
      ORDER BY c.created_at DESC, c.id DESC`,
  );
  return rows;
}

/** A live campaign by its public UUID, or undefined. */
export async function findCampaignByPublicId(db: Queryable, publicId: string): Promise<CampaignRow | undefined> {
  const [rows] = await db.execute<CampaignRow[]>(
    `SELECT id, public_id, name, created_at, updated_at
       FROM campaigns
      WHERE public_id = ? AND deleted_at IS NULL`,
    [publicId],
  );
  return rows[0];
}

/** All versions of one campaign, NEWEST FIRST (the admin editor relies on versions[0] being the latest). */
export async function listVersions(db: Queryable, campaignId: number): Promise<CampaignVersionRow[]> {
  const [rows] = await db.execute<CampaignVersionRow[]>(
    `SELECT v.id, v.version, v.status, v.config_json, v.starts_at, v.ends_at,
            u.email AS created_by_email, v.created_at, v.published_at
       FROM campaign_versions v
       LEFT JOIN users u ON u.id = v.created_by
      WHERE v.campaign_id = ?
      ORDER BY v.version DESC`,
    [campaignId],
  );
  return rows;
}

/**
 * The campaign the storefront should show at `now`.
 *
 * Rules:
 *   1. only live (not soft-deleted) campaigns
 *   2. for each campaign, only its LATEST published version counts: older
 *      published versions never come back, even if the latest is out of its window
 *   3. that version must be inside its schedule window at `now`
 *      (NULL starts_at / ends_at = no limit; ends_at is exclusive)
 *   4. if several campaigns qualify, the most recently published wins
 *
 * `now` is a parameter (not UTC_TIMESTAMP()) so tests can ask "what would be
 * live on 1 March?" and so one request uses one consistent time.
 *
 * Index: idx_cv_status_published (status, published_at) lets MySQL walk the
 * published versions newest-first and stop at the first one that qualifies.
 */
export async function findActiveCampaign(db: Queryable, now: Date): Promise<ActiveCampaignRow | undefined> {
  const [rows] = await db.execute<ActiveCampaignRow[]>(
    `SELECT c.public_id, c.name, v.version, v.config_json, v.published_at
       FROM campaign_versions v
       JOIN campaigns c ON c.id = v.campaign_id AND c.deleted_at IS NULL
      WHERE v.status = 'published'
        AND v.version = (SELECT MAX(p.version) FROM campaign_versions p
                          WHERE p.campaign_id = v.campaign_id AND p.status = 'published')
        AND (v.starts_at IS NULL OR v.starts_at <= ?)
        AND (v.ends_at   IS NULL OR v.ends_at   >  ?)
      ORDER BY v.published_at DESC, v.id DESC
      LIMIT 1`,
    [now, now],
  );
  return rows[0];
}
