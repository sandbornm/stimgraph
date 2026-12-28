import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import { Miniflare, Log, LogLevel, convertV4MiniflareOptions } from 'miniflare';
import { builtWorkerOptions } from './worker-options.mjs';

const options = builtWorkerOptions(process.cwd());
const entry = resolve(options.modulesRoot, 'index.js');
assert.ok(existsSync(entry), 'built Worker entry is missing: ' + entry);
assert.ok(options.modules.length > 1, 'built Worker route chunks were not found under ' + options.modulesRoot);
for (const workerModule of options.modules) {
  assert.ok(existsSync(workerModule.path), 'built Worker module is missing: ' + workerModule.path);
}
assert.ok(statSync(options.assets.directory).isDirectory(), 'built assets directory is missing: ' + options.assets.directory);

const mf = new Miniflare(convertV4MiniflareOptions({
  host: '127.0.0.1',
  port: 0,
  log: new Log(LogLevel.ERROR),
  workers: [{
    name: 'stimgraph',
    ...options,
    bindings: { STIMGRAPH_DEMO_ONLY: 'true', NEXT_PUBLIC_SITE_URL: 'https://stimgraph.momnt.dev' },
  }],
}));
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
  const tailnetServer = new Miniflare(convertV4MiniflareOptions({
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
  }));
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

const demoConfig = JSON.parse(readFileSync('wrangler.demo.json', 'utf8'));
assert.equal(demoConfig.assets?.binding, 'ASSETS', 'wrangler.demo.json should bind static assets as ASSETS, which worker.ts reads');
assert.equal(demoConfig.assets?.run_worker_first, true, 'wrangler.demo.json should route requests through the Worker first');

