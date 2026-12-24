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
assert.match(html, />DEMO</, 'demo page should show the DEMO label');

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
  await tab.goto(base + '/', { waitUntil: 'networkidle' });
  await tab.keyboard.press('/');
  const dialog = tab.getByRole('dialog', { name: 'Search topics, people, and posts' });
  await dialog.waitFor({ timeout: 15000 });
  await dialog.locator('input').fill(bookmark);
  const row = dialog.locator('.palette-row', { hasText: bookmark }).first();
  await row.waitFor({ timeout: 15000 });
  await row.click();
  const reader = tab.locator('aside.inspector.reader-panel');
  await reader.getByRole('heading', { name: bookmark }).waitFor({ timeout: 15000 });
  assert.match(await reader.innerText(), /Demo data/, 'opened bookmark should come from the demo collection');
  assert.deepEqual(errors, [], 'demo page should not throw client-side errors');
} finally {
  await browser.close();
}
console.log('self-host smoke test passed: demo page served, X not configured, seeded demo bookmark opened in the browser');
