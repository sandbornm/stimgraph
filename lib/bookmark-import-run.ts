import {
  applyBookmarkTimes,
  applyImportRows,
  countPendingAmong,
  finishImportRun,
  loadImportRun,
  queuePendingHydration,
  reopenImportRun,
  resolvePendingHydration,
  startImportRun,
} from './bookmark-import-store.ts';
import type { ImportRow } from './manual-import.ts';

export type BookmarkImportInput = {
  ownerId: string;
  format: string;
  label: string | null;
  rows: ImportRow[];
  hydratedRows: ImportRow[];
  skipped: number;
  idsOnly: string[];
  idTimes: Record<string, number>;
  queue: Array<{ postId: string; bookmarkedAt?: number }>;
  unavailableIds: string[];
  ambiguousIds: string[];
  deferredIds?: string[];
  resumeRunId?: string;
  keepOpen?: boolean;
  hydratedCount?: number;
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
  hydrated?: number;
  skipped?: number;
};

async function fingerprintOf(rows: ImportRow[], idsOnly: string[], idTimes: Record<string, number>) {
  const bytes = new TextEncoder().encode(JSON.stringify([rows, idsOnly, idTimes]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function checkImportResume(d1: D1Database, input: {
  ownerId: string; rows: ImportRow[]; idsOnly: string[]; idTimes: Record<string, number>; resumeRunId?: string;
}) {
  if (!input.resumeRunId) return { previous: null };
  const previous = await loadImportRun(d1, input.ownerId, input.resumeRunId);
  if (!previous) return { previous, error: 'resume_not_found' as const };
  if (previous.fingerprint !== await fingerprintOf(input.rows, input.idsOnly, input.idTimes)) {
    return { previous, error: 'resume_mismatch' as const };
  }
  return { previous };
}

export async function runImport(d1: D1Database, input: BookmarkImportInput): Promise<BookmarkImportOutcome> {
  const now = Date.now();
  const { previous, error: resumeError } = await checkImportResume(d1, input);
  if (resumeError) {
    const processed = previous?.processed ?? 0;
    return { runId: input.resumeRunId!, status: 'failed', error: resumeError, inserted: 0, upgraded: 0, unchanged: 0,
      processed, resumedFrom: processed };
  }
  if (previous?.status === 'complete') {
    const { id, inserted, upgraded, unchanged, processed, hydrated, skipped } = previous;
    return { runId: id, status: 'complete', inserted, upgraded, unchanged, processed, resumedFrom: processed, hydrated, skipped };
  }
  const resumable = previous;
  const runId = resumable ? resumable.id : crypto.randomUUID();
  const startIndex = resumable ? resumable.processed : 0;
  if (resumable) await reopenImportRun(d1, input.ownerId, runId);
  else await startImportRun(d1, { id: runId, ownerId: input.ownerId, format: input.format, label: input.label,
    total: input.rows.length, skipped: input.skipped, fingerprint: await fingerprintOf(input.rows, input.idsOnly, input.idTimes), now });
  try {
    await queuePendingHydration(d1, { ownerId: input.ownerId, runId, items: input.queue, now });
    await applyImportRows(d1, { ownerId: input.ownerId, runId, rows: input.rows, startIndex, now });
    await applyBookmarkTimes(d1, input.ownerId, input.idTimes);
    const bookmarkedAt = new Map(input.rows.flatMap((row) => row.bookmarkedAt === undefined ? [] : [[row.postId, row.bookmarkedAt] as const]));
    const hydratedRows = input.hydratedRows.map((row) => row.bookmarkedAt === undefined && bookmarkedAt.has(row.postId)
      ? { ...row, bookmarkedAt: bookmarkedAt.get(row.postId) }
      : row);
    await applyImportRows(d1, { ownerId: input.ownerId, runId, rows: hydratedRows, now, trackCursor: false });
    const hydratedIds = hydratedRows.map((row) => row.postId);
    await resolvePendingHydration(d1, { ownerId: input.ownerId, hydrated: hydratedIds, unavailable: input.unavailableIds, ambiguous: input.ambiguousIds, deferred: input.deferredIds, now: Date.now() });
    if (!input.keepOpen) await finishImportRun(d1, { id: runId, ownerId: input.ownerId, status: 'complete',
      pending: await countPendingAmong(d1, input.ownerId, input.queue.map((item) => item.postId)), hydrated: input.hydratedCount ?? hydratedIds.length, now: Date.now() });
    const completed = await loadImportRun(d1, input.ownerId, runId);
    if (!completed) throw new Error('Import run missing after completion');
    const { inserted, upgraded, unchanged, processed, hydrated, skipped } = completed;
    return { runId, status: 'complete', inserted, upgraded, unchanged, processed, hydrated, skipped, resumedFrom: startIndex };
  } catch (error) {
    const code = String(error).includes('stimgraph-owner-not-live') ? 'owner_not_live' : 'import_failed';
    await finishImportRun(d1, { id: runId, ownerId: input.ownerId, status: 'failed', error: code, pending: 0, hydrated: 0, now: Date.now() });
    return { runId, status: 'failed', error: code, inserted: 0, upgraded: 0, unchanged: 0, processed: 0, resumedFrom: startIndex };
  }
}
