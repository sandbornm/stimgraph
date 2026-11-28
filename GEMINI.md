@./AGENTS.md

Start Gemini CLI or agy in the repository root. Run `pnpm run check` before handing off code. For changes to the local SQLite runtime, also run `pnpm run build:local` and `node scripts/test-local.mjs` with inert test settings.

To request a Gemini review on GitHub, select **Actions → Gemini PR review → Run workflow**, choose main, and enter the pull request number. The reviewer posts an advisory comment on the commit it read. Grok remains the required reviewer.
