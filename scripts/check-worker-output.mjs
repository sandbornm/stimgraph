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
  const referenced = [...new Set(html.match(/\/?_next\/static\/[^"'\s]+\.(?:js|css)/g) ?? [])];
  assert.ok(referenced.length > 0, 'demo page should reference built client assets');
  for (const asset of referenced) {
    const file = join(options.assets.directory, asset.startsWith('/') ? asset.slice(1) : asset);
    assert.ok(existsSync(file), 'client asset referenced by the demo page is missing: ' + asset);
  }
  console.log('built Worker output check passed: Worker served the demo page and all ' + referenced.length + ' referenced client assets exist');
} finally {
  await mf.dispose();
}
