import { Router } from 'express';
import { pool } from '../db.js';
import type { RowDataPacket } from 'mysql2';

export const storefrontRouter = Router();

// Return the latest published campaign version
storefrontRouter.get('/campaigns/active', async (_req, res) => {
  try {
    const [rows] = await pool.execute<RowDataPacket[]>(`
      SELECT campaign_id, name, version, config_json, created_at
      FROM campaign_versions
      WHERE status = 'published'
      ORDER BY created_at DESC
      LIMIT 1
    `);

    if (rows.length === 0) {
      return res.status(404).json({ error: 'No active campaign' });
    }

    const row = rows[0];
    res.json({
      campaignId: row.campaign_id,
      name: row.name,
      version: row.version,
      configJson: row.config_json,
      publishedAt: row.created_at,
    });
  } catch (err) {
    console.error('[GET /storefront/campaigns/active]', err);
    res.status(500).json({ error: 'Failed to fetch active campaign' });
  }
});
