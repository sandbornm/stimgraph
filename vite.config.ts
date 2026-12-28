import { sites } from '@openai/sites-vite-plugin';
import tailwindcss from '@tailwindcss/postcss';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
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

const appEnvName = /^(?:STIMGRAPH_.*|X_CLIENT_ID|X_CLIENT_SECRET|X_REDIRECT_URI|XAI_API_KEY|TYPESAFE_API_KEY|NEXT_PUBLIC_SITE_URL)$/;

export default defineConfig(async ({ command, mode, isPreview }) => {
  process.env.WRANGLER_WRITE_LOGS ??= 'false';
  process.env.WRANGLER_LOG_PATH ??= '.wrangler/logs';
  process.env.MINIFLARE_REGISTRY_PATH ??= '.wrangler/registry';
  process.env.CLOUDFLARE_DEV_REGISTRY_PATH ??= '.wrangler/registry';

  const { cloudflare } = await import('@cloudflare/vite-plugin');
  const localVars: NodeJS.Dict<string> = {};
  if (command === 'serve' && !isPreview) {
    const cloudflareEnv = process.env.CLOUDFLARE_ENV;
    const devVarsFile = [...(cloudflareEnv ? [`.dev.vars.${cloudflareEnv}`] : []), '.dev.vars'].find((file) => existsSync(file));
    const fileVars: NodeJS.Dict<string> = {};
    if (devVarsFile) {
      Object.assign(fileVars, parseEnv(readFileSync(devVarsFile, 'utf8')));
    } else if (process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV?.toLowerCase() !== 'false') {
      const envFiles = cloudflareEnv
        ? ['.env', '.env.local', `.env.${cloudflareEnv}`, `.env.${cloudflareEnv}.local`]
        : ['.env', '.env.local', `.env.${mode}`, `.env.${mode}.local`];
      for (const file of envFiles) {
        if (existsSync(file)) Object.assign(fileVars, parseEnv(readFileSync(file, 'utf8')));
      }
    }
    for (const [name, value] of Object.entries(fileVars)) {
      if (appEnvName.test(name)) localVars[name] = value;
    }
    let shellEnv: NodeJS.ProcessEnv = process.env;
    if (devVarsFile || cloudflareEnv || process.env.CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV?.toLowerCase() === 'false') {
      const { unloadDotenv, loadDotenv } = await import('vinext/internal/config/dotenv');
      unloadDotenv();
      shellEnv = { ...process.env };
      loadDotenv({ root: process.cwd(), mode });
    }
    for (const [name, value] of Object.entries(shellEnv)) {
      if (appEnvName.test(name)) localVars[name] = value;
    }
  }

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
              ...Object.fromEntries(Object.entries(localVars).flatMap(([name, value]) => {
                const binding = loadedConfig.worker.env?.[name];
                if (value === undefined || name === 'DB' || name === 'R2' || name === 'ASSETS') return [];
                if (binding && binding.type !== 'text') return [];
                return [[name, { type: 'text' as const, value }]];
              })),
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
