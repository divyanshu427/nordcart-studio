import { pool } from './db.js';

export async function migrate() {
  await pool.execute(`
    CREATE TABLE IF NOT EXISTS campaign_versions (
      id            BIGINT AUTO_INCREMENT PRIMARY KEY,
      campaign_id   VARCHAR(64) NOT NULL,
      name          VARCHAR(255) NOT NULL DEFAULT 'Untitled Campaign',
      version       INT NOT NULL,
      status        ENUM('draft','published') NOT NULL DEFAULT 'draft',
      starts_at     DATETIME NULL,
      ends_at       DATETIME NULL,
      config_json   JSON NOT NULL,
      created_by    VARCHAR(64) NULL,
      created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

      INDEX idx_campaign_version (campaign_id, version),
      INDEX idx_status_created (status, created_at)
    )
  `);

  console.log('[migrate] campaign_versions table ready');
}
