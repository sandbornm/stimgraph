import { sites } from '@openai/sites-vite-plugin';
import tailwindcss from '@tailwindcss/postcss';
import { existsSync } from 'node:fs';
import vinext from 'vinext';
import { defineConfig, type CSSOptions } from 'vite';

type VitePostcssPlugin = Extract<
  NonNullable<CSSOptions['postcss']>,
  { plugins?: unknown }
>['plugins'] extends (infer P)[] | undefined
  ? P
  : never;

const hasHostingConfig = existsSync('./.openai/hosting.json');

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  '00000000-0000-4000-8000-000000000000';

const d1: string | null = 'DB';
const r2: string | null = null;

export const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === 'seatbelt';

export function seatbeltServerWatch() {
  return { watch: { useFsEvents: false, usePolling: true } };
}

const localBindingConfig = {
  main: './worker.ts',
  compatibility_flags: ['nodejs_compat'],
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: 'site-creator-d1',
          database_id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: 'site-creator-r2',
        },
      ]
    : [],
};

export default defineConfig(async () => {
  process.env.WRANGLER_WRITE_LOGS ??= 'false';
  process.env.WRANGLER_LOG_PATH ??= '.wrangler/logs';
  process.env.MINIFLARE_REGISTRY_PATH ??= '.wrangler/registry';
  process.env.CLOUDFLARE_DEV_REGISTRY_PATH ??= '.wrangler/registry';

  const { cloudflare } = await import('@cloudflare/vite-plugin');

  return {
    css: { postcss: { plugins: [tailwindcss() as VitePostcssPlugin] } },
    server: {
      host: '127.0.0.1',
      port: 3001,
      strictPort: true,
      ...(isCodexSeatbeltSandbox ? seatbeltServerWatch() : {}),
    },
    plugins: [
      vinext(),
      ...(hasHostingConfig ? [sites()] : []),
      cloudflare({
        persistState: { path: '.wrangler/state' },
        viteEnvironment: { name: 'rsc', childEnvironments: ['ssr'] },
        config: (loadedConfig) => ({
          ...loadedConfig,
          worker: {
            ...loadedConfig.worker,
            entrypoint: localBindingConfig.main,
            compatibilityFlags: [
              ...new Set([
                ...(loadedConfig.worker.compatibilityFlags ?? []),
                ...localBindingConfig.compatibility_flags,
              ]),
            ],
            env: {
              ...loadedConfig.worker.env,
              ...Object.fromEntries(
                localBindingConfig.d1_databases.map((db) => [
                  db.binding,
                  { type: 'd1' as const, name: db.database_name, id: db.database_id },
                ]),
              ),
              ...Object.fromEntries(
                localBindingConfig.r2_buckets.map((bucket) => [
                  bucket.binding,
                  { type: 'r2' as const, name: bucket.bucket_name },
                ]),
              ),
            },
          },
        }),
      }),
    ],
  };
});
