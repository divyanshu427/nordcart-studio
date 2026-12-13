-- 002: campaigns
-- One row per campaign. Data that belongs to the campaign as a whole (its name)
-- lives here, not repeated on every version row (normalization).
--
-- RULE: never edit this file after it has been applied anywhere.

CREATE TABLE campaigns (
  -- Internal id: small and fast for joins and foreign keys. Never exposed by the API.
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  -- Public id: the `campaignId` the API returns. A random UUID can't be guessed or counted.
  public_id   CHAR(36)        NOT NULL,
  name        VARCHAR(255)    NOT NULL,
  created_by  BIGINT UNSIGNED NULL,
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  -- Soft delete: NULL = live. Deleting sets a time instead of removing the row (keeps history).
  deleted_at  DATETIME(3)     NULL,

  PRIMARY KEY (id),
  UNIQUE KEY uq_campaigns_public_id (public_id),
  -- Serves the admin list: "WHERE deleted_at IS NULL ORDER BY created_at DESC".
  KEY idx_campaigns_deleted_created (deleted_at, created_at),

  -- If the user who created it is deleted, keep the campaign and just forget the creator.
  CONSTRAINT fk_campaigns_created_by FOREIGN KEY (created_by)
    REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
