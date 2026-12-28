import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('./worker-asset-test-loader.mjs', import.meta.url);

type WorkerModule = {
  default: {
    fetch(request: Request, env: unknown, ctx: unknown): Promise<Response>;
  };
};

const worker = ((await import('../worker.ts')) as WorkerModule).default;
const ctx = { waitUntil() {}, passThroughOnException() {} };
const assetPath = '/_next/static/chunks/routing-check.css';

function assetsBinding(status: number, body: string | null) {
  const calls: string[] = [];
  return {
    calls,
    binding: {
      async fetch(request: Request) {
        calls.push(new URL(request.url).pathname);
        return new Response(body, { status, headers: { 'content-type': 'text/css' } });
      },
    },
  };
}

async function requestAsset(env: unknown, method = 'GET', path = assetPath) {
  (globalThis as { __stimgraphVinextCalls?: number }).__stimgraphVinextCalls = 0;
  const response = await worker.fetch(new Request('http://127.0.0.1:3001' + path, { method }), env, ctx);
  const vinextCalls = (globalThis as { __stimgraphVinextCalls?: number }).__stimgraphVinextCalls ?? 0;
  return { response, vinextCalls };
}

test('the Worker serves a /_next/static asset from the ASSETS binding when the binding has it', async () => {
  const assets = assetsBinding(200, 'binding-body');
  const { response, vinextCalls } = await requestAsset({ ASSETS: assets.binding });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'binding-body');
  assert.deepEqual(assets.calls, [assetPath]);
  assert.equal(vinextCalls, 0);
});

test('the Worker falls back to Vinext when ASSETS.fetch returns 404 for a /_next/static asset', async () => {
  for (const method of ['GET', 'HEAD']) {
    const assets = assetsBinding(404, method === 'HEAD' ? null : 'asset not found');
    const { response, vinextCalls } = await requestAsset({ ASSETS: assets.binding }, method);
    assert.deepEqual(assets.calls, [assetPath], method + ' should ask the ASSETS binding first');
    assert.equal(vinextCalls, 1, method + ' should fall through to Vinext after the binding 404');
    assert.equal(response.status, 200, method + ' should return the Vinext response, not the binding 404');
    if (method === 'GET') assert.equal(await response.text(), 'vinext-fallback-body');
  }
});

test('a string-valued ASSETS binding falls through to Vinext without throwing', async () => {
  for (const method of ['GET', 'HEAD']) {
    const { response, vinextCalls } = await requestAsset({ ASSETS: 'local' }, method);
    assert.equal(vinextCalls, 1);
    assert.equal(response.status, 200);
    if (method === 'GET') assert.equal(await response.text(), 'vinext-fallback-body');
  }
});

test('requests outside /_next/static go straight to Vinext', async () => {
  const assets = assetsBinding(200, 'binding-body');
  const { response, vinextCalls } = await requestAsset({ ASSETS: assets.binding }, 'GET', '/');
  assert.deepEqual(assets.calls, []);
  assert.equal(vinextCalls, 1);
  assert.equal(await response.text(), 'vinext-fallback-body');
});
