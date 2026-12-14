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
import type { CampaignConfig } from '@nordcart/shared';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import type { Queryable } from '../../db/transaction.js';
import type {
  ActiveCampaignRow,
  CampaignRow,
  CampaignSummaryRow,
  CampaignVersionRow,
  DraftRow,
} from './campaign.mapper.js';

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
/** Where a page starts: the sort key of the last row of the previous page. */
export interface ListPosition {
  createdAt: Date;
  id: number;
}

/**
 * The sort key of ANY campaign, deleted ones included: if the last campaign on
 * a page is deleted before "Load more" is clicked, its position is still valid.
 */
export async function findListPosition(db: Queryable, publicId: string): Promise<ListPosition | undefined> {
  const [rows] = await db.execute<RowDataPacket[]>(
    'SELECT created_at, id FROM campaigns WHERE public_id = ?',
    [publicId],
  );
  const row = rows[0];
  return row ? { createdAt: row.created_at as Date, id: row.id as number } : undefined;
}

/**
 * One page of live campaigns, newest first: KEYSET pagination.
 *
 * Instead of OFFSET 5000 (read and throw away 5,000 rows, and rows shift when
 * someone inserts), "continue after this sort key": the index jumps straight
 * there, so page 100 costs the same as page 1, and no row is skipped or shown
 * twice when campaigns are created while you scroll.
 *
 * The sort key must be UNIQUE, so `id` breaks ties between equal created_at.
 * The (a < x OR (a = x AND b < y)) form is what the optimizer turns into a
 * range scan on idx_campaigns_deleted_created (deleted_at, created_at, +id).
 */
export async function listCampaigns(
  db: Queryable,
  options: { limit: number; after?: ListPosition },
): Promise<CampaignSummaryRow[]> {
  const { limit, after } = options;
  const afterClause = after ? 'AND (c.created_at < ? OR (c.created_at = ? AND c.id < ?))' : '';
  const params = after ? [after.createdAt, after.createdAt, after.id, limit] : [limit];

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
        ${afterClause}
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT ?`,
    params,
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

// ======================================================================
// Writes (Phase 6). Call these INSIDE withTransaction(), passing the
// transaction's connection, and lock the campaign first (lockCampaign).
// ======================================================================

/**
 * Locks a live campaign's row until the transaction ends (commit/rollback).
 *
 * `FOR UPDATE` = "I'm about to change this; everyone else who wants to lock it
 * must WAIT." Every write on an existing campaign starts with this, so writes
 * to the SAME campaign run one after another. Writes to OTHER campaigns lock
 * other rows and aren't slowed down at all.
 *
 * It's also a LOCKING read: it always sees the latest COMMITTED data, never an
 * old snapshot. Plain SELECTs after it in the same transaction see the same
 * up-to-date data, because InnoDB takes the transaction's snapshot at the
 * first PLAIN read, which happens after we got the lock. So: lock FIRST, then read.
 */
export async function lockCampaign(db: Queryable, publicId: string): Promise<CampaignRow | undefined> {
  const [rows] = await db.execute<CampaignRow[]>(
    `SELECT id, public_id, name, created_at, updated_at
       FROM campaigns
      WHERE public_id = ? AND deleted_at IS NULL
        FOR UPDATE`,
    [publicId],
  );
  return rows[0];
}

/** Inserts a campaign; returns its internal id. */
export async function insertCampaign(
  db: Queryable,
  campaign: { publicId: string; name: string; createdBy: number },
): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    'INSERT INTO campaigns (public_id, name, created_by) VALUES (?, ?, ?)',
    [campaign.publicId, campaign.name, campaign.createdBy],
  );
  return result.insertId;
}

export async function renameCampaign(db: Queryable, campaignId: number, name: string): Promise<void> {
  await db.execute('UPDATE campaigns SET name = ? WHERE id = ?', [name, campaignId]);
}

/** The campaign's draft, if it has one (the database guarantees at most one). */
export async function findDraft(db: Queryable, campaignId: number): Promise<DraftRow | undefined> {
  const [rows] = await db.execute<DraftRow[]>(
    `SELECT id, version, config_json, starts_at, ends_at
       FROM campaign_versions
      WHERE campaign_id = ? AND status = 'draft'`,
    [campaignId],
  );
  return rows[0];
}

/**
 * The number the next version gets: highest so far + 1 (1 for none).
 * Only safe while holding the campaign lock: otherwise two requests could both
 * read 3 and both try to insert 4 (uq_cv_campaign_version would reject one).
 */
export async function nextVersionNumber(db: Queryable, campaignId: number): Promise<number> {
  const [rows] = await db.execute<({ next_version: number } & RowDataPacket)[]>(
    'SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM campaign_versions WHERE campaign_id = ?',
    [campaignId],
  );
  return Number(rows[0]?.next_version ?? 1);
}

export interface DraftContent {
  config: CampaignConfig;
  startsAt: Date | null;
  endsAt: Date | null;
}

/** Inserts a new DRAFT version; returns its id. `createdBy` = the logged-in user who started it. */
export async function insertDraft(
  db: Queryable,
  campaignId: number,
  version: number,
  content: DraftContent,
  createdBy: number,
): Promise<number> {
  const [result] = await db.execute<ResultSetHeader>(
    `INSERT INTO campaign_versions (campaign_id, version, status, config_json, starts_at, ends_at, created_by)
     VALUES (?, ?, 'draft', ?, ?, ?, ?)`,
    [campaignId, version, JSON.stringify(content.config), content.startsAt, content.endsAt, createdBy],
  );
  return result.insertId;
}

/**
 * Overwrites a draft's content.
 *
 * `AND status = 'draft'` is the immutability rule in SQL: this statement can't
 * change a published row even if it's given a published row's id by mistake.
 * (A trigger would enforce it inside MySQL itself, but creating triggers needs
 * SUPER when binary logging is on. See the Phase 6 notes.)
 */
export async function updateDraft(db: Queryable, draftId: number, content: DraftContent): Promise<void> {
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE campaign_versions
        SET config_json = ?, starts_at = ?, ends_at = ?
      WHERE id = ? AND status = 'draft'`,
    [JSON.stringify(content.config), content.startsAt, content.endsAt, draftId],
  );
  assertOneRow(result, 'updateDraft');
}

