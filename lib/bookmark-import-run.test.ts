import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { runImport } from './bookmark-import-run.ts';
import { listPendingHydration, readBookmarkCoverage, applyImportRows, startImportRun } from './bookmark-import-store.ts';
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

const base = { format: 'ids', label: null, skipped: 0, unavailableIds: [] as string[] };

describe('runImport', () => {
  before(async () => {
    for (const name of readdirSync('drizzle').filter((entry) => entry.endsWith('.sql')).sort()) {
      await d1.exec(readFileSync(join('drizzle', name), 'utf8'));
    }
    for (const owner of ['ids', 'cursor', 'online', 'offline', 'swept']) await live(owner);
  });

  it('loses no id when a write fails after the first chunk of a hydrated id list', async () => {
    const ids = Array.from({ length: 130 }, (_, index) => String(700001 + index));
    const queueBatches = Math.ceil(ids.length / QUEUE_BATCH);
    const failed = await runImport(failingAfter(queueBatches + 1), { ...base, ownerId: 'ids', rows: [], hydratedRows: ids.map(hydrated), queueIds: ids });
    assert.equal(failed.status, 'failed');
    const done = await count('ids');
    assert.equal(done, QUEUE_BATCH);
    const pending = await listPendingHydration(d1, 'ids', 1000);
    assert.equal(done + pending.length, ids.length);

    const left = ids.filter((postId) => pending.includes(postId));
    const retry = await runImport(d1, { ...base, ownerId: 'ids', rows: [], hydratedRows: left.map(hydrated), queueIds: left });
    assert.equal(retry.status, 'complete');
    assert.equal(await count('ids'), ids.length);
    assert.deepEqual(await listPendingHydration(d1, 'ids', 1000), []);
    const queued = await d1.prepare("SELECT COUNT(*) AS n FROM import_pending WHERE owner_id = 'ids'").first<{ n: number }>();
    assert.equal(Number(queued?.n), 0);
  });

  it('resumes from the saved cursor even when a retry hydrates a different set', async () => {
    const rows = Array.from({ length: 100 }, (_, index) => row(String(800001 + index)));
    const queueBatches = Math.ceil(rows.length / QUEUE_BATCH);
    const failed = await runImport(failingAfter(queueBatches + 1), { ...base, ownerId: 'cursor', rows, hydratedRows: rows.slice(0, 10).map((entry) => hydrated(entry.postId)), queueIds: rows.map((entry) => entry.postId) });
    assert.equal(failed.status, 'failed');
    assert.equal(await count('cursor'), QUEUE_BATCH);
    const resumed = await runImport(d1, { ...base, ownerId: 'cursor', rows, hydratedRows: rows.slice(60, 100).map((entry) => hydrated(entry.postId)),
      queueIds: rows.map((entry) => entry.postId), resumeRunId: failed.runId });
    assert.equal(resumed.status, 'complete');
    assert.equal(resumed.runId, failed.runId);
    assert.equal(resumed.resumedFrom, QUEUE_BATCH);
    assert.equal(await count('cursor'), 100);
    assert.equal((await stored('cursor', '800050'))?.source, 'capture');
    assert.equal((await stored('cursor', '800070'))?.source, 'x_api');
  });

  it('keeps the imported bookmark time when hydration replaces the capture, online and offline', async () => {
    const captured = row('810001', { bookmarkedAt: 1234 });
    await runImport(d1, { ...base, ownerId: 'online', rows: [captured], hydratedRows: [hydrated('810001')], queueIds: ['810001'] });
    assert.deepEqual({ ...(await stored('online', '810001')) }, { source: 'x_api', bookmarked_at: 1234 });

    await runImport(d1, { ...base, ownerId: 'offline', rows: [captured], hydratedRows: [], queueIds: ['810001'] });
    assert.deepEqual({ ...(await stored('offline', '810001')) }, { source: 'capture', bookmarked_at: 1234 });
    assert.deepEqual(await listPendingHydration(d1, 'offline', 10), ['810001']);
  });

  it('stops reporting an id as pending once an X sync has stored it', async () => {
    await runImport(d1, { ...base, ownerId: 'swept', rows: [], hydratedRows: [], queueIds: ['820001', '820002'] });
    assert.deepEqual(await listPendingHydration(d1, 'swept', 10), ['820001', '820002']);
    await startImportRun(d1, { id: 'sync-run', ownerId: 'swept', format: 'capture', label: null, total: 1, skipped: 0, now: NOW });
    await applyImportRows(d1, { ownerId: 'swept', runId: 'sync-run', rows: [hydrated('820001')], now: NOW, trackCursor: false });
    assert.deepEqual(await listPendingHydration(d1, 'swept', 10), ['820002']);
    assert.equal((await readBookmarkCoverage(d1, 'swept', 800)).pendingHydration, 1);
  });
});
