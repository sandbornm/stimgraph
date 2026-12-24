import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Miniflare, Log, LogLevel } from 'miniflare';
import { builtWorkerOptions } from './worker-options.mjs';

const options = builtWorkerOptions(process.cwd());
const entry = resolve(options.modulesRoot, 'index.js');
assert.ok(existsSync(entry), 'built Worker entry is missing: ' + entry);
assert.ok(options.modules.length > 1, 'built Worker route chunks were not found under ' + options.modulesRoot);
for (const workerModule of options.modules) {
  assert.ok(existsSync(workerModule.path), 'built Worker module is missing: ' + workerModule.path);
}
assert.ok(statSync(options.assets.directory).isDirectory(), 'built assets directory is missing: ' + options.assets.directory);

const mf = new Miniflare({
  host: '127.0.0.1',
  port: 0,
  log: new Log(LogLevel.ERROR),
  workers: [{
    name: 'stimgraph',
    ...options,
    bindings: { STIMGRAPH_DEMO_ONLY: 'true', NEXT_PUBLIC_SITE_URL: 'https://stimgraph.momnt.dev' },
  }],
});
try {
  await mf.ready;
  const response = await mf.dispatchFetch('https://stimgraph.momnt.dev/');
  assert.equal(response.status, 200, 'built Worker should serve the demo page');
  const html = await response.text();
  assert.match(html, /<title>Stimgraph/, 'built Worker demo page should have the Stimgraph title');
  const guarded = await mf.dispatchFetch('https://stimgraph.momnt.dev/api/data');
  assert.equal(guarded.status, 403, 'demo Worker should block /api/data through the worker.ts demo guard');
  assert.match(await guarded.text(), /Demo-only showcase/, 'blocked demo API response should come from the worker.ts demo guard');
  const referenced = [...new Set([...html.matchAll(/(?:src|href)="([^"]*_next\/static\/[^"?]+\.(?:js|css)(?:\?[^"]*)?)"/g)].map((match) => match[1]))];
  assert.ok(referenced.length > 0, 'demo page should reference built client assets');
  for (const asset of referenced) {
    const url = new URL(asset, 'https://stimgraph.momnt.dev/');
    assert.ok(url.pathname.startsWith('/_next/static/'), 'client asset URL is outside /_next/static/: ' + asset);
    const file = join(options.assets.directory, url.pathname.slice(1));
    assert.ok(existsSync(file), 'client asset referenced by the demo page is missing: ' + url.pathname);
  }
  assert.equal(options.assets.routerConfig?.invoke_user_worker_ahead_of_assets, true, 'smoke test should use Worker-first asset routing like wrangler.demo.json');
  for (const asset of referenced) {
    const url = new URL(asset, 'https://stimgraph.momnt.dev/');
    const assetResponse = await mf.dispatchFetch(url.href);
    assert.equal(assetResponse.status, 200, 'client asset should be served with Worker-first routing: ' + asset);
    const type = assetResponse.headers.get('content-type') ?? '';
    const expected = url.pathname.endsWith('.css') ? /^text\/css\b/ : /^(?:text|application)\/javascript\b/;
    assert.match(type, expected, 'client asset has unexpected content type ' + type + ': ' + asset);
  }
  for (const asset of referenced) {
    const assetResponse = await mf.dispatchFetch(new URL(asset, 'https://stimgraph.momnt.dev/').href);
    assert.equal(assetResponse.headers.get('x-content-type-options'), 'nosniff', 'demo asset response should carry the demo security headers: ' + asset);
    assert.equal(assetResponse.headers.get('x-frame-options'), 'DENY', 'demo asset response should carry the demo security headers: ' + asset);
  }
  const tailnetServer = new Miniflare({
    host: '127.0.0.1',
    port: 0,
    log: new Log(LogLevel.ERROR),
    workers: [{
      name: 'stimgraph',
      ...options,
      bindings: {
        STIMGRAPH_TAILNET: 'true',
        STIMGRAPH_PUBLIC_ORIGIN: 'https://stimgraph.example.ts.net',
        STIMGRAPH_TAILNET_LOGIN: 'owner@example.invalid',
      },
    }],
  });
  try {
    const tailnetAsset = new URL(referenced[0], 'https://stimgraph.example.ts.net/').href;
    const authorized = await tailnetServer.dispatchFetch(tailnetAsset, { headers: { 'Tailscale-User-Login': 'owner@example.invalid' } });
    assert.equal(authorized.status, 200, 'authorized tailnet asset request should be served');
    assert.equal(authorized.headers.get('cache-control'), 'private, no-store', 'tailnet asset response should be private, no-store');
    const anonymous = await tailnetServer.dispatchFetch(tailnetAsset);
    assert.equal(anonymous.status, 403, 'tailnet asset request without the owner login should be forbidden');
  } finally {
    await tailnetServer.dispose();
  }
  const missing = await mf.dispatchFetch('https://stimgraph.momnt.dev/_next/static/chunks/stimgraph-missing-asset.js');
  assert.equal(missing.status, 404, 'a missing client asset should still return 404');
  console.log('built Worker output check passed: demo page served, demo API guard active, and all ' + referenced.length + ' referenced client assets served with Worker-first routing');
} finally {
  await mf.dispose();
}
