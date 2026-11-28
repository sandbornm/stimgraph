@./AGENTS.md

Start Gemini CLI or agy in the repository root. Run `pnpm run check` before handing off code. For changes to the local SQLite runtime, also run `pnpm run build:local` and `node scripts/test-local.mjs` with inert test settings.

To request a Gemini review on GitHub, select **Actions → Gemini PR review → Run workflow**, choose main, and enter the pull request number. The reviewer posts an advisory comment on the commit it read. Grok remains the required reviewer.

The keyless Google identity is defined in `infra/gemini-review`. Initialize its GCS backend with the Momnt Internal state bucket. The state prefix is `stimgraph/gemini-review`. The identity can call Vertex from this repo's manual review workflow on main. A review takes one model call. Diff and output limits keep the expected Vertex charge around $0.10 or less at current prices.
