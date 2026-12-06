# Stimgraph

**STIM = Stuff That Interests Me.** A personal research atlas that turns saved posts into explorable topics, similar creator clusters, concept maps, and a read-only feed for AI agents.

> **Status: active development.** Schemas, routes, and UI surfaces evolve quickly—pin a commit if you depend on a specific layout.

![Stimgraph demo: bookmark explorer, topic graph, and inspector](docs/screenshots/demo.gif)

- **Public Demo:** [`https://stimgraph.momnt.dev`](https://stimgraph.momnt.dev) *(stateless demo-only showcase on Cloudflare Workers—no account, no API keys, no private data)*
- **Silent Walkthrough:** [public/demo/stimgraph-silent.mp4](public/demo/stimgraph-silent.mp4)
- **Docs:** [Design System](docs/DESIGN_SYSTEM.md) · [Features](docs/FEATURES.md) · [Private Mac Deployment](docs/DEPLOYMENT.md) · [Product Direction](docs/PRODUCT.md) · [Launch Plan](docs/LAUNCH.md) · [Agent Rules](AGENTS.md)

> **Disclaimer.** Not affiliated with, endorsed by, or sponsored by X Corp. X is a trademark of X Corp. Users supply their own X API credentials and must comply with the [X Developer Agreement and Policy](https://developer.x.com/en/developer-terms/agreement-and-policy).

---

## Architecture: Public Demo vs. Private Archive

Stimgraph intentionally separates its **public web presence** from **private bookmark data**:

| Surface | Host / Runtime | Data & Auth | Purpose |
| --- | --- | --- | --- |
| **Public Showcase** | `stimgraph.momnt.dev` (Cloudflare Workers via Vinext + `wrangler.demo.json`) | Stateless `STIMGRAPH_DEMO_ONLY=true`; zero credentials, zero D1, `/api/agent/*` disabled | Interactive demo of the UI, built-in DEMO collection, and `.stimgraph` capsule exploration |
| **Local Self-Host** | `http://127.0.0.1:3001` (`npm run self-host`, Miniflare/D1 under `.wrangler/`) | Optional `.env.local` for your own X/xAI/TypeSafe keys | Fast local exploration and development on macOS, Linux, or WSL |
| **Private Always-On** | `https://<host>.<tailnet>.ts.net` (Next.js on `127.0.0.1:3001` + Tailscale Serve + SQLite) | macOS Keychain + Tailscale identity headers; read-only `/api/agent/*` | Personal persistent archive with 6-hour background sync and tailnet agent access |

---

## Quick Start (Self-Host Locally)

Requires Git and Node.js 22.13+ (Node 24 LTS recommended for always-on SQLite mode) with Corepack:

```sh
git clone https://github.com/sandbornm/stimgraph.git
cd stimgraph
npm run self-host
```

Open **http://127.0.0.1:3001**. You can explore the built-in DEMO collection immediately with no account, API key, or cloud bill. Dependencies install with `--ignore-scripts`.

- Press **Ctrl+C** to stop. Local dev storage lives under `.wrangler/`.
- To import your own X bookmarks, follow [Connecting X](#connecting-x), copy `.env.example` to `.env.local`, configure your credentials, and restart.
- To run privately 24/7 on a Mac over Tailscale, follow [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## Connecting X (Optional)

1. Create a confidential **Web App, Automated App or Bot** in the [X Developer Console](https://console.x.com/) with **Read** permissions only.
   - OAuth 2.0 scopes requested (exact): `tweet.read users.read bookmark.read offline.access`.
   - Callback URL (must match `X_REDIRECT_URI` character for character):
     - Development: `http://127.0.0.1:3001/api/auth/x/callback`
     - Always-on Tailscale: `https://<host>.<tailnet>.ts.net/api/auth/x/callback`
2. Optional providers (never triggered by ordinary browsing):
   - **xAI (`XAI_API_KEY`)** for explicit Grok topic enrichment, scouting, bridge explanations, and research card drafting.
   - **TypeSafe AI (`TYPESAFE_API_KEY`)** for Jev per-post topic labeling (cached once per post/topic-list hash).

> **X API limits:** X returns only your newest ~800 bookmarks, post creation time is not bookmark time, and polling cannot detect un-bookmarking. Every sync consumes X reads billed to your app.

---

## Environment Variables

Copy `.env.example` to `.env.local` (`pnpm run setup`) for local development. Never commit or paste secret files.

| Variable | Scope | Default | Purpose |
| --- | --- | --- | --- |
| `X_CLIENT_ID` | Live X sync | — | X OAuth 2.0 client ID |
| `X_CLIENT_SECRET` | Live X sync | — | X OAuth 2.0 client secret |
| `X_REDIRECT_URI` | Live X sync | — | Exact OAuth callback URL registered in X |
| `STIMGRAPH_TOKEN_KEY` | Live X sync | — | 32 random bytes (`openssl rand -base64 32`) encrypting stored X tokens |
| `XAI_API_KEY` | Optional AI | empty | xAI key for explicit Grok actions |
| `TYPESAFE_API_KEY` | Optional AI | empty | TypeSafe AI key for Jev topic labeling (`◆` chips) |
| `NEXT_PUBLIC_SITE_URL` | Optional | `http://127.0.0.1:3001` | Public origin for metadata links |
| `STIMGRAPH_DEMO_ONLY` | Public demo | `false` | `true` forces stateless demo mode (refused if `STIMGRAPH_TAILNET=true`) |
| `STIMGRAPH_TAILNET` | Always-on | `false` | Enables Tailscale identity enforcement and HTTPS `__Host-` cookies |
| `STIMGRAPH_TAILNET_LOGIN` | Always-on | — | Single allowed Tailscale login for remote access |
| `STIMGRAPH_PUBLIC_ORIGIN` | Always-on | — | `https://<host>.<tailnet>.ts.net` |
| `STIMGRAPH_DATABASE` | Always-on | — | Absolute path to local SQLite database |
| `STIMGRAPH_BACKGROUND_POLL` | Always-on | `false` | `true` polls connected accounts every 6 hours |
| `STIMGRAPH_CREDENTIAL_SOURCE` | Always-on | `none` | `keychain` loads secrets from macOS Keychain at startup |
| `STIMGRAPH_AGENT_API` | Optional | on | `off` disables cookie-less tailnet `/api/agent/*` endpoints |
| `STIMGRAPH_AGENT_LOGINS` | Optional | empty | Optional Tailscale login allowlist for `/api/agent/*` |

---

## Agent Access (Read-Only)

In always-on Tailscale mode, point any assistant on your tailnet at `https://<host>.<tailnet>.ts.net/agents` (or `/llms.txt`). Read-only endpoints:

- `GET /api/agent/bookmarks?q=&topic=&author=&limit=`
- `GET /api/agent/topics`
- `GET /api/agent/export?format=md|json`
- `GET /api/activity?after=0&limit=100`

Queries read strictly from your local database—zero X reads, zero tokens returned, zero write operations.

---

## Security & Permission Boundary

- **Loopback-only private server:** Private deployments bind strictly to `127.0.0.1` behind Tailscale Serve (never Funnel or LAN interfaces).
- **Read-only OAuth:** Stimgraph cannot post, like, follow, or modify bookmarks.
- **Explicit external AI consent:** Grok enrichment, Scout, Bridge interpretations, Research drafting, and Crossref lookups run only on explicit user actions, using `store: false` and never sending X credentials.
- **Locked supply chain:** `.npmrc` sets `ignore-scripts=true`, and unit tests enforce dependency security floors (`lib/dependency-floor.test.ts`).

---

## Development & CI/CD

```bash
pnpm dev              # Local Vinext + Miniflare dev server (http://127.0.0.1:3001)
pnpm run check        # TypeScript + ESLint (incl. no-comments rule) + unit tests
pnpm run build        # Cloudflare Workers production bundle (dist/)
pnpm run build:local  # Next.js production build for always-on Mac service
pnpm run start:local  # Serve local production build on 127.0.0.1:3001
```

### GitHub Actions Workflows

| Workflow | Trigger | What It Does |
| --- | --- | --- |
| [CI](.github/workflows/ci.yml) | Pull requests, pushes to `main`, manual dispatch | Runs `pnpm run check`, `pnpm run build:local`, Cloudflare demo bundle dry-run (`wrangler.demo.json`), Node 24 local SQLite integration (`scripts/test-local.mjs`), and `gitleaks` secret scanning |
| [CD (Cloudflare Workers Demo)](.github/workflows/cd.yml) | Pushes to `main`, same-repo PRs, manual dispatch | Deploys the stateless demo showcase to `stimgraph.momnt.dev` on `main` and uploads PR preview versions (`pr-<num>`) on pull requests |
| [Gemini PR review](.github/workflows/gemini-review.yml) | Manual dispatch on `main` | Advisory diff review via keyless Vertex WIF |

To activate automatic Cloudflare deploys, add two repository Actions secrets:
- `CLOUDFLARE_API_TOKEN` (Workers Scripts: Edit, Zone DNS/Custom Domains for `momnt.dev`)
- `CLOUDFLARE_ACCOUNT_ID`

If those secrets are not yet present, the CD workflow skips gracefully without failing CI.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `pnpm: command not found` | Run `corepack enable` and reopen your shell. |
| `Port 3001 is already in use` | Stop the other listener (`lsof -i :3001`), or use `pnpm dev --port 3013` for DEMO-only preview. |
| X login callback mismatch | `X_REDIRECT_URI` must match your X app callback character for character (`127.0.0.1`, not `localhost`). |
| Stale `.next/types` errors | Run `rm -rf .next` and re-run `pnpm run check`. |
| Reset local dev state | Stop the server, `rm -rf .wrangler`, `pnpm install --frozen-lockfile --ignore-scripts`, `pnpm dev`. |

## License

[MIT](LICENSE). Copyright (c) 2026 Michael Sandborn.
