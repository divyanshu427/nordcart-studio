/**
 * Smoke test: replays what a person does in the admin app, using the SAME
 * requests the React code sends, in the same order, against a RUNNING stack.
 *
 *   npm run dev      (in another terminal)
 *   npm run smoke
 *
 * Admin requests go through the admin's Vite proxy (5173 → API), so the proxy
 * is tested too. The storefront request is sent with the storefront's Origin,
 * so CORS is tested too. It creates one campaign and deletes it at the end.
 *
 * "Smoke test" = a quick check that nothing is on fire, not a full test suite.
 *
 * Logs in as SMOKE_EMAIL / SMOKE_PASSWORD (an ADMIN: the flow ends with a
 * delete). Locally these live in services/api-v2/.env.
 *
 * Override the URLs with ADMIN_URL, API_URL, STOREFRONT_ORIGIN.
 */
import {
  BLOCK_DEFAULTS,
  BLOCK_TYPES,
  campaignConfigSchema,
  type CampaignConfig,
  type CampaignSummary,
  type CampaignVersion,
} from '@nordcart/shared';
import { randomUUID } from 'node:crypto';

const ADMIN_APP = process.env.ADMIN_URL ?? 'http://localhost:5173';
const ADMIN = `${ADMIN_APP}/admin`;
const API = process.env.API_URL ?? 'http://localhost:4001';
const STOREFRONT_ORIGIN = process.env.STOREFRONT_ORIGIN ?? 'http://localhost:5174';

let step = 0;
function check(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(`FAILED: ${what}`);
}
function pass(what: string) {
  console.log(`  ✓ ${String(++step).padStart(2)}. ${what}`);
}

/** The session cookie, like a browser keeps it after login. */
let cookie = '';

/** Same as apps/admin/src/api/client.ts: JSON in, JSON out, error → body.error. */
async function admin<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(`${ADMIN}${path}`, {
    ...init,
    // Origin: what a browser on the admin app sends (checked by the API's CSRF defence).
    headers: { 'Content-Type': 'application/json', Origin: ADMIN_APP, Cookie: cookie },
  });
  const body = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, body };
}

let campaignId: string | undefined;

