-- 003: campaign_versions
-- Every saved version of a campaign. A campaign has:
--   * any number of PUBLISHED versions (immutable snapshots, never updated), and
--   * at most ONE DRAFT (the version currently being edited).
--
-- RULE: never edit this file after it has been applied anywhere.

CREATE TABLE campaign_versions (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  campaign_id  BIGINT UNSIGNED NOT NULL,                 -- → campaigns.id (internal id)
  version      INT UNSIGNED    NOT NULL,                 -- 1, 2, 3 ... per campaign
  status       ENUM('draft', 'published') NOT NULL DEFAULT 'draft',
  config_json  JSON            NOT NULL,                 -- the blocks; validated by campaignConfigSchema
  starts_at    DATETIME(3)     NULL,                     -- schedule window (UTC), NULL = no limit
  ends_at      DATETIME(3)     NULL,
  created_by   BIGINT UNSIGNED NULL,
  created_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  published_at DATETIME(3)     NULL,                     -- set exactly when status = 'published'

  -- "One draft per campaign", enforced by the database itself.
  -- MySQL has no partial unique index ("unique WHERE status = 'draft'"), so instead:
  -- this computed column equals campaign_id for drafts and NULL for published rows.
  -- A UNIQUE index allows any number of NULLs, so only drafts compete for uniqueness.
  draft_guard  BIGINT UNSIGNED AS (IF(status = 'draft', campaign_id, NULL)) VIRTUAL,

  PRIMARY KEY (id),
  -- No two rows of the same campaign can share a version number.
  -- campaign_id comes first, so this index also serves "all versions of campaign X"
  -- and the foreign key below (leftmost-prefix rule): no separate index needed.
  UNIQUE KEY uq_cv_campaign_version (campaign_id, version),
  UNIQUE KEY uq_cv_one_draft_per_campaign (draft_guard),
  -- Serves the storefront: "published versions, newest first".
  KEY idx_cv_status_published (status, published_at),

  -- RESTRICT: a campaign that still has versions can't be hard-deleted by accident.
  -- We soft-delete campaigns instead, so published history is never lost.
  CONSTRAINT fk_cv_campaign   FOREIGN KEY (campaign_id) REFERENCES campaigns (id) ON DELETE RESTRICT,
  CONSTRAINT fk_cv_created_by FOREIGN KEY (created_by)  REFERENCES users (id)     ON DELETE SET NULL,

  CONSTRAINT chk_cv_schedule  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at),
  -- published_at is filled in if and only if the row is published.
  CONSTRAINT chk_cv_published CHECK ((status = 'published') = (published_at IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
