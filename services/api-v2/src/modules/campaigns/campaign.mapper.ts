/**
 * Database rows (snake_case, internal ids, Date objects) → API objects
 * (camelCase, public ids, ISO date strings).
 *
 * This is the ONLY file that knows both shapes. If a column is renamed, only
 * the repository and this mapper change; the API contract stays the same.
 *
 * Internal BIGINT ids (campaigns.id) never appear in API output: only the
 * campaign's public UUID does.
 */
import type { CampaignConfig, CampaignStatus, CampaignSummary, CampaignVersion } from '@nordcart/shared';
import type { RowDataPacket } from 'mysql2/promise';

// ---- Row shapes returned by campaign.repository.ts ----

export interface CampaignRow extends RowDataPacket {
  id: number; // internal
  public_id: string;
  name: string;
  created_at: Date;
  updated_at: Date;
}

export interface CampaignSummaryRow extends RowDataPacket {
  public_id: string;
  name: string;
  latest_version: number;
  latest_status: CampaignStatus;
  created_at: Date;
  updated_at: Date; // the later of the campaign's and its latest version's updated_at
}

export interface CampaignVersionRow extends RowDataPacket {
  id: number;
  version: number;
  status: CampaignStatus;
  config_json: CampaignConfig; // mysql2 parses JSON columns into objects
  starts_at: Date | null;
  ends_at: Date | null;
  created_by_email: string | null;
  created_at: Date;
  published_at: Date | null;
}

/** A campaign's draft, as the write operations need it. */
export interface DraftRow extends RowDataPacket {
  id: number;
  version: number;
  config_json: unknown; // unknown on purpose: it is re-validated before publishing
  starts_at: Date | null;
  ends_at: Date | null;
}

export interface ActiveCampaignRow extends RowDataPacket {
  public_id: string;
  name: string;
  version: number;
  config_json: CampaignConfig;
  published_at: Date;
}

// ---- API shapes ----

/** The version object the admin app receives. It also carries the campaign name (the editor reads it). */
export type CampaignVersionResponse = CampaignVersion & { name: string; publishedAt: string | null };

export interface ActiveCampaignResponse {
  campaignId: string;
  name: string;
  version: number;
  configJson: CampaignConfig;
  publishedAt: string;
}

// ---- Write responses (shapes from the API contract in BACKEND_PLAN.md) ----

/** 201 from POST /admin/campaigns. The admin navigates to the editor with campaignId. */
export interface CreatedCampaignResponse {
  campaignId: string;
  name: string;
  version: number;
  status: 'draft';
}

/** From POST .../draft. The editor reads `version`. */
export interface SavedDraftResponse {
  campaignId: string;
  version: number;
  status: 'draft';
  message: 'Draft updated' | 'Draft created';
}

/** From POST .../publish. The editor reads `version`. */
export interface PublishedResponse {
  campaignId: string;
  version: number;
  status: 'published';
  message: 'Campaign published';
}

const iso = (date: Date): string => date.toISOString();
const isoOrNull = (date: Date | null): string | null => (date ? date.toISOString() : null);

export function toCampaignSummary(row: CampaignSummaryRow): CampaignSummary {
  return {
    campaignId: row.public_id,
    name: row.name,
    latestVersion: row.latest_version,
    latestStatus: row.latest_status,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export function toCampaignVersion(campaign: CampaignRow, row: CampaignVersionRow): CampaignVersionResponse {
  return {
    id: row.id,
    campaignId: campaign.public_id,
    name: campaign.name,
    version: row.version,
    status: row.status,
    startsAt: isoOrNull(row.starts_at),
    endsAt: isoOrNull(row.ends_at),
    configJson: row.config_json,
    createdBy: row.created_by_email,
    createdAt: iso(row.created_at),
    publishedAt: isoOrNull(row.published_at),
  };
}

export function toActiveCampaign(row: ActiveCampaignRow): ActiveCampaignResponse {
  return {
    campaignId: row.public_id,
    name: row.name,
    version: row.version,
    configJson: row.config_json,
    publishedAt: iso(row.published_at),
  };
}
