/**
 * Usage: npm run seed
 *
 * Inserts demo data into the dev database:
 *   - "Winter Sale 2026":  v1 published (shown on the storefront) + v2 draft in progress
 *   - "Spring Preview":    v1 draft only (not on the storefront)
 *
 * Idempotent: campaigns use fixed public ids, and any that already exist are
 * skipped, so running it twice is safe. Every config is validated against the
 * same Zod schema the API and admin use, so seed data can never be invalid.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { campaignConfigSchema, type CampaignConfig } from '@nordcart/shared';
import { env } from '../src/config/env.js';
import { openConnection } from '../src/db/connection.js';

interface SeedVersion {
  status: 'draft' | 'published';
  config: CampaignConfig;
}

interface SeedCampaign {
  publicId: string;
  name: string;
  versions: SeedVersion[]; // version numbers are 1, 2, 3 ... in this order
}

const img = (size: string, text: string) =>
  `https://placehold.co/${size}/1e293b/white?text=${encodeURIComponent(text)}`;

const winterSaleV1: CampaignConfig = {
  blocks: [
    {
      id: '5eed0b10-0000-4000-8000-000000000001',
      type: 'hero',
      data: {
        title: 'Winter Sale: up to 50% off',
        subtitle: 'Warm layers, cool prices. Ends Sunday.',
        imageUrl: img('1200x400', 'Winter Sale'),
        ctaText: 'Shop now',
        ctaLink: 'https://example.com/winter-sale',
      },
    },
    {
      id: '5eed0b10-0000-4000-8000-000000000002',
      type: 'coupon',
      data: {
        code: 'WINTER25',
        headline: 'Extra 25% off outerwear',
        subtext: 'Applied at checkout',
        terms: 'One use per customer. Not valid on gift cards.',
        expiresAt: '2027-01-31T23:59',
        ctaLabel: 'Copy code',
      },
    },
    {
      id: '5eed0b10-0000-4000-8000-000000000003',
      type: 'productGrid',
      data: {
        title: 'Bestsellers',
        layout: 3,
        maxItems: 6,
        products: [
          { id: 'jacket-01', name: 'Down Jacket', price: 149.99, imageUrl: img('300x300', 'Jacket'), badge: '-40%' },
          { id: 'scarf-01', name: 'Wool Scarf', price: 24.99, imageUrl: img('300x300', 'Scarf'), badge: '' },
          { id: 'boots-01', name: 'Snow Boots', price: 89.0, imageUrl: img('300x300', 'Boots'), badge: 'New' },
        ],
      },
    },
  ],
};

// v2 = the same page with an edited headline: what an editor is working on now.
const winterSaleV2: CampaignConfig = {
  blocks: winterSaleV1.blocks.map((block) =>
    block.type === 'hero'
      ? { ...block, data: { ...block.data, title: 'Final days: Winter Sale up to 60% off' } }
      : block,
  ),
};

const springPreviewV1: CampaignConfig = {
  blocks: [
    {
      id: '5eed0b10-0000-4000-8000-000000000011',
      type: 'hero',
      data: {
        title: 'Spring collection: coming soon',
        subtitle: '',
        imageUrl: img('1200x400', 'Spring'),
        ctaText: '',
        ctaLink: '',
      },
    },
  ],
};

const SEED_CAMPAIGNS: SeedCampaign[] = [
  {
    publicId: '5eed0000-0000-4000-8000-000000000001',
    name: 'Winter Sale 2026',
    versions: [
      { status: 'published', config: winterSaleV1 },
      { status: 'draft', config: winterSaleV2 },
    ],
  },
  {
    publicId: '5eed0000-0000-4000-8000-000000000002',
    name: 'Spring Preview',
    versions: [{ status: 'draft', config: springPreviewV1 }],
  },
];

async function seed(): Promise<void> {
  if (env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed demo data into production.');
  }

  // Validate everything BEFORE touching the database.
  for (const campaign of SEED_CAMPAIGNS) {
    campaign.versions.forEach((version, index) => {
      const result = campaignConfigSchema.safeParse(version.config);
      if (!result.success) {
        throw new Error(
          `Seed config for "${campaign.name}" v${index + 1} is invalid: ` +
            JSON.stringify(result.error.issues),
        );
      }
    });
  }

  const connection = await openConnection({ user: env.DB_USER, password: env.DB_PASSWORD });
  try {
    for (const campaign of SEED_CAMPAIGNS) {
      // One transaction per campaign: either the campaign AND all its versions
      // are inserted, or nothing is.
      await connection.beginTransaction();
      try {
        const [existing] = await connection.execute<RowDataPacket[]>(
          'SELECT id FROM campaigns WHERE public_id = ?',
          [campaign.publicId],
        );
        if (existing.length > 0) {
          await connection.rollback();
          console.log(`[seed] skip     "${campaign.name}" (already exists)`);
          continue;
        }

        const [inserted] = await connection.execute<ResultSetHeader>(
          'INSERT INTO campaigns (public_id, name) VALUES (?, ?)',
          [campaign.publicId, campaign.name],
        );
        const campaignId = inserted.insertId;

        for (const [index, version] of campaign.versions.entries()) {
          await connection.execute(
            `INSERT INTO campaign_versions (campaign_id, version, status, config_json, published_at)
             VALUES (?, ?, ?, ?, IF(? = 'published', UTC_TIMESTAMP(3), NULL))`,
            [campaignId, index + 1, version.status, JSON.stringify(version.config), version.status],
          );
        }

        await connection.commit();
        const summary = campaign.versions.map((v, i) => `v${i + 1} ${v.status}`).join(', ');
        console.log(`[seed] inserted "${campaign.name}" (${summary})`);
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    }
  } finally {
    await connection.end();
  }
}

try {
  await seed();
  console.log(`[seed] done (database ${env.DB_NAME})`);
} catch (error) {
  console.error(`[seed] FAILED: ${(error as Error).message}`);
  process.exitCode = 1;
}
