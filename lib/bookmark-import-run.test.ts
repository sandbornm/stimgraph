import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { checkImportResume, runImport } from './bookmark-import-run.ts';
import { applyImportRows, existingForSync, settlePendingStatements, listPendingHydration, readBookmarkCoverage, startImportRun } from './bookmark-import-store.ts';
import type { ImportRow } from './manual-import.ts';
import { createTestD1 } from './test-d1.ts';

const d1 = createTestD1(join(mkdtempSync(join(tmpdir(), 'stimgraph-run-')), 'test.sqlite'));
const NOW = 1_800_000_000_000;
const QUEUE_BATCH = 40;

async function live(ownerId: string) {
  await d1.prepare('INSERT INTO x_sessions (id, owner_id, payload, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind('session-' + ownerId, ownerId, 'sealed', NOW * 2, NOW, NOW).run();
}

function row(postId: string, over: Partial<ImportRow> = {}): ImportRow {
  return { postId, authorId: 'handle:ada', authorUsername: 'ada', authorName: '@ada', text: 'post ' + postId,
    entities: {}, metrics: {}, hashtags: [], source: 'capture', ...over };
}

function hydrated(postId: string): ImportRow {
  return row(postId, { authorId: '42', authorName: 'Ada', source: 'x_api' });
}

function failingAfter(batches: number): D1Database {
  let seen = 0;
  return {
    prepare: (sql: string) => d1.prepare(sql),
    batch: async (statements: D1PreparedStatement[]) => {
      seen += 1;
      if (seen > batches) throw new Error('disk full');
      return d1.batch(statements);
    },
  } as unknown as D1Database;
}

async function count(ownerId: string) {
  return Number((await d1.prepare('SELECT COUNT(*) AS n FROM bookmarks WHERE owner_id = ?').bind(ownerId).first<{ n: number }>())?.n);
}

async function stored(ownerId: string, postId: string) {
  return d1.prepare('SELECT source, bookmarked_at FROM bookmarks WHERE owner_id = ? AND post_id = ?').bind(ownerId, postId)
    .first<{ source: string; bookmarked_at: number | null }>();
}

const base = { format: 'ids', label: null, skipped: 0, unavailableIds: [] as string[], ambiguousIds: [] as string[], idsOnly: [] as string[], idTimes: {} as Record<string, number> };

function queued(ids: string[]) {
  return ids.map((postId) => ({ postId }));
}

describe('runImport', () => {
  before(async () => {
    for (const name of readdirSync('drizzle').filter((entry) => entry.endsWith('.sql')).sort()) {
      await d1.exec(readFileSync(join('drizzle', name), 'utf8'));
    }
    for (const owner of ['ids', 'cursor', 'online', 'offline', 'swept', 'mismatch', 'textless', 'sync', 'meta', 'known', 'settle', 'check']) await live(owner);
  });

  it('loses no id when a write fails after the first chunk of a hydrated id list', async () => {
    const ids = Array.from({ length: 130 }, (_, index) => String(700001 + index));
    const queueBatches = Math.ceil(ids.length / QUEUE_BATCH);
    const failed = await runImport(failingAfter(queueBatches + 1), { ...base, ownerId: 'ids', rows: [], hydratedRows: ids.map(hydrated), queue: queued(ids) });
    assert.equal(failed.status, 'failed');
    const done = await count('ids');
    assert.equal(done, QUEUE_BATCH);
    const pending = await listPendingHydration(d1, 'ids', 1000);
    assert.equal(done + pending.length, ids.length);

    const left = ids.filter((postId) => pending.includes(postId));
    const retry = await runImport(d1, { ...base, ownerId: 'ids', rows: [], hydratedRows: left.map(hydrated), queue: queued(left) });
    assert.equal(retry.status, 'complete');
    assert.equal(await count('ids'), ids.length);
    assert.deepEqual(await listPendingHydration(d1, 'ids', 1000), []);
    const leftover = await d1.prepare("SELECT COUNT(*) AS n FROM import_pending WHERE owner_id = 'ids'").first<{ n: number }>();
    assert.equal(Number(leftover?.n), 0);
  });

  it('resumes from the saved cursor even when a retry hydrates a different set', async () => {
    const rows = Array.from({ length: 100 }, (_, index) => row(String(800001 + index)));
    const queueBatches = Math.ceil(rows.length / QUEUE_BATCH);
    const failed = await runImport(failingAfter(queueBatches + 1), { ...base, ownerId: 'cursor', rows, hydratedRows: rows.slice(0, 10).map((entry) => hydrated(entry.postId)), queue: queued(rows.map((entry) => entry.postId)) });
    assert.equal(failed.status, 'failed');
    assert.equal(await count('cursor'), QUEUE_BATCH);
    const resumed = await runImport(d1, { ...base, ownerId: 'cursor', rows, hydratedRows: rows.slice(60, 100).map((entry) => hydrated(entry.postId)),
      queue: queued(rows.map((entry) => entry.postId)), resumeRunId: failed.runId });
    assert.equal(resumed.status, 'complete');
    assert.equal(resumed.runId, failed.runId);
    assert.equal(resumed.resumedFrom, QUEUE_BATCH);
    const replay = await runImport(d1, { ...base, ownerId: 'cursor', rows, hydratedRows: [],
      queue: queued(rows.map((entry) => entry.postId)), resumeRunId: failed.runId });
    const counts = ({ inserted, upgraded, unchanged }: typeof resumed) => [inserted, upgraded, unchanged];
    assert.deepEqual(counts(resumed), counts(replay));
    assert.deepEqual(counts(replay), [100, 40, 0]);
    assert.equal(await count('cursor'), 100);
    assert.equal((await stored('cursor', '800050'))?.source, 'capture');
    assert.equal((await stored('cursor', '800070'))?.source, 'x_api');
  });

  it('keeps the imported bookmark time when hydration replaces the capture, online and offline', async () => {
    const captured = row('810001', { bookmarkedAt: 1234 });
    await runImport(d1, { ...base, ownerId: 'online', rows: [captured], hydratedRows: [hydrated('810001')], queue: queued(['810001']) });
    assert.deepEqual({ ...(await stored('online', '810001')) }, { source: 'x_api', bookmarked_at: 1234 });

    await runImport(d1, { ...base, ownerId: 'offline', rows: [captured], hydratedRows: [], queue: queued(['810001']) });
    assert.deepEqual({ ...(await stored('offline', '810001')) }, { source: 'capture', bookmarked_at: 1234 });
    assert.deepEqual(await listPendingHydration(d1, 'offline', 10), ['810001']);
  });

  it('stops reporting an id as pending once an X sync has stored it', async () => {
    await runImport(d1, { ...base, ownerId: 'swept', rows: [], hydratedRows: [], queue: queued(['820001', '820002']) });
    assert.deepEqual(await listPendingHydration(d1, 'swept', 10), ['820001', '820002']);
    await startImportRun(d1, { id: 'sync-run', ownerId: 'swept', format: 'capture', label: null, total: 1, skipped: 0, now: NOW });
    await applyImportRows(d1, { ownerId: 'swept', runId: 'sync-run', rows: [hydrated('820001')], now: NOW, trackCursor: false });
    assert.deepEqual(await listPendingHydration(d1, 'swept', 10), ['820002']);
    assert.equal((await readBookmarkCoverage(d1, 'swept', 800)).pendingHydration, 1);
  });

  it('rejects a resume whose upload differs from the interrupted run and skips nothing', async () => {
    const rows = Array.from({ length: 100 }, (_, index) => row(String(830001 + index)));
    const failed = await runImport(failingAfter(1), { ...base, ownerId: 'mismatch', rows, hydratedRows: [], queue: [] });
    assert.equal(failed.status, 'failed');
    assert.equal(await count('mismatch'), QUEUE_BATCH);
    const reordered = [...rows].reverse();
    const rejected = await runImport(d1, { ...base, ownerId: 'mismatch', rows: reordered, hydratedRows: [], queue: [], resumeRunId: failed.runId });
    assert.equal(rejected.error, 'resume_mismatch');
    assert.equal(await count('mismatch'), QUEUE_BATCH);
    const original = await runImport(d1, { ...base, ownerId: 'mismatch', rows, hydratedRows: [], queue: [], resumeRunId: failed.runId });
    assert.equal(original.status, 'complete');
    assert.equal(await count('mismatch'), 100);
  });

  it('keeps the bookmark time of a textless record through the pending queue', async () => {
    await runImport(d1, { ...base, ownerId: 'textless', rows: [], hydratedRows: [], idsOnly: ['840001'], queue: [{ postId: '840001', bookmarkedAt: 5555 }] });
    await runImport(d1, { ...base, ownerId: 'textless', rows: [], hydratedRows: [hydrated('840001')], queue: [] });
    assert.deepEqual({ ...(await stored('textless', '840001')) }, { source: 'x_api', bookmarked_at: 5555 });
    assert.equal(Number((await d1.prepare("SELECT COUNT(*) AS n FROM import_pending WHERE owner_id = 'textless'").first<{ n: number }>())?.n), 0);
  });

  it('asks the X sync to observe imported, hydrated, and unobserved rows but not observed API rows', async () => {
    await runImport(d1, { ...base, ownerId: 'sync', rows: [row('850001')], hydratedRows: [hydrated('850002'), hydrated('850003')], queue: [] });
    await d1.prepare("INSERT INTO bookmark_observations (owner_id, post_id, observed_at) VALUES ('sync', '850003', 1)").run();
    const result = await existingForSync(d1, 'sync', ['850001', '850002', '850003', '850004']);
    assert.deepEqual([...result.found].sort(), ['850001', '850002', '850003']);
    assert.deepEqual([...result.needsObservation].sort(), ['850001', '850002']);
  });

  it('rejects a resume when only a timestamp in the upload changed', async () => {
    const rows = Array.from({ length: 100 }, (_, index) => row(String(860001 + index), { bookmarkedAt: 1000 + index }));
    const failed = await runImport(failingAfter(1), { ...base, ownerId: 'meta', rows, hydratedRows: [], queue: [] });
    assert.equal(failed.status, 'failed');
    const edited = rows.map((entry, index) => index === 90 ? { ...entry, bookmarkedAt: 9 } : entry);
    const rejected = await runImport(d1, { ...base, ownerId: 'meta', rows: edited, hydratedRows: [], queue: [], resumeRunId: failed.runId });
    assert.equal(rejected.error, 'resume_mismatch');
    const withIdTime = await runImport(failingAfter(1), { ...base, ownerId: 'meta', rows, hydratedRows: [], queue: [], idsOnly: ['860500'], idTimes: { '860500': 1 } });
    const changedIdTime = await runImport(d1, { ...base, ownerId: 'meta', rows, hydratedRows: [], queue: [], idsOnly: ['860500'], idTimes: { '860500': 2 }, resumeRunId: withIdTime.runId });
    assert.equal(changedIdTime.error, 'resume_mismatch');
  });

  it('stores the time of a timestamped id record for a bookmark the API already holds', async () => {
    await runImport(d1, { ...base, ownerId: 'known', rows: [], hydratedRows: [hydrated('870001')], queue: [] });
    assert.equal((await stored('known', '870001'))?.bookmarked_at, null);
    await runImport(d1, { ...base, ownerId: 'known', rows: [], hydratedRows: [], queue: [], idsOnly: ['870001'], idTimes: { '870001': 4242 } });
    assert.equal((await stored('known', '870001'))?.bookmarked_at, 4242);
  });

  it('copies a queued bookmark time in the same write that stores the API row, for hydration and for sync', async () => {
    await runImport(d1, { ...base, ownerId: 'settle', rows: [], hydratedRows: [], idsOnly: ['880001', '880002'],
      queue: [{ postId: '880001', bookmarkedAt: 111 }, { postId: '880002', bookmarkedAt: 222 }] });
    await startImportRun(d1, { id: 'direct', ownerId: 'settle', format: 'ids', label: null, total: 1, skipped: 0, now: NOW });
    await applyImportRows(d1, { ownerId: 'settle', runId: 'direct', rows: [hydrated('880001')], now: NOW, trackCursor: false });
    assert.equal((await stored('settle', '880001'))?.bookmarked_at, 111);

    await d1.prepare(`INSERT INTO bookmarks (owner_id, post_id, author_id, author_username, author_name, text, entities_json, metrics_json, synced_at, source, first_seen_at)
      VALUES ('settle', '880002', '1', 'a', 'A', 't', '{}', '{}', 1, 'x_api', 1)`).run();
    await d1.batch(settlePendingStatements(d1, 'settle', '880002'));
    assert.equal((await stored('settle', '880002'))?.bookmarked_at, 222);
    assert.equal(Number((await d1.prepare("SELECT COUNT(*) AS n FROM import_pending WHERE post_id = '880002'").first<{ n: number }>())?.n), 0);
  });

  it('validates resume IDs and fingerprints for interrupted and completed runs', async () => {
    const rows = Array.from({ length: 50 }, (_, index) => row(String(890001 + index)));
    const failed = await runImport(failingAfter(1), { ...base, ownerId: 'check', rows, hydratedRows: [], queue: [] });
    const input = { ownerId: 'check', rows, idsOnly: [] as string[], idTimes: {} as Record<string, number> };
    assert.equal((await checkImportResume(d1, { ...input, resumeRunId: failed.runId })).error, undefined);
    assert.equal((await checkImportResume(d1, { ...input, rows: rows.slice(1), resumeRunId: failed.runId })).error, 'resume_mismatch');
    assert.equal((await checkImportResume(d1, { ...input, rows: rows.slice(1) })).error, undefined);
    assert.equal((await checkImportResume(d1, { ...input, resumeRunId: 'no-such-run' })).error, 'resume_not_found');
    const done = await runImport(d1, { ...base, ownerId: 'check', rows, hydratedRows: [], queue: [], resumeRunId: failed.runId });
    assert.equal((await checkImportResume(d1, { ...input, rows: rows.slice(1), resumeRunId: done.runId })).error, 'resume_mismatch');
    assert.equal((await checkImportResume(d1, { ...input, resumeRunId: done.runId })).previous?.status, 'complete');
  });

  it('does not count an id X just marked unavailable as pending in run history', async () => {
    await live('hist');
    const outcome = await runImport(d1, { ...base, ownerId: 'hist', rows: [], hydratedRows: [hydrated('895001')], idsOnly: ['895001', '895002', '895003'],
      queue: queued(['895001', '895002', '895003']), unavailableIds: ['895002'] });
    const run = await d1.prepare('SELECT pending, hydrated FROM import_runs WHERE id = ?').bind(outcome.runId).first<{ pending: number; hydrated: number }>();
    assert.deepEqual({ ...run }, { pending: 1, hydrated: 1 });
    assert.equal((await readBookmarkCoverage(d1, 'hist', 800)).pendingHydration, 1);
  });

  it('keeps deferred hydration pending across retries and settles it after success', async () => {
    const ownerId = 'defer';
    const postId = '896010';
    const otherId = '896011';
    const ids = [postId, otherId];
    const input = { ...base, ownerId, rows: [], idsOnly: ids, queue: queued(ids) };
    await live(ownerId);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await runImport(d1, { ...input, hydratedRows: [], deferredIds: [postId] });
    }
    assert.deepEqual(await listPendingHydration(d1, ownerId, 10), [otherId, postId]);
    const pending = await d1.prepare('SELECT status, attempts, last_error FROM import_pending WHERE owner_id = ? AND post_id = ?')
      .bind(ownerId, postId).first();
    assert.deepEqual({ ...pending }, { status: 'pending', attempts: 6, last_error: 'retry later' });

    await runImport(d1, { ...input, hydratedRows: [hydrated(postId)] });
    assert.deepEqual(await listPendingHydration(d1, ownerId, 10), [otherId]);
    assert.equal(await d1.prepare('SELECT 1 FROM import_pending WHERE owner_id = ? AND post_id = ?').bind(ownerId, postId).first(), null);
    assert.equal((await readBookmarkCoverage(d1, ownerId, 800)).fromApi, 1);
  });

  it('reports a repeated unavailable id as settled and rotates ids X keeps omitting', async () => {
    await live('rotate');
    const ids = ['896001', '896002', '896003'];
    await runImport(d1, { ...base, ownerId: 'rotate', rows: [], hydratedRows: [], idsOnly: ids, queue: queued(ids), unavailableIds: ['896001'] });
    const again = await runImport(d1, { ...base, ownerId: 'rotate', rows: [], hydratedRows: [], idsOnly: ids, queue: queued(ids), ambiguousIds: ['896002'] });
    const run = await d1.prepare('SELECT pending FROM import_runs WHERE id = ?').bind(again.runId).first<{ pending: number }>();
    assert.equal(run?.pending, 2);
    assert.deepEqual(await listPendingHydration(d1, 'rotate', 10), ['896003', '896002']);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await runImport(d1, { ...base, ownerId: 'rotate', rows: [], hydratedRows: [], idsOnly: ids, queue: queued(ids), ambiguousIds: ['896002'] });
    }
    assert.deepEqual(await listPendingHydration(d1, 'rotate', 10), ['896003']);
  });

  it('does not count retry-later responses toward the ambiguous omission limit', async () => {
    const ownerId = 'mixed';
    const postId = '897001';
    await live(ownerId);
    const input = { ...base, ownerId, rows: [], idsOnly: [postId], queue: queued([postId]) };
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await runImport(d1, { ...input, hydratedRows: [], deferredIds: [postId] });
    }
    await runImport(d1, { ...input, hydratedRows: [], ambiguousIds: [postId] });
    const pending = await d1.prepare('SELECT status, ambiguous_attempts FROM import_pending WHERE owner_id = ? AND post_id = ?')
      .bind(ownerId, postId).first();
    assert.deepEqual({ ...pending }, { status: 'pending', ambiguous_attempts: 1 });
    assert.deepEqual(await listPendingHydration(d1, ownerId, 10), [postId]);
  });
});
