# Stimgraph Architecture & Features

Stimgraph (**STIM = Stuff That Interests Me**) turns saved X bookmarks into a private personal research atlas: four interconnected workspaces backed by a local graph, explicit AI actions, and a read-only agent API.

## 1. Workspaces

### Desk (Read & Review)
A split-pane reading and review inbox ([app/bookmark-table.tsx](../app/bookmark-table.tsx)):
- Keyboard triage: `J`/`K` move, `E` mark reviewed, `S` star, `M` extract a concept map from the active post’s primary topic, `O` open on X.
- Review state (`reviewed`, `starred`, and local *Why I saved this* intent tags: `curious`, `method`, `tension`, `evidence`, `revisit`) persists locally in `localStorage`.
- Each post displays clickable topic chips (Jev `◆`, Grok/hashtag solid, keyword dashed) and **Similar Creators** computed from shared topics in the loaded graph.

### Topics (Topic Atlas & Dossiers)
Visual topic browser ([app/topic-atlas.tsx](../app/topic-atlas.tsx)) powered by [lib/atlas-model.ts](../lib/atlas-model.ts):
- Deterministic 8×8 pixel sigils ([app/pixel-art.tsx](../app/pixel-art.tsx)), bookmark/creator/scout counts, co-occurring neighbor pills, and lead excerpts.
- Selecting any topic opens a dossier with adjacent concepts ranked by shared saves, top voices, an inline post reader, and 1-click **Extract concept map** or **Bridge A → B**.

### Voices (Creators & Similar Creators)
Creator directory ([app/creator-radar.tsx](../app/creator-radar.tsx)):
- **In your saves:** Visual topic fingerprints and **Similar Creators** ranked from `authorAffinities` and shared topic overlap.
- **Scouted voices (`SCOUT · NOT SAVED`):** Strictly separated cyan suggestions from explicit Grok Scout runs, alongside `.stimgraph` graph overlay import/export.

### Maps (Concept Map Studio)
Spatial exploration and extraction ([app/concept-map-studio.tsx](../app/concept-map-studio.tsx)):
- **2D Concept Map:** Deterministic radial layout around a focal topic with toggleable `Posts`, `Creators`, and `Scout` layers, an inline node reader, double-click re-centering, and 1-click **Export SVG**, **Export `.md`**, and **Export `.stimgraph`**.
- **Bridge A → B:** Visual left-to-right route strip synced with [app/concept-bridges.tsx](../app/concept-bridges.tsx) (up to 3 bookmark-backed routes of ≤6 hops, excluding affinity-only shortcuts, with optional Grok explanation).
- **Research & Trails:** Branching explorer ([app/explore-graph.tsx](../app/explore-graph.tsx)), versioned private **Concept Trajectories** ([app/trajectory-workbench.tsx](../app/trajectory-workbench.tsx)), and the **Research Bench** ([app/research-bench.tsx](../app/research-bench.tsx)) with 5 research lenses, verified excerpt quotations, optional Grok drafting, and user-reviewed Crossref bibliographic queries.
- **3D Globe:** Original interactive rotating globe with Quiet / Balanced / Charged presets (`T` toggles controls).

## 2. Data, Provenance & Boundaries

- **Bookmark history:** X returns only your newest ~800 bookmarks. Post creation time is not bookmark time, and polling cannot detect un-bookmarking. Stored history and owner IDs are preserved across syncs and migrations.
- **Beyond the X window:** `POST /api/bookmarks/import` accepts an X archive `bookmarks.js`, a JSON array or NDJSON of captured posts, or a plain list of post URLs and IDs. Each bookmark records a `source` (`x_api`, `capture`, `archive`); imports are idempotent on `(owner_id, post_id)` and never downgrade a richer row, while an API sync upgrades an imported one. Bare IDs are queued in `import_pending` and hydrated in batches of 100 when an X session is present. Imports and hydration never emit activity events; the first X sync that sees an imported post counts it as new and records its observation. A resume is bound to a fingerprint of the original upload and is rejected with 409 if the file differs. Progress is tracked in `import_runs` and resumable with `?resume=<runId>`. `GET /api/bookmarks/import` and `/api/activity` report `coverage`: stored, from API, from imports, pending hydration, and how many sit beyond the 800-post X window.
- **Demo vs. Live vs. Scout separation:** Demo records never mask an authentication or database failure. Scout suggestions are always labeled separately and never counted as bookmarks or converted into graph edges automatically.
- **Read-only X OAuth:** Requests strictly `tweet.read users.read bookmark.read offline.access`. Cannot post, like, follow, or modify bookmarks. Tokens are encrypted at rest with `STIMGRAPH_TOKEN_KEY` (32-byte AES-GCM).
- **Explicit external calls:** Ordinary browsing and `/api/agent/*` queries never call X, xAI, TypeSafe, or Crossref:
  - **Grok enrichment:** Explicit action sending up to 40 bookmark texts + handles (`store: false`).
  - **Grok Scout:** Explicit action using `x_search` against top topics and frequent authors (no bookmark text or X tokens).
  - **Grok Bridges & Research:** Explicit actions with bounded, opaque-referenced excerpts, server-side route/quotation verification, `store: false`, and rolling daily caps (12/day).
  - **Crossref nearby work:** Sends only the user-edited query string (30/day cap).
  - **Jev labeling (TypeSafe AI):** Optional per-post topic classifier cached in `jev_labels` by content + topic-list hash so posts are not re-billed unnecessarily.

## 3. Future Multi-User / Public Launch Roadmap

Today, Stimgraph is single-owner (keyed by the connected X account on local/Tailscale) with an optional stateless `STIMGRAPH_DEMO_ONLY=true` Cloudflare Worker showcase ([wrangler.demo.json](../wrangler.demo.json)). Before inviting outside users to connect live accounts on a public host:

1. **Separate app identity from X connections:** Add managed email/Google sign-in (permanent `app_user_id` or verified Cloudflare Access JWT `sub`) and store X credentials under `x_connections` so notes and trajectories survive X disconnects and multi-user workspaces stay strictly isolated.
2. **Enforce access control at every origin:** Gate app + `/api/*` together, disable `*.workers.dev` bypass routes, and use Service Tokens (or Tailscale Serve) for agent endpoints.
3. **Set per-user X and AI budgets** and complete X Developer Policy compliance review for hosted display/deletion before opening signups.
