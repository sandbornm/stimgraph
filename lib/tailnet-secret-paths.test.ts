import assert from 'node:assert/strict';
import test from 'node:test';
import { isSecretEnvPath } from '../scripts/tailnet-secret-paths.mjs';

test('tailnet copies skip secret env files and keep the example template', () => {
  assert.equal(isSecretEnvPath('.env'), true);
  assert.equal(isSecretEnvPath('.env.local'), true);
  assert.equal(isSecretEnvPath('config/.env.production'), true);
  assert.equal(isSecretEnvPath('.env.example'), false);
  assert.equal(isSecretEnvPath('lib/request-origin.ts'), false);
});

test('tailnet copies skip Wrangler .dev.vars files and keep the example template', () => {
  assert.equal(isSecretEnvPath('.dev.vars'), true);
  assert.equal(isSecretEnvPath('.dev.vars.staging'), true);
  assert.equal(isSecretEnvPath('config/.dev.vars.production'), true);
  assert.equal(isSecretEnvPath('.dev.vars.example'), false);
  assert.equal(isSecretEnvPath('lib/dev.vars.ts'), false);
});