try {
  console.log(`Smoke test: admin via ${ADMIN}, storefront API ${API}\n`);

  // Not logged in yet: the admin API must refuse.
  const anonymous = await admin('/campaigns');
  check(anonymous.status === 401, `/admin without a login is refused (got ${anonymous.status})`);
  pass('/admin without a login → 401');

  // Log in through the proxy, exactly like the login page.
  const { SMOKE_EMAIL: email, SMOKE_PASSWORD: password } = process.env;
  check(email && password, 'SMOKE_EMAIL and SMOKE_PASSWORD are set (services/api-v2/.env)');
  const loginRes = await fetch(`${ADMIN_APP}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ADMIN_APP },
    body: JSON.stringify({ email, password }),
  });
  const me = (await loginRes.json()) as { role?: string; error?: string };
  check(loginRes.status === 200, `login (${loginRes.status} ${me.error ?? ''})`);
  check(me.role === 'admin', 'the smoke user is an admin (the flow ends with a delete)');
  cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  pass(`log in as ${email} (${me.role})`);

  // Campaign list page
  const list = await admin<CampaignSummary[]>('/campaigns');
  check(list.status === 200 && Array.isArray(list.body), 'list campaigns');
  pass(`list page loads (${list.body.length} campaigns)`);

  // "New campaign" → navigate(`/campaigns/${result.campaignId}/edit`)
  const name = `Smoke test ${new Date().toISOString()}`;
  const created = await admin<{ campaignId: string; version: number }>('/campaigns', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  check(created.status === 201 && created.body.campaignId, 'create campaign');
  campaignId = created.body.campaignId;
  pass(`create campaign → 201, v${created.body.version}`);

  // Editor loads: versions.find(draft) ?? versions[0], reads .name
  let versions = await admin<CampaignVersion[]>(`/campaigns/${campaignId}/versions`);
  const loaded = versions.body.find((v) => v.status === 'draft') ?? versions.body[0];
  check(loaded?.name === name && loaded.version === 1, 'editor loads the draft with its name');
  pass('editor loads draft v1 with the campaign name');

  // Add one block of EVERY type, exactly like the editor's ADD_BLOCK
  const config: CampaignConfig = {
    blocks: BLOCK_TYPES.map((type) => ({
      id: randomUUID(),
      type,
      data: structuredClone(BLOCK_DEFAULTS[type]),
    })) as CampaignConfig['blocks'],
  };
  check(campaignConfigSchema.safeParse(config).success, 'block defaults pass the shared schema');
  const saved = await admin<{ version: number }>(`/campaigns/${campaignId}/draft`, {
    method: 'POST',
    body: JSON.stringify({ name, configJson: config }),
  });
  check(saved.status === 200 && saved.body.version === 1, 'save draft');
  pass(`save draft with ${BLOCK_TYPES.join(' + ')} → 200, v${saved.body.version}`);

  // "Publish" button: saves the draft first, then publishes (TopBar.tsx)
  await admin(`/campaigns/${campaignId}/draft`, { method: 'POST', body: JSON.stringify({ name, configJson: config }) });
  const published = await admin<{ version: number; status: string }>(`/campaigns/${campaignId}/publish`, {
    method: 'POST',
  });
  check(published.status === 200 && published.body.status === 'published', 'publish');
  pass(`publish → 200, v${published.body.version} published`);

  // Storefront, as the browser on 5174 calls it
  const storefront = await fetch(`${API}/storefront/campaigns/active`, { headers: { Origin: STOREFRONT_ORIGIN } });
  const active = (await storefront.json()) as { campaignId: string; configJson: CampaignConfig };
  check(storefront.status === 200, 'storefront responds 200');
  check(storefront.headers.get('access-control-allow-origin') === STOREFRONT_ORIGIN, 'CORS allows the storefront');
  check(active.campaignId === campaignId, 'storefront shows the campaign just published');
  check(active.configJson.blocks.length === BLOCK_TYPES.length, 'all blocks arrive');
  pass('storefront shows it, with every block, CORS OK');

  // Edit again → a new draft v2; the versions page shows both
  const edited = await admin<{ version: number }>(`/campaigns/${campaignId}/draft`, {
    method: 'POST',
    body: JSON.stringify({ name, configJson: { blocks: config.blocks.slice(0, 1) } }),
  });
  check(edited.status === 201 && edited.body.version === 2, 'edit after publish creates v2');
  versions = await admin<CampaignVersion[]>(`/campaigns/${campaignId}/versions`);
  check(versions.body.map((v) => `${v.version}:${v.status}`).join() === '2:draft,1:published', 'versions page');
  pass('edit after publish → v2 draft; versions page lists v2 draft, v1 published');

  // Delete from the list page
  const deleted = await admin<{ message: string }>(`/campaigns/${campaignId}`, { method: 'DELETE' });
  check(deleted.status === 200, 'delete');
  const after = await admin<CampaignSummary[]>('/campaigns');
  check(!after.body.some((c) => c.campaignId === campaignId), 'deleted campaign gone from the list');
  campaignId = undefined;
  pass('delete → 200, gone from the list');

  // Log out: the same cookie must stop working at once.
  await fetch(`${ADMIN_APP}/auth/logout`, { method: 'POST', headers: { Origin: ADMIN_APP, Cookie: cookie } });
  check((await admin('/campaigns')).status === 401, 'the old cookie is dead after logout');
  pass('log out → the old cookie gets 401');

  console.log('\nAll good.');
} catch (error) {
  console.error(`\n✗ ${(error as Error).message}`);
  if ((error as { cause?: { code?: string } }).cause?.code === 'ECONNREFUSED') {
    console.error('  Is the stack running? Start it with `npm run dev`.');
  }
  process.exitCode = 1;
} finally {
  // Don't leave a half-finished smoke campaign behind (it would show on the storefront).
  if (campaignId) {
    await fetch(`${ADMIN}/campaigns/${campaignId}`, {
      method: 'DELETE',
      headers: { Origin: ADMIN_APP, Cookie: cookie },
    }).catch(() => {});
  }
}
