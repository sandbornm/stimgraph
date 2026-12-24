import { getD1 } from './index';
import { ensureSchema } from './storage';
import { existingSources, listImportRuns, readBookmarkCoverage, selectHydrationIds } from '@/lib/bookmark-import-store';
import { checkImportResume, runImport, type BookmarkImportInput } from '@/lib/bookmark-import-run';
import { BACKFILL_LIMIT } from '@/lib/background-policy';

export async function loadHydrationIds(ownerId: string, postIds: string[], limit: number, requestedAt: number) {
  await ensureSchema();
  return selectHydrationIds(getD1(), ownerId, postIds, limit, requestedAt);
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
