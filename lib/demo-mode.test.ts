import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { isDemoOnlyDeployment } from './demo-mode.ts';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

test('demo-only mode is enabled only when explicitly opted in and tailnet mode is off', () => {
  const from = (values: Record<string, string | undefined>) => (name: string) => values[name];
  assert.equal(isDemoOnlyDeployment(from({})), false);
  assert.equal(isDemoOnlyDeployment(from({ STIMGRAPH_DEMO_ONLY: 'false' })), false);
  assert.equal(isDemoOnlyDeployment(from({ STIMGRAPH_DEMO_ONLY: 'true' })), true);
  assert.equal(isDemoOnlyDeployment(from({ STIMGRAPH_DEMO_ONLY: 'true', STIMGRAPH_TAILNET: 'false' })), true);
  assert.equal(isDemoOnlyDeployment(from({ STIMGRAPH_DEMO_ONLY: 'true', STIMGRAPH_TAILNET: 'true' })), false);
});

test('wrangler.demo.json stays strictly demo-only with no private bindings or credentials', () => {
  const config = JSON.parse(readFileSync(join(root, 'wrangler.demo.json'), 'utf8')) as {
    vars?: Record<string, string>;
    d1_databases?: unknown[];
    routes?: Array<{ pattern?: string; custom_domain?: boolean }>;
  };
  assert.equal(config.vars?.STIMGRAPH_DEMO_ONLY, 'true');
  assert.equal(config.vars?.STIMGRAPH_TAILNET, 'false');
  assert.equal(config.vars?.STIMGRAPH_BACKGROUND_POLL, 'false');
  assert.equal(config.vars?.STIMGRAPH_AGENT_API, 'off');
  assert.equal(config.vars?.NEXT_PUBLIC_SITE_URL, 'https://stimgraph.momnt.dev');
  assert.equal(config.d1_databases, undefined);
  assert.deepEqual(config.routes, [{ pattern: 'stimgraph.momnt.dev', custom_domain: true }]);
  for (const forbidden of ['X_CLIENT_ID', 'X_CLIENT_SECRET', 'STIMGRAPH_TOKEN_KEY', 'XAI_API_KEY', 'TYPESAFE_API_KEY']) {
    assert.equal(config.vars?.[forbidden], undefined);
  }
});