async function freePort() {
  return await new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

const port = await freePort();
const origin = 'http://127.0.0.1:' + port;
const isolatedRoot = mkdtempSync(join(tmpdir(), 'stimgraph-demo-smoke-'));
cpSync('.cloudflare/output', join(isolatedRoot, '.cloudflare/output'), { recursive: true });
cpSync('wrangler.demo.json', join(isolatedRoot, 'wrangler.demo.json'));
symlinkSync(resolve('node_modules'), join(isolatedRoot, 'node_modules'), 'dir');
const wrangler = spawn(resolve('node_modules/.bin/wrangler'), ['dev', '--config', 'wrangler.demo.json', '--ip', '127.0.0.1', '--port', String(port)], {
  cwd: isolatedRoot,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    PATH: process.env.PATH,
    HOME: isolatedRoot,
    TMPDIR: isolatedRoot,
    CI: 'true',
    WRANGLER_SEND_METRICS: 'false',
    WRANGLER_WRITE_LOGS: 'false',
  },
});
let wranglerLog = '';
wrangler.stdout.on('data', (chunk) => { wranglerLog += chunk; });
wrangler.stderr.on('data', (chunk) => { wranglerLog += chunk; });
try {
  let page;
  for (let attempt = 0; attempt < 90; attempt++) {
    if (wrangler.exitCode !== null) break;
    try {
      page = await fetch(origin + '/', { signal: AbortSignal.timeout(5000) });
      if (page.status === 200) break;
    } catch {}
    await new Promise((done) => setTimeout(done, 1000));
  }
  assert.ok(page && page.status === 200, 'wrangler dev with wrangler.demo.json should serve the demo page\n' + wranglerLog);
  const html = await page.text();
  assert.match(html, /<title>Stimgraph/, 'deployed demo page should have the Stimgraph title');
  const guarded = await fetch(origin + '/api/data');
  assert.equal(guarded.status, 403, 'deployed demo Worker should block /api/data');
  const referenced = [...new Set([...html.matchAll(/(?:src|href)="([^"]*_next\/static\/[^"?]+\.(?:js|css)(?:\?[^"]*)?)"/g)].map((match) => match[1]))];
  assert.ok(referenced.length > 0, 'deployed demo page should reference built client assets');
  for (const asset of referenced) {
    const url = new URL(asset, origin + '/');
    assert.ok(url.pathname.startsWith('/_next/static/'), 'client asset URL is outside /_next/static/: ' + asset);
    assert.equal(url.origin, origin, 'client asset should be served from the local Wrangler origin: ' + asset);
    const assetResponse = await fetch(url.href, { redirect: 'manual' });
    assert.ok(assetResponse.status < 300 || assetResponse.status >= 400, 'client asset should not redirect: ' + asset + ' -> ' + assetResponse.status);
    assert.equal(assetResponse.status, 200, 'client asset should be served by the deployed demo config with Worker-first routing: ' + asset);
    const type = assetResponse.headers.get('content-type') ?? '';
    const expected = url.pathname.endsWith('.css') ? /^text\/css\b/ : /^(?:text|application)\/javascript\b/;
    assert.match(type, expected, 'client asset has unexpected content type ' + type + ': ' + asset);
    assert.equal(assetResponse.headers.get('x-content-type-options'), 'nosniff', 'demo asset response should carry the demo security headers: ' + asset);
  }
  const emitted = readdirSync(join(options.assets.directory, '_next/static'), { recursive: true })
    .map((name) => String(name).split('\\').join('/'))
    .filter((name) => /\.(?:js|css)$/.test(name))
    .map((name) => '/_next/static/' + name);
  assert.ok(emitted.some((path) => path.endsWith('.css')), 'built client output should include CSS');
  assert.ok(emitted.some((path) => path.includes('/chunks/') && path.endsWith('.js')), 'built client output should include JS chunks');
  for (const path of emitted) {
    const assetResponse = await fetch(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
    assert.equal(assetResponse.status, 200, 'emitted client asset should be served by the deployed demo config with Worker-first routing: ' + path);
    const type = assetResponse.headers.get('content-type') ?? '';
    const expected = path.endsWith('.css') ? /^text\/css\b/ : /^(?:text|application)\/javascript\b/;
    assert.match(type, expected, 'emitted client asset has unexpected content type ' + type + ': ' + path);
    assert.equal(assetResponse.headers.get('x-content-type-options'), 'nosniff', 'demo asset response should carry the demo security headers: ' + path);
  }
  const headPath = emitted.find((path) => path.endsWith('.css')) ?? emitted[0];
  const headResponse = await fetch(origin + headPath, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(10000) });
  assert.equal(headResponse.status, 200, 'HEAD for a client asset should be served with Worker-first routing: ' + headPath);
  const headType = headResponse.headers.get('content-type') ?? '';
  assert.match(headType, headPath.endsWith('.css') ? /^text\/css\b/ : /^(?:text|application)\/javascript\b/, 'HEAD for a client asset has unexpected content type ' + headType + ': ' + headPath);
  assert.equal(headResponse.headers.get('x-content-type-options'), 'nosniff', 'HEAD for a demo asset should carry the demo security headers: ' + headPath);
  assert.equal(headResponse.headers.get('x-frame-options'), 'DENY', 'HEAD for a demo asset should carry the demo security headers: ' + headPath);
  assert.equal((await headResponse.arrayBuffer()).byteLength, 0, 'HEAD for a client asset should have an empty body: ' + headPath);
  const missing = await fetch(origin + '/_next/static/chunks/stimgraph-missing-asset.js');
  assert.equal(missing.status, 404, 'a missing client asset should still return 404');
  const og = await fetch(origin + '/og.jpg', { redirect: 'manual', signal: AbortSignal.timeout(10000) });
  assert.equal(og.status, 200, 'the demo social image /og.jpg should be served by the deployed demo config');
  assert.match(og.headers.get('content-type') ?? '', /^image\/jpeg\b/, 'the demo social image /og.jpg should be served as image/jpeg');
  assert.ok((await og.arrayBuffer()).byteLength > 0, 'the demo social image /og.jpg should have a body');
  const requireFrom = createRequire(process.env.PLAYWRIGHT_FROM ?? import.meta.url);
  const { chromium } = requireFrom('playwright');
  const browser = await chromium.launch();
  try {
    const tab = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const failures = [];
    const loadedChunks = [];
    tab.on('pageerror', (error) => failures.push(String(error)));
    tab.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (path.startsWith('/_next/static/') && response.status() >= 400) failures.push(response.status() + ' ' + path);
      if (path.startsWith('/_next/static/chunks/') && response.status() === 200) loadedChunks.push(path);
    });
    await tab.route(/https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());
    await tab.goto(origin + '/', { waitUntil: 'domcontentloaded' });
    const topics = tab.getByRole('navigation').getByRole('button', { name: 'Topics', exact: true });
    await topics.waitFor({ timeout: 30000 });
    await tab.waitForLoadState('networkidle').catch(() => {});
    const atlas = tab.getByRole('region', { name: 'Topic Atlas' });
    for (let attempt = 0; attempt < 30 && !(await atlas.isVisible().catch(() => false)); attempt++) {
      await topics.click();
      await atlas.waitFor({ timeout: 1000 }).catch(() => {});
    }
    await atlas.waitFor({ timeout: 15000 });
    await atlas.getByRole('list', { name: 'Topics' }).waitFor({ timeout: 15000 });
    const manifest = JSON.parse(readFileSync(join(options.assets.directory, '.vite/manifest.json'), 'utf8'));
    const atlasChunk = '/' + manifest['app/topic-atlas.tsx'].file;
    assert.ok(loadedChunks.includes(atlasChunk), 'Topic Atlas should load its own chunk successfully: ' + atlasChunk);
    assert.deepEqual(failures, [], 'built demo should not fail to load scripts, styles, or lazy chunks');
    console.log('lazy view check passed: Topic Atlas opened and loaded ' + atlasChunk + ' from the deployed demo config');
  } finally {
    await browser.close();
  }
  console.log('deployed demo config check passed: ' + referenced.length + ' referenced and ' + emitted.length + ' emitted client assets served through wrangler.demo.json with Worker-first routing');
} finally {
  wrangler.kill('SIGTERM');
  rmSync(isolatedRoot, { recursive: true, force: true });
}
