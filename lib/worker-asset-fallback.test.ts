import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'vite';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

test('the built Worker serves ASSETS hits and falls back to Vinext when ASSETS.fetch returns 404', async () => {
  const work = mkdtempSync(join(tmpdir(), 'stimgraph-worker-assets-'));
  let mf: Miniflare | undefined;
  try {
    const stubs = join(work, 'stubs');
    mkdirSync(stubs);
    writeFileSync(join(stubs, 'vinext.js'),
      'export default { async fetch() { return new Response("vinext-fallback-body", { status: 200, headers: { "content-type": "text/css" } }); } };\n');
    writeFileSync(join(stubs, 'background.js'), 'export async function pollConnectedAccounts() {}\n');
    const outDir = join(work, 'bundle');
    await build({
      configFile: false,
      root,
      logLevel: 'silent',
      publicDir: false,
      resolve: {
        alias: [
          { find: 'vinext/server/app-router-entry', replacement: join(stubs, 'vinext.js') },
          { find: './lib/background-sync', replacement: join(stubs, 'background.js') },
          { find: '@/', replacement: root + '/' },
        ],
      },
      build: {
        ssr: join(root, 'worker.ts'),
        outDir,
        emptyOutDir: true,
        minify: false,
        rollupOptions: { external: ['cloudflare:workers'], output: { entryFileNames: 'worker.mjs' } },
      },
    });

    const assets = join(work, 'assets', '_next', 'static');
    mkdirSync(assets, { recursive: true });
    writeFileSync(join(assets, 'binding.css'), 'binding-body');

    mf = new Miniflare(convertV4MiniflareOptions({
      host: '127.0.0.1',
      port: 0,
      workers: [{
        name: 'stimgraph-asset-routing',
        modules: [{ type: 'ESModule', path: join(outDir, 'worker.mjs') }],
        modulesRoot: outDir,
        compatibilityDate: '2026-05-15',
        compatibilityFlags: ['nodejs_compat'],
        assets: {
          directory: join(work, 'assets'),
          binding: 'ASSETS',
          routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
        },
      }],
    }));

    const hit = await mf.dispatchFetch('http://127.0.0.1/_next/static/binding.css');
    assert.equal(hit.status, 200, 'an asset present in the ASSETS directory should be served');
    assert.equal(await hit.text(), 'binding-body', 'the ASSETS binding should serve its own copy');

    for (const method of ['GET', 'HEAD']) {
      const miss = await mf.dispatchFetch('http://127.0.0.1/_next/static/vinext-only.css', { method });
      assert.equal(miss.status, 200, method + ' should fall back to Vinext when ASSETS.fetch returns 404');
      if (method === 'GET') {
        assert.equal(await miss.text(), 'vinext-fallback-body', 'the fallback response should come from Vinext');
      }
    }
  } finally {
    await mf?.dispose();
    rmSync(work, { recursive: true, force: true });
  }
});
