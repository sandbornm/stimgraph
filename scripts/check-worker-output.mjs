import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { builtWorkerOptions } from './worker-options.mjs';

const options = builtWorkerOptions(process.cwd());
const entry = resolve(options.modulesRoot, 'index.js');
assert.ok(existsSync(entry), 'built Worker entry is missing: ' + entry);
assert.ok(options.modules.length > 1, 'built Worker route chunks were not found under ' + options.modulesRoot);
for (const workerModule of options.modules) {
  assert.ok(existsSync(workerModule.path), 'built Worker module is missing: ' + workerModule.path);
}
assert.ok(statSync(options.assets.directory).isDirectory(), 'built assets directory is missing: ' + options.assets.directory);
console.log('built Worker output check passed: entry, route chunks, and assets found');
