import { getD1 } from './index';
import { ensureSchema } from './storage';
import {
  applyImportRows,
  existingSources,
  finishImportRun,
  listImportRuns,
  listPendingHydration,
  loadImportRun,
  queuePendingHydration,
  readBookmarkCoverage,
  reopenImportRun,
  resolvePendingHydration,
  startImportRun,
} from '@/lib/bookmark-import-store';
import { BACKFILL_LIMIT } from '@/lib/background-policy';
import type { ImportRow } from '@/lib/manual-import';

export async function loadPendingHydrationIds(ownerId: string, limit: number) {
  await ensureSchema();
  return listPendingHydration(getD1(), ownerId, limit);
}

export async function filterNonApiIds(ownerId: string, postIds: string[]) {
  if (postIds.length === 0) return [];
  await ensureSchema();
  const stored = await existingSources(getD1(), ownerId, postIds);
  return postIds.filter((postId) => stored.get(postId) !== 'x_api');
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

export type BookmarkImportInput = {
  ownerId: string;
  format: string;
  label: string | null;
  rows: ImportRow[];
  skipped: number;
  queueIds: string[];
  hydratedIds: string[];
  unavailableIds: string[];
  resumeRunId?: string;
};

export type BookmarkImportOutcome = {
  runId: string;
  status: 'complete' | 'failed';
  error?: string;
  inserted: number;
  upgraded: number;
  unchanged: number;
  processed: number;
  resumedFrom: number;
};

export async function runBookmarkImport(input: BookmarkImportInput): Promise<BookmarkImportOutcome> {
  await ensureSchema();
  const d1 = getD1();
  const now = Date.now();
  const previous = input.resumeRunId ? await loadImportRun(d1, input.ownerId, input.resumeRunId) : null;
  const resumable = previous && previous.status !== 'complete' && previous.total === input.rows.length;
  const runId = resumable ? previous.id : crypto.randomUUID();
  const startIndex = resumable ? previous.processed : 0;
  if (resumable) await reopenImportRun(d1, input.ownerId, runId);
  else await startImportRun(d1, { id: runId, ownerId: input.ownerId, format: input.format, label: input.label,
    total: input.rows.length, skipped: input.skipped, now });
  try {
    const applied = await applyImportRows(d1, { ownerId: input.ownerId, runId, rows: input.rows, startIndex, now });
    await queuePendingHydration(d1, { ownerId: input.ownerId, runId, postIds: input.queueIds, now });
    await resolvePendingHydration(d1, { ownerId: input.ownerId, hydrated: input.hydratedIds, unavailable: input.unavailableIds, now });
    await finishImportRun(d1, { id: runId, ownerId: input.ownerId, status: 'complete', pending: input.queueIds.length,
      hydrated: input.hydratedIds.length, now: Date.now() });
    return { runId, status: 'complete', inserted: applied.inserted, upgraded: applied.upgraded, unchanged: applied.unchanged,
      processed: applied.processed, resumedFrom: startIndex };
  } catch (error) {
    const code = String(error).includes('stimgraph-owner-not-live') ? 'owner_not_live' : 'import_failed';
    await finishImportRun(d1, { id: runId, ownerId: input.ownerId, status: 'failed', error: code, pending: 0, hydrated: 0, now: Date.now() });
    return { runId, status: 'failed', error: code, inserted: 0, upgraded: 0, unchanged: 0, processed: 0, resumedFrom: startIndex };
  }
}
