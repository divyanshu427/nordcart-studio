// Phase 0 placeholder: proves TypeScript, tsx and the @nordcart/shared workspace link work.
// Replaced by the real Express server in Phase 3.
import { campaignConfigSchema } from '@nordcart/shared';

const result = campaignConfigSchema.safeParse({ blocks: [] });

console.log(
  `[api-v2] scaffold OK: node ${process.version}, shared schema valid=${result.success}`,
);