/**
 * Promotes the draft IN PLACE: same row, same version number, now published.
 * From this moment the row is immutable: no statement in this file can change
 * a published row (every UPDATE here has `AND status = 'draft'`).
 *
 * published_at comes from the DATABASE clock: one clock for every API instance,
 * so "most recently published" is consistent even if servers' clocks drift.
 */
export async function publishDraft(db: Queryable, draftId: number): Promise<void> {
  const [result] = await db.execute<ResultSetHeader>(
    `UPDATE campaign_versions
        SET status = 'published', published_at = UTC_TIMESTAMP(3)
      WHERE id = ? AND status = 'draft'`,
    [draftId],
  );
  assertOneRow(result, 'publishDraft');
}

/**
 * Soft delete: the row stays (history, audits) but becomes invisible everywhere.
 * One statement is atomic on its own, so no explicit transaction is needed: if
 * a publish holds this campaign's lock, this UPDATE simply waits for it.
 * Returns false if there was no live campaign with that id.
 */
export async function softDeleteCampaign(db: Queryable, publicId: string): Promise<boolean> {
  const [result] = await db.execute<ResultSetHeader>(
    'UPDATE campaigns SET deleted_at = UTC_TIMESTAMP(3) WHERE public_id = ? AND deleted_at IS NULL',
    [publicId],
  );
  return result.affectedRows === 1;
}

/**
 * We always know exactly which row we're changing (we just read it under a
 * lock), so "0 rows changed" means a bug, e.g. someone removed the lock. Fail
 * loudly (500, rolled back) instead of silently reporting success.
 *
 * mysql2 connects with the FOUND_ROWS flag, so affectedRows counts MATCHED rows:
 * saving identical content still reports 1.
 */
function assertOneRow(result: ResultSetHeader, operation: string): void {
  if (result.affectedRows !== 1) {
    throw new Error(`${operation}: expected to change 1 row, changed ${result.affectedRows}`);
  }
}
