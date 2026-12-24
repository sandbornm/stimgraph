import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const base = (process.argv[2] ?? 'http://127.0.0.1:3001').replace(/\/$/, '');
const requireFrom = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
const { chromium } = requireFrom('playwright');

const page = await fetch(base + '/');
assert.equal(page.status, 200, 'demo page should return 200');
const html = await page.text();
assert.match(html, /<title>Stimgraph/, 'demo page should have the Stimgraph title');
assert.match(html, /Personal Research Atlas/, 'demo page should show the Research Atlas branding');

const status = await fetch(base + '/api/auth/x/status');
assert.equal(status.status, 200, 'X status endpoint should return 200');
const statusBody = await status.json();
assert.equal(statusBody.configured, false, 'quick start should run without X credentials');

const bookmark = 'A field guide to agent handoffs';
const browser = await chromium.launch();
try {
  const tab = await browser.newPage();
  const errors = [];
  tab.on('pageerror', (error) => errors.push(String(error)));
  await tab.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());
  await tab.goto(base + '/', { waitUntil: 'domcontentloaded' });
  const search = tab.getByRole('button', { name: 'Search topics, people, and posts' });
  await search.waitFor({ timeout: 30000 });
  const dialog = tab.getByRole('dialog', { name: 'Search topics, people, and posts' });
  await assert.doesNotReject(async () => {
    for (let attempt = 0; attempt < 30; attempt++) {
      await search.click();
      try {
        await dialog.waitFor({ timeout: 1000 });
        return;
      } catch {}
    }
    throw new Error('search dialog did not open after hydration');
  });
  await dialog.locator('input').fill(bookmark);
  const row = dialog.locator('.palette-row', { hasText: bookmark }).first();
  await row.waitFor({ timeout: 15000 });
  await row.click();
  const reader = tab.locator('aside.inspector.reader-panel');
  await reader.getByRole('heading', { name: bookmark }).waitFor({ timeout: 15000 });
  await reader.getByText('Demo data').first().waitFor({ state: 'visible', timeout: 15000 });
  assert.match(await reader.innerText(), /Demo data/, 'opened bookmark should come from the demo collection');
  assert.deepEqual(errors, [], 'demo page should not throw client-side errors');
} finally {
  await browser.close();
}
console.log('self-host smoke test passed: demo page served, X not configured, seeded demo bookmark opened in the browser');
