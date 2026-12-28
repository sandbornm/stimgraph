import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function pick(base) {
  for (const candidate of [base, base + '.ts', base + '.tsx', base + '.js', join(base, 'index.ts')]) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return pathToFileURL(candidate).href;
    } catch {}
  }
  return null;
}

export async function resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: 'stimgraph-stub:cloudflare', shortCircuit: true };
  if (specifier === 'vinext/server/app-router-entry') return { url: 'stimgraph-stub:vinext', shortCircuit: true };
  if (specifier === './lib/background-sync') return { url: 'stimgraph-stub:background', shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const url = pick(join(root, specifier.slice(2)));
    if (url) return { url, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:') && !/\.[a-z]+$/i.test(specifier)) {
    const url = pick(fileURLToPath(new URL(specifier, context.parentURL)));
    if (url) return { url, shortCircuit: true };
  }
  return next(specifier, context);
}

export async function load(url, context, next) {
  if (url === 'stimgraph-stub:cloudflare') {
    return { format: 'module', source: 'export const env = {};', shortCircuit: true };
  }
  if (url === 'stimgraph-stub:background') {
    return { format: 'module', source: 'export async function pollConnectedAccounts() {}', shortCircuit: true };
  }
  if (url === 'stimgraph-stub:vinext') {
    return {
      format: 'module',
      source: 'export default { async fetch() { globalThis.__stimgraphVinextCalls = (globalThis.__stimgraphVinextCalls ?? 0) + 1; return new Response("vinext-fallback-body", { status: 200, headers: { "content-type": "text/css" } }); } };',
      shortCircuit: true,
    };
  }
  return next(url, context);
}
