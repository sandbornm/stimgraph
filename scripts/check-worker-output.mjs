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
  const assetServer = new Miniflare({
    host: '127.0.0.1',
    port: 0,
    log: new Log(LogLevel.ERROR),
    workers: [{
      name: 'stimgraph',
      ...options,
      assets: {
        ...options.assets,
        routerConfig: { ...options.assets.routerConfig, invoke_user_worker_ahead_of_assets: false },
      },
      bindings: { STIMGRAPH_DEMO_ONLY: 'true', NEXT_PUBLIC_SITE_URL: 'https://stimgraph.momnt.dev' },
    }],
  });
  try {
    for (const asset of referenced) {
      const url = new URL(asset, 'https://stimgraph.momnt.dev/');
      const assetResponse = await assetServer.dispatchFetch(url.href);
      assert.equal(assetResponse.status, 200, 'client asset should be served: ' + asset);
      const type = assetResponse.headers.get('content-type') ?? '';
      const expected = url.pathname.endsWith('.css') ? /^text\/css\b/ : /^(?:text|application)\/javascript\b/;
      assert.match(type, expected, 'client asset has unexpected content type ' + type + ': ' + asset);
    }
  } finally {
    await assetServer.dispose();
  }
  console.log('built Worker output check passed: demo page served, demo API guard active, and all ' + referenced.length + ' referenced client assets served');
} finally {
  await mf.dispose();
}
