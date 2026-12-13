import { Router } from 'express';
import { v4 as uuid } from 'uuid';
import { pool } from '../db.js';
import { campaignConfigSchema } from '@nordcart/shared';
import type { RowDataPacket, ResultSetHeader } from 'mysql2';

export const adminRouter = Router();

// List campaigns with latest version info
adminRouter.get('/campaigns', async (_req, res) => {
  try {
    const [rows] = await pool.execute<RowDataPacket[]>(`
      SELECT
        cv.campaign_id,
        cv.name,
        cv.version,
        cv.status,
        cv.created_at,
        cv.starts_at,
        cv.ends_at
      FROM campaign_versions cv
      INNER JOIN (
        SELECT campaign_id, MAX(version) AS max_version
        FROM campaign_versions
        GROUP BY campaign_id
      ) latest ON cv.campaign_id = latest.campaign_id AND cv.version = latest.max_version
      ORDER BY cv.created_at DESC
    `);

    const campaigns = rows.map((r) => ({
      campaignId: r.campaign_id,
      name: r.name,
      latestVersion: r.version,
      latestStatus: r.status,
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      createdAt: r.created_at,
    }));

    res.json(campaigns);
  } catch (err) {
    console.error('[GET /admin/campaigns]', err);
    res.status(500).json({ error: 'Failed to list campaigns' });
  }
});

// Get all versions for a campaign
adminRouter.get('/campaigns/:campaignId/versions', async (req, res) => {
  try {
    const [rows] = await pool.execute<RowDataPacket[]>(
      `SELECT id, campaign_id, name, version, status, starts_at, ends_at, config_json, created_by, created_at
       FROM campaign_versions
       WHERE campaign_id = ?
       ORDER BY version DESC`,
      [req.params.campaignId],
    );

    const versions = rows.map((r) => ({
      id: r.id,
      campaignId: r.campaign_id,
      name: r.name,
      version: r.version,
      status: r.status,
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      configJson: r.config_json,
      createdBy: r.created_by,
      createdAt: r.created_at,
    }));

    res.json(versions);
  } catch (err) {
    console.error('[GET /admin/campaigns/:id/versions]', err);
    res.status(500).json({ error: 'Failed to list versions' });
  }
});

// Upsert draft — creates campaign or updates latest draft
adminRouter.post('/campaigns/:campaignId/draft', async (req, res) => {
  const { campaignId } = req.params;
  const { name, configJson } = req.body;

  const parsed = campaignConfigSchema.safeParse(configJson);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid config', details: parsed.error.issues });
  }

  try {
    // Check for existing draft
    const [existing] = await pool.execute<RowDataPacket[]>(
      `SELECT id, version FROM campaign_versions
       WHERE campaign_id = ? AND status = 'draft'
       ORDER BY version DESC LIMIT 1`,
      [campaignId],
    );

    if (existing.length > 0) {
      // Update existing draft
      await pool.execute(
        `UPDATE campaign_versions SET config_json = ?, name = COALESCE(?, name), created_at = NOW()
         WHERE id = ?`,
        [JSON.stringify(parsed.data), name ?? null, existing[0].id],
      );

      return res.json({
        campaignId,
        version: existing[0].version,
        status: 'draft',
        message: 'Draft updated',
      });
    }

    // Find latest version number
    const [versionRows] = await pool.execute<RowDataPacket[]>(
      'SELECT MAX(version) as maxVer FROM campaign_versions WHERE campaign_id = ?',
      [campaignId],
    );
    const nextVersion = (versionRows[0]?.maxVer ?? 0) + 1;

    await pool.execute<ResultSetHeader>(
      `INSERT INTO campaign_versions (campaign_id, name, version, status, config_json)
       VALUES (?, ?, ?, 'draft', ?)`,
      [campaignId, name ?? 'Untitled Campaign', nextVersion, JSON.stringify(parsed.data)],
    );

    res.status(201).json({
      campaignId,
      version: nextVersion,
      status: 'draft',
      message: 'Draft created',
    });
  } catch (err) {
    console.error('[POST /admin/campaigns/:id/draft]', err);
    res.status(500).json({ error: 'Failed to save draft' });
  }
});

// Publish — create immutable published version from latest draft
adminRouter.post('/campaigns/:campaignId/publish', async (req, res) => {
  const { campaignId } = req.params;

  try {
    // Get latest draft
    const [drafts] = await pool.execute<RowDataPacket[]>(
      `SELECT id, name, config_json FROM campaign_versions
       WHERE campaign_id = ? AND status = 'draft'
       ORDER BY version DESC LIMIT 1`,
      [campaignId],
    );

    if (drafts.length === 0) {
      return res.status(404).json({ error: 'No draft found to publish' });
    }

    const draft = drafts[0];

    // Validate config before publishing
    const parsed = campaignConfigSchema.safeParse(draft.config_json);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Draft config is invalid', details: parsed.error.issues });
    }

    // Get next version number
    const [versionRows] = await pool.execute<RowDataPacket[]>(
      'SELECT MAX(version) as maxVer FROM campaign_versions WHERE campaign_id = ?',
      [campaignId],
    );
    const nextVersion = (versionRows[0]?.maxVer ?? 0) + 1;

    // Insert published version (immutable snapshot)
    await pool.execute<ResultSetHeader>(
      `INSERT INTO campaign_versions (campaign_id, name, version, status, config_json)
       VALUES (?, ?, ?, 'published', ?)`,
      [campaignId, draft.name, nextVersion, JSON.stringify(parsed.data)],
    );

    // Remove the draft (it's been promoted)
    await pool.execute('DELETE FROM campaign_versions WHERE id = ?', [draft.id]);

    res.json({
      campaignId,
      version: nextVersion,
      status: 'published',
      message: 'Campaign published',
    });
  } catch (err) {
    console.error('[POST /admin/campaigns/:id/publish]', err);
    res.status(500).json({ error: 'Failed to publish' });
  }
});

// Create new campaign
adminRouter.post('/campaigns', async (req, res) => {
  const { name } = req.body;
  const campaignId = uuid();
  const configJson = { blocks: [] };

  try {
    await pool.execute<ResultSetHeader>(
      `INSERT INTO campaign_versions (campaign_id, name, version, status, config_json)
       VALUES (?, ?, 1, 'draft', ?)`,
      [campaignId, name ?? 'Untitled Campaign', JSON.stringify(configJson)],
    );

    res.status(201).json({
      campaignId,
      name: name ?? 'Untitled Campaign',
      version: 1,
      status: 'draft',
    });
  } catch (err) {
    console.error('[POST /admin/campaigns]', err);
    res.status(500).json({ error: 'Failed to create campaign' });
  }
});

// Delete campaign (all versions)
adminRouter.delete('/campaigns/:campaignId', async (req, res) => {
  try {
    await pool.execute('DELETE FROM campaign_versions WHERE campaign_id = ?', [
      req.params.campaignId,
    ]);
    res.json({ message: 'Campaign deleted' });
  } catch (err) {
    console.error('[DELETE /admin/campaigns/:id]', err);
    res.status(500).json({ error: 'Failed to delete campaign' });
  }
});
