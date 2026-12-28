# Stimgraph

**STIM = Stuff That Interests Me.** A private personal research atlas for reading saved X bookmarks, perusing topics, finding similar creators, extracting 2D concept maps, and giving your AI agents a read-only feed.

![Stimgraph Concept Map Studio](docs/screenshots/maps.png)

| Desk (Split-Pane Reader & Review) | Topic Atlas & Dossiers |
| :---: | :---: |
| ![Desk Reader](docs/screenshots/desk.png) | ![Topic Atlas](docs/screenshots/topics.png) |
| **Voices (Similar Creators & Fingerprints)** | **2D Concept Map Extraction** |
| ![Voices](docs/screenshots/voices.png) | ![Concept Maps](docs/screenshots/maps.png) |

**Docs:** [Architecture & Features](docs/ARCHITECTURE.md) · [Design System](docs/DESIGN_SYSTEM.md) · [Private Mac & Tailscale Deployment](docs/DEPLOYMENT.md) · [Agent Rules](AGENTS.md)

> **Disclaimer.** Not affiliated with, endorsed by, or sponsored by X Corp. X is a trademark of X Corp. Users supply their own X API credentials and must comply with the [X Developer Agreement and Policy](https://developer.x.com/en/developer-terms/agreement-and-policy).

---

## Quick Start (Local)

Requires Git and Node.js 22.19+ (Node 24 LTS recommended for always-on SQLite mode) with Corepack:

```sh
git clone https://github.com/sandbornm/stimgraph.git
cd stimgraph
npm run self-host
```

Open **[http://127.0.0.1:3001](http://127.0.0.1:3001)**. You can explore the full Research Atlas immediately on the built-in DEMO collection with no account, API key, or cloud bill. Dependencies install with `--ignore-scripts`.

- Local dev state lives under `.wrangler/`.
- To import your own X bookmarks locally, copy `.env.example` to `.env.local` (`pnpm run setup`), set `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_REDIRECT_URI`, and `STIMGRAPH_TOKEN_KEY`, and restart.

---

## Deployment Modes

Stimgraph is built **local and private-first**:

| Mode | Where It Runs | Storage & Auth |
| --- | --- | --- |
| **Local Self-Host** | `http://127.0.0.1:3001` (`npm run self-host`) | Local D1 under `.wrangler/` + optional `.env.local` |
| **Private Always-On Mac** | `https://<host>.<tailnet>.ts.net` (loopback `127.0.0.1:3001` + Tailscale Serve + launchd) | Local SQLite (`.tailnet/state/stimgraph.sqlite`), macOS Keychain, Tailscale identity headers, 6h background sync, read-only `/api/agent/*` ([guide](docs/DEPLOYMENT.md)) |
| **Optional Public Demo** | Cloudflare Workers via [wrangler.demo.json](wrangler.demo.json) + [.github/workflows/cd.yml](.github/workflows/cd.yml) | Stateless `STIMGRAPH_DEMO_ONLY=true`, zero D1, zero credentials, dormant until Cloudflare Actions secrets are added |

---

## Connecting X & Optional AI

1. Create a confidential **Web App, Automated App or Bot** in the [X Developer Console](https://console.x.com/) with **Read** permissions only (`tweet.read users.read bookmark.read offline.access`).
   - Development callback: `http://127.0.0.1:3001/api/auth/x/callback`
   - Always-on Tailscale callback: `https://<host>.<tailnet>.ts.net/api/auth/x/callback`
2. Optional providers (only run on explicit user actions, never during ordinary browsing):
   - **`XAI_API_KEY`** — Grok topic naming, Scout, concept bridge explanations, and research card drafting (`store: false`).
   - **`TYPESAFE_API_KEY`** — Jev per-post topic labeling cached in `jev_labels` (`◆` chips).

All environment variable names are documented in [.env.example](.env.example) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Never commit or paste `.env.local`.

---

## Read-Only Agent Access

In always-on Tailscale mode, point any assistant on your tailnet at `https://<host>.<tailnet>.ts.net/agents` (or `/llms.txt`):

- `GET /api/agent/bookmarks?q=&topic=&author=&limit=`
- `GET /api/agent/topics`
- `GET /api/agent/export?format=md|json`
- `GET /api/activity?after=0&limit=100`

Queries read strictly from your local database—zero X reads, zero tokens, zero writes.

---

## Development & CI

```bash
pnpm dev              # Local Vinext + Miniflare dev server (http://127.0.0.1:3001)
pnpm run check        # TypeScript + ESLint (incl. no-comments rule) + unit tests
pnpm run build        # Cloudflare Workers production bundle (.cloudflare/output/v1/)
pnpm run build:local  # Next.js production build for always-on Mac service
pnpm run start:local  # Serve local production build on 127.0.0.1:3001
```

- [.github/workflows/ci.yml](.github/workflows/ci.yml) runs `pnpm run check`, `pnpm run build:local`, Cloudflare demo bundle dry-run, Node 24 local SQLite integration (`scripts/test-local.mjs`), and `gitleaks` history scan.
- [.github/workflows/cd.yml](.github/workflows/cd.yml) stays gracefully skipped until `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets are configured.
- [.github/workflows/gemini-review.yml](.github/workflows/gemini-review.yml) provides on-demand advisory PR reviews via keyless Vertex WIF.

## License

[MIT](LICENSE). Copyright (c) 2026 Michael Sandborn.
