import type { ImportRow } from '@/lib/manual-import';
import { applyImportRows, resolvePendingHydration } from '@/lib/bookmark-import-store';
import { getD1 } from './index';
import { ensureSchema } from './storage';
import { existingSources, listImportRuns, readBookmarkCoverage, selectHydrationIds } from '@/lib/bookmark-import-store';
import { checkImportResume, runImport, type BookmarkImportInput } from '@/lib/bookmark-import-run';
import { BACKFILL_LIMIT } from '@/lib/background-policy';

export async function loadHydrationIds(ownerId: string, postIds: string[], limit: number, requestedAt: number) {
  await ensureSchema();
  return selectHydrationIds(getD1(), ownerId, postIds, limit, requestedAt);
}

const MAX_HYDRATION_COOLDOWN_MS = 60 * 60 * 1000;

export async function hydrationCoolingDown(ownerId: string) {
  await ensureSchema();
  return Boolean(await getD1().prepare('SELECT 1 FROM import_hydration_cooldowns WHERE owner_id = ? AND retry_at > ?')
    .bind(ownerId, Date.now()).first());
}

export async function storeHydrationCooldown(ownerId: string, retryAt: number) {
  await ensureSchema();
  await getD1().prepare(`INSERT INTO import_hydration_cooldowns (owner_id, retry_at) VALUES (?, ?)
    ON CONFLICT(owner_id) DO UPDATE SET retry_at = MAX(import_hydration_cooldowns.retry_at, excluded.retry_at)`)
    .bind(ownerId, Math.min(retryAt, Date.now() + MAX_HYDRATION_COOLDOWN_MS)).run();
}

export async function filterNonApiIds(ownerId: string, postIds: string[]) {
  if (postIds.length === 0) return [];
  await ensureSchema();
  const stored = await existingSources(getD1(), ownerId, postIds);
  return postIds.filter((postId) => stored.get(postId) !== 'x_api');
}

export async function checkUploadResume(input: Parameters<typeof checkImportResume>[1]) {
  await ensureSchema();
  return checkImportResume(getD1(), input);
}

export async function loadImportOverview(ownerId: string) {
  await ensureSchema();
  const d1 = getD1();
  const [coverage, runs] = await Promise.all([
    readBookmarkCoverage(d1, ownerId, BACKFILL_LIMIT),
    listImportRuns(d1, ownerId, 10),
  ]);
  return { coverage, runs };
}

export type { BookmarkImportInput } from '@/lib/bookmark-import-run';

export async function runBookmarkImport(input: BookmarkImportInput) {
  await ensureSchema();
  return runImport(getD1(), input);
}

export async function storeHydratedBatch(ownerId: string, runId: string, rows: ImportRow[]) {
  if (!rows.length) return;
  await ensureSchema();
  const d1 = getD1();
  await applyImportRows(d1, { ownerId, runId, rows, now: Date.now(), trackCursor: false });
  await resolvePendingHydration(d1, { ownerId, hydrated: rows.map((row) => row.postId), unavailable: [], now: Date.now() });
}
