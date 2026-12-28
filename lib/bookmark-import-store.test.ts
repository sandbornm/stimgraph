import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import {
  applyImportRows,
  ensureImportSchema,
  finishImportRun,
  listImportRuns,
  listPendingHydration,
  queuePendingHydration,
  readBookmarkCoverage,
  resolvePendingHydration,
  startImportRun,
  syncUpsertStatements,
  selectHydrationIds,
} from './bookmark-import-store.ts';
import type { ImportRow } from './manual-import.ts';
import { mapPosts } from './x-post-map.ts';
import { createTestD1 } from './test-d1.ts';

const d1 = createTestD1(join(mkdtempSync(join(tmpdir(), 'stimgraph-import-')), 'test.sqlite'));
const NOW = 1_800_000_000_000;

function legacyMigrations() {
  return readdirSync('drizzle').filter((name) => name.endsWith('.sql') && name < '0012').sort();
}

async function live(ownerId: string) {
  await d1.prepare('INSERT INTO x_sessions (id, owner_id, payload, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind('session-' + ownerId, ownerId, 'sealed', NOW * 2, NOW, NOW).run();
}

function row(postId: string, over: Partial<ImportRow> = {}): ImportRow {
  return { postId, authorId: 'handle:ada', authorUsername: 'ada', authorName: '@ada', text: 'post ' + postId,
    entities: {}, metrics: {}, hashtags: [], source: 'archive', ...over };
}

async function stored(ownerId: string, postId: string) {
  return d1.prepare('SELECT * FROM bookmarks WHERE owner_id = ? AND post_id = ?').bind(ownerId, postId).first<Record<string, unknown>>();
}

async function count(ownerId: string) {
  const result = await d1.prepare('SELECT COUNT(*) AS n FROM bookmarks WHERE owner_id = ?').bind(ownerId).first<{ n: number }>();
  return Number(result?.n);
}

async function run(ownerId: string, runId: string, rows: ImportRow[], startIndex = 0) {
  await startImportRun(d1, { id: runId, ownerId, format: 'capture', label: null, total: rows.length, skipped: 0, now: NOW });
  return applyImportRows(d1, { ownerId, runId, rows, startIndex, now: NOW });
}

describe('bookmark import storage', () => {
  before(async () => {
    for (const name of legacyMigrations()) await d1.exec(readFileSync(join('drizzle', name), 'utf8'));
    await live('legacy');
    await d1.prepare(`INSERT INTO bookmarks (owner_id, post_id, author_id, author_username, author_name, text, created_at,
      entities_json, metrics_json, synced_at) VALUES ('legacy', 'l1', '1', 'old', 'Old', 'seen', NULL, '{}', '{}', 500)`).run();
    await d1.prepare(`INSERT INTO bookmarks (owner_id, post_id, author_id, author_username, author_name, text, created_at,
      entities_json, metrics_json, synced_at) VALUES ('legacy', 'l2', '1', 'old', 'Old', 'unobserved', NULL, '{}', '{}', 900)`).run();
    await d1.prepare("INSERT INTO bookmark_observations (owner_id, post_id, observed_at) VALUES ('legacy', 'l1', 100)").run();
  });

  it('upgrades a pre-import database in place and can run twice', async () => {
    await ensureImportSchema(d1);
    const first = await stored('legacy', 'l1');
    assert.equal(first?.source, 'x_api');
    assert.equal(first?.first_seen_at, 100);
    assert.equal((await stored('legacy', 'l2'))?.first_seen_at, 900);
    await d1.prepare("UPDATE bookmarks SET first_seen_at = 7 WHERE post_id = 'l1'").run();
    await ensureImportSchema(d1);
    await ensureImportSchema(d1);
    assert.equal((await stored('legacy', 'l1'))?.first_seen_at, 7);
    const tables = await d1.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'import_%' ORDER BY name").all<{ name: string }>();
    assert.deepEqual(tables.results.map((entry) => entry.name), ['import_hydration_cooldowns', 'import_pending', 'import_runs']);
    const columns = await d1.prepare("SELECT name FROM pragma_table_info('bookmarks')").all<{ name: string }>();
    for (const name of ['source', 'first_seen_at', 'bookmarked_at']) {
      assert.equal(columns.results.filter((column) => column.name === name).length, 1, name);
    }
  });

  it('inserts imported rows and makes a repeat import a no-op', async () => {
    await live('o1');
    const rows = [row('1', { hashtags: ['Rust'], bookmarkedAt: 111 }), row('2', { source: 'capture' }), row('3')];
    const first = await run('o1', 'run-1', rows);
    assert.deepEqual([first.inserted, first.upgraded, first.unchanged], [3, 0, 0]);
    assert.equal(await count('o1'), 3);
    const before = [await stored('o1', '1'), await stored('o1', '2'), await stored('o1', '3')];
    assert.equal(before[0]?.source, 'archive');
    assert.equal(before[0]?.bookmarked_at, 111);
    assert.equal(before[1]?.source, 'capture');
    assert.equal(before[0]?.first_seen_at, NOW);
    const topics = await d1.prepare("SELECT label FROM topics WHERE owner_id = 'o1'").all<{ label: string }>();
    assert.deepEqual(topics.results.map((entry) => entry.label), ['Rust']);

    const again = await run('o1', 'run-2', rows);
    assert.deepEqual([again.inserted, again.upgraded, again.unchanged], [0, 0, 3]);
    assert.equal(await count('o1'), 3);
    assert.deepEqual([await stored('o1', '1'), await stored('o1', '2'), await stored('o1', '3')], before);
    const observations = await d1.prepare("SELECT COUNT(*) AS n FROM bookmark_observations WHERE owner_id = 'o1'").first<{ n: number }>();
    assert.equal(observations?.n, 0);
  });

  it('never downgrades or overwrites a richer x_api row', async () => {
    await live('o2');
    await d1.prepare(`INSERT INTO bookmarks (owner_id, post_id, author_id, author_username, author_name, text, created_at, language,
      entities_json, metrics_json, synced_at, source, first_seen_at) VALUES ('o2', '10', '42', 'grace', 'Grace Hopper', 'API text', '2024-01-01T00:00:00.000Z', 'en',
      '{"urls":[1]}', '{"like_count":9}', 5, 'x_api', 5)`).run();
    const before = await stored('o2', '10');
    const result = await run('o2', 'run-3', [
      row('10', { text: 'archive text', authorId: 'handle:other', authorName: '@other', source: 'archive', bookmarkedAt: 321 }),
    ]);
    assert.deepEqual([result.inserted, result.upgraded, result.unchanged], [0, 0, 1]);
    const capture = await run('o2', 'run-4', [row('10', { text: 'capture text', source: 'capture' })]);
    assert.deepEqual([capture.inserted, capture.upgraded, capture.unchanged], [0, 0, 1]);
    const after = await stored('o2', '10');
    assert.deepEqual({ ...after, bookmarked_at: null }, { ...before, bookmarked_at: null });
    assert.equal(after?.text, 'API text');
    assert.equal(after?.source, 'x_api');
    assert.equal(after?.bookmarked_at, 321, 'a missing bookmark time may be filled in');
    assert.equal(await count('o2'), 1);
  });

  it('upgrades toward richer sources and keeps first_seen_at', async () => {
    await live('o3');
    await run('o3', 'run-5', [row('20', { text: 'thin archive' })]);
    const thin = await stored('o3', '20');
    const toCapture = await applyImportRows(d1, { ownerId: 'o3', runId: 'run-5', now: NOW + 1000,
      rows: [row('20', { text: 'capture text', source: 'capture', authorId: '7', authorUsername: 'amy', authorName: 'Amy' })] });
    assert.deepEqual([toCapture.inserted, toCapture.upgraded, toCapture.unchanged], [0, 1, 0]);
    const toApi = await applyImportRows(d1, { ownerId: 'o3', runId: 'run-5', now: NOW + 2000,
      rows: [row('20', { text: 'api text from the live read', source: 'x_api', authorId: '7', authorUsername: 'amy', authorName: 'Amy' })] });
    assert.deepEqual([toApi.inserted, toApi.upgraded, toApi.unchanged], [0, 1, 0]);
    const back = await applyImportRows(d1, { ownerId: 'o3', runId: 'run-5', now: NOW + 3000,
      rows: [row('20', { text: 'archive again', source: 'archive' })] });
    assert.deepEqual([back.inserted, back.upgraded, back.unchanged], [0, 0, 1]);
    const final = await stored('o3', '20');
    assert.equal(final?.text, 'api text from the live read');
    assert.equal(final?.source, 'x_api');
    assert.equal(final?.first_seen_at, thin?.first_seen_at);
    assert.equal(final?.author_id, '7');
  });

  it('preserves richer archive fields on the first sync and observes the bookmark only once', async () => {
    const ownerId = 'sync-archive';
    const postId = '21';
    await live(ownerId);
    const archive = row(postId, {
      text: 'Full archived post with a link and a hashtag',
      entities: { urls: [{ expanded_url: 'https://example.com/post' }], hashtags: [{ tag: 'Rust' }] },
      authorProfileImageUrl: 'https://example.com/avatar',
      createdAt: '2024-01-01T00:00:00.000Z',
      language: 'en',
      metrics: { like_count: 4 },
    });
    await run(ownerId, 'sync-archive-1', [archive]);
    const incoming = row(postId, {
      authorId: '42', authorUsername: 'grace', authorName: 'Grace', text: 'Short', metrics: { like_count: 8 },
    });
    const observations = () => d1.prepare('SELECT observed_at FROM bookmark_observations WHERE owner_id = ? AND post_id = ?')
      .bind(ownerId, postId).all<{ observed_at: number }>();

    await d1.batch(syncUpsertStatements(d1, ownerId, incoming, NOW + 1));
    const synced = await stored(ownerId, postId);
    assert.deepEqual(
      [synced?.text, synced?.entities_json, synced?.source, synced?.author_id, synced?.author_username, synced?.author_name],
      [archive.text, JSON.stringify(archive.entities), 'x_api', '42', 'grace', 'Grace'],
    );
    assert.deepEqual(
      [synced?.metrics_json, synced?.first_seen_at, synced?.synced_at, synced?.created_at, synced?.language, synced?.author_profile_image_url],
      [JSON.stringify(incoming.metrics), NOW, NOW + 1, archive.createdAt, archive.language, archive.authorProfileImageUrl],
    );
    assert.deepEqual((await observations()).results.map((entry) => entry.observed_at), [NOW + 1]);

    await d1.batch(syncUpsertStatements(d1, ownerId, incoming, NOW + 2));
    const repeated = await stored(ownerId, postId);
    assert.deepEqual([repeated?.text, repeated?.entities_json, repeated?.source, repeated?.metrics_json],
      [archive.text, JSON.stringify(archive.entities), 'x_api', JSON.stringify(incoming.metrics)]);

    await d1.batch(syncUpsertStatements(d1, ownerId, { ...incoming, text: archive.text, entities: archive.entities }, NOW + 3));
    const edit = row(postId, { authorId: 'unknown', authorUsername: 'unknown', authorName: 'Unknown author', text: 'Edit' });
    await d1.batch(syncUpsertStatements(d1, ownerId, edit, NOW + 4));
    const edited = await stored(ownerId, postId);
    assert.deepEqual([edited?.text, edited?.entities_json, edited?.author_id, edited?.metrics_json],
      [edit.text, '{}', '42', JSON.stringify(incoming.metrics)]);
    assert.deepEqual((await observations()).results.map((entry) => entry.observed_at), [NOW + 1]);
  });

  for (const path of ['sync', 'hydration'] as const) {
    it(`preserves disjoint imported entities through ${path} until X supplies them`, async () => {
      const ownerId = `disjoint-${path}`;
      await live(ownerId);
      const imported = row('24', { entities: {
        urls: [{ url: 'https://x.io/a' }], mentions: [{ username: 'ada' }], cashtags: [{ tag: 'ABC' }],
      } });
      const api = row(imported.postId, { source: 'x_api', entities: {
        hashtags: [{ tag: 'a'.repeat(150) }],
      } });
      await run(ownerId, ownerId + '-import', [imported]);
      const write = async (value: ImportRow) => {
        if (path === 'sync') await d1.batch(syncUpsertStatements(d1, ownerId, value, NOW + 1));
        else await run(ownerId, ownerId + '-hydrate', [value]);
      };
      await write(api);
      const merged = await stored(ownerId, api.postId);
      assert.deepEqual(JSON.parse(String(merged?.entities_json)), { ...imported.entities, ...api.entities });
      assert.equal(merged?.entities_imported, 1);

      const complete = { ...imported.entities, ...api.entities,
        urls: [{ expanded_url: 'https://x.io/a', url: 'https://t.co/a' }] };
      await d1.batch(syncUpsertStatements(d1, ownerId, { ...api, entities: complete }, NOW + 2));
      const synced = await stored(ownerId, api.postId);
      assert.deepEqual(JSON.parse(String(synced?.entities_json)), complete);
      assert.equal(synced?.entities_imported, 0);
    });
  }

  it('preserves known author fields without a user expansion and applies real profile updates', async () => {
    const ownerId = 'sync-author';
    const postId = '24';
    await live(ownerId);
    const archive = row(postId, { authorId: '42', authorUsername: 'ada', authorName: 'Ada Lovelace' });
    await run(ownerId, 'author-archive', [archive]);
    const author = async () => {
      const saved = await stored(ownerId, postId);
      return [saved?.author_id, saved?.author_username, saved?.author_name];
    };
    await run(ownerId, 'author-capture', [{ ...archive, source: 'capture', authorUsername: '', authorName: 'Unknown author' }]);
    assert.deepEqual(await author(), ['42', 'ada', 'Ada Lovelace']);

    const data = [{ id: postId, author_id: '42', text: archive.text }];
    const [unexpanded] = mapPosts({ data });
    await d1.batch(syncUpsertStatements(d1, ownerId, unexpanded, NOW + 1));
    assert.deepEqual(await author(), ['42', 'ada', 'Ada Lovelace']);

    const [expanded] = mapPosts({ data, includes: { users: [{ id: '42', username: 'ada_l', name: 'Ada L.' }] } });
    await d1.batch(syncUpsertStatements(d1, ownerId, expanded, NOW + 2));
    assert.deepEqual(await author(), ['42', 'ada_l', 'Ada L.']);
  });

  it('upgrades a capture only when a separate capture improves its stored fields', async () => {
    const postId = '22';
    const thin = row(postId, { source: 'capture', text: 'short', authorId: 'unknown', authorUsername: 'unknown' });
    const full = row(postId, {
      source: 'capture', text: 'Full captured text', authorId: '42', authorUsername: 'grace', authorName: 'Grace',
      entities: { hashtags: [{ tag: 'Rust' }] }, metrics: { like_count: 4 }, hashtags: ['Rust'],
    });
    for (const [ownerId, uploads, expected] of [
      ['thin-first', [thin, full, full], [[1, 0, 0], [0, 1, 0], [0, 0, 1]]],
      ['full-first', [full, { ...thin, bookmarkedAt: 123 }, full], [[1, 0, 0], [0, 0, 1], [0, 0, 1]]],
    ] as const) {
      await live(ownerId);
      for (const [index, upload] of uploads.entries()) {
        const result = await run(ownerId, ownerId + index, [upload]);
        assert.deepEqual([result.inserted, result.upgraded, result.unchanged], expected[index]);
      }
      const bookmark = await stored(ownerId, postId);
      assert.deepEqual([bookmark?.text, bookmark?.author_id, bookmark?.author_username, bookmark?.author_name, bookmark?.entities_json, bookmark?.metrics_json],
        [full.text, full.authorId, full.authorUsername, full.authorName, JSON.stringify(full.entities), JSON.stringify(full.metrics)]);
      assert.equal(bookmark?.bookmarked_at, ownerId === 'full-first' ? 123 : null);
      const topic = await d1.prepare('SELECT topic_id FROM bookmark_topics WHERE owner_id = ? AND post_id = ?')
        .bind(ownerId, postId).first<{ topic_id: string }>();
      assert.equal(topic?.topic_id, 'rust');
    }
  });

  it('records chunked progress and resumes from the saved cursor', async () => {
    await live('o4');
    const rows = Array.from({ length: 95 }, (_, index) => row(String(1000 + index)));
    await startImportRun(d1, { id: 'run-6', ownerId: 'o4', format: 'archive', label: 'sample', total: rows.length, skipped: 2, now: NOW });
    const head = await applyImportRows(d1, { ownerId: 'o4', runId: 'run-6', rows: rows.slice(0, 40), now: NOW });
    assert.equal(head.processed, 40);
    const midway = (await listImportRuns(d1, 'o4'))[0];
    assert.deepEqual([midway.status, midway.processed, midway.inserted, midway.total, midway.skipped], ['running', 40, 40, 95, 2]);

    const rest = await applyImportRows(d1, { ownerId: 'o4', runId: 'run-6', rows, startIndex: 40, now: NOW });
    assert.equal(rest.processed, 95);
    assert.equal(rest.inserted, 55);
    await finishImportRun(d1, { id: 'run-6', ownerId: 'o4', status: 'complete', pending: 0, hydrated: 0, now: NOW + 5 });
    const done = (await listImportRuns(d1, 'o4'))[0];
    assert.deepEqual([done.status, done.processed, done.inserted, done.finishedAt, done.label], ['complete', 95, 95, NOW + 5, 'sample']);
    assert.equal(await count('o4'), 95);
  });

  it('queues unhydrated ids once, skips ones already fetched from X, and reports coverage', async () => {
    await live('o5');
    await d1.prepare(`INSERT INTO bookmarks (owner_id, post_id, author_id, author_username, author_name, text, created_at,
      entities_json, metrics_json, synced_at, source, first_seen_at) VALUES ('o5', '1', '1', 'a', 'A', 't', '2025-03-01T00:00:00.000Z', '{}', '{}', 1, 'x_api', 1)`).run();
    await run('o5', 'run-7', [row('2', { createdAt: '2020-01-01T00:00:00.000Z' }), row('3', { source: 'capture' })]);
    await queuePendingHydration(d1, { ownerId: 'o5', runId: 'run-7', items: ['1', '50', '51', '52'].map((postId) => ({ postId })), now: NOW });
    await queuePendingHydration(d1, { ownerId: 'o5', runId: 'run-8', items: ['50', '51', '52'].map((postId) => ({ postId })), now: NOW + 1 });
    assert.deepEqual(await listPendingHydration(d1, 'o5', 10), ['50', '51', '52']);

    await resolvePendingHydration(d1, { ownerId: 'o5', hydrated: ['50'], unavailable: ['51'], now: NOW + 2 });
    assert.deepEqual(await listPendingHydration(d1, 'o5', 10), ['52']);

    const coverage = await readBookmarkCoverage(d1, 'o5', 2);
    assert.deepEqual(coverage, {
      totalStored: 3, fromApi: 1, fromImport: 2, fromArchive: 1, fromCapture: 1, pendingHydration: 1, unavailable: 1,
      xWindowLimit: 2, beyondXWindow: 1, oldestPostAt: '2020-01-01T00:00:00.000Z', newestPostAt: '2025-03-01T00:00:00.000Z',
    });
    const empty = await readBookmarkCoverage(d1, 'nobody', 800);
    assert.equal(empty.totalStored, 0);
    assert.equal(empty.beyondXWindow, 0);
  });

  it('keeps the richer text, author, and entities when a sparse capture upgrades a complete archive row', async () => {
    await live('sparse');
    const complete = row('900101', { authorId: '77', authorUsername: 'grace', authorName: 'Grace Hopper', text: 'The full archived text of the post',
      entities: { urls: [{ expanded_url: 'https://example.com/a' }] }, metrics: { like_count: 4 }, source: 'archive' });
    await run('sparse', 'sparse-1', [complete]);
    const sparse = row('900101', { authorId: 'unknown', authorUsername: 'unknown', authorName: 'Unknown author', text: 'short', source: 'capture' });
    const second = await run('sparse', 'sparse-2', [sparse]);
    assert.equal(second.upgraded, 1);
    const after = await stored('sparse', '900101');
    assert.equal(after?.source, 'capture');
    assert.equal(after?.text, 'The full archived text of the post');
    assert.equal(after?.author_id, '77');
    assert.equal(after?.author_name, 'Grace Hopper');
    assert.equal(after?.entities_json, JSON.stringify({ urls: [{ expanded_url: 'https://example.com/a' }] }));
    const api = row('900101', { authorId: '88', authorUsername: 'g', authorName: 'G', text: 'api', source: 'x_api' });
    await run('sparse', 'sparse-3', [api]);
    const final = await stored('sparse', '900101');
    assert.deepEqual([final?.source, final?.text, final?.author_id], ['x_api', 'The full archived text of the post', '88']);
    await d1.batch(syncUpsertStatements(d1, 'sparse', api, NOW + 1));
    const synced = await stored('sparse', '900101');
    assert.deepEqual([synced?.text, synced?.entities_json], [complete.text, JSON.stringify(complete.entities)]);

  });

  it('fills truncated API text and unions capture entities while retaining API provenance', async () => {
    await live('truncated');
    const handles = [{ username: 'ada' }];
    const links = [{ expanded_url: 'https://example.com/link' }];
    const api = row('900102', { text: 'A saved post…', source: 'x_api', authorId: '77',
      entities: { mentions: handles }, metrics: { like_count: 4 } });
    await run('truncated', 'truncated-1', [api]);
    const capture = row('900102', { text: 'A saved post with a link #Rust', source: 'capture',
      authorId: 'unknown', authorUsername: 'unknown', authorName: 'Unknown author',
      entities: { urls: links, mentions: [...handles, { username: 'grace' }] }, hashtags: ['Rust'] });
    assert.equal((await run('truncated', 'truncated-2', [capture])).upgraded, 1);
    await d1.batch(syncUpsertStatements(d1, 'truncated', api, NOW + 1));
    const after = await stored('truncated', api.postId);
    assert.deepEqual([after?.source, after?.text, after?.author_id, after?.text_imported, after?.entities_imported],
      ['x_api', capture.text, api.authorId, 1, 1]);
    assert.deepEqual(JSON.parse(String(after?.entities_json)), capture.entities);
    assert.equal(after?.metrics_json, JSON.stringify(api.metrics));
    assert.equal((await d1.prepare("SELECT topic_id FROM bookmark_topics WHERE owner_id = 'truncated'").first())?.topic_id, 'rust');

    const unrelated = { ...capture, text: 'A different and much longer text for the same saved post', entities: { urls: links } };
    assert.equal((await run('truncated', 'truncated-3', [unrelated])).unchanged, 1);
    assert.equal((await stored('truncated', api.postId))?.text, capture.text);
    const extra = { ...unrelated, entities: { urls: [{ url: 'https://example.com/extra' }] } };
    assert.equal((await run('truncated', 'truncated-4', [extra])).upgraded, 1);
    const final = await stored('truncated', api.postId);
    assert.equal(final?.text, capture.text);
    assert.deepEqual(JSON.parse(String(final?.entities_json)), { ...capture.entities, urls: [...links, ...extra.entities.urls] });
  });

  it('lists ids X already reported unavailable so a repeated upload does not retry them', async () => {
    await live('gone');
    await queuePendingHydration(d1, { ownerId: 'gone', runId: 'gone-1', items: ['1', '2', '3'].map((postId) => ({ postId })), now: NOW });
    await resolvePendingHydration(d1, { ownerId: 'gone', hydrated: [], unavailable: ['1', '2'], now: NOW });
    assert.deepEqual(await selectHydrationIds(d1, 'gone', ['1', '2', '3', '4'], 10, NOW + 1), ['3', '4']);
  });

  it('keeps unwound links when a later sync returns the same expanded url without them', async () => {
    const ownerId = 'unwound';
    await live(ownerId);
    const imported = row('40', { entities: { urls: [{ expanded_url: 'https://example.com/a', unwound_url: 'https://example.com/final' }] } });
    await run(ownerId, 'unwound-1', [imported]);
    await d1.batch(syncUpsertStatements(d1, ownerId, row('40', { source: 'x_api', entities: { urls: [{ expanded_url: 'https://example.com/a', url: 'https://t.co/a' }] } }), NOW + 1));
    const saved = JSON.parse(String((await stored(ownerId, '40'))?.entities_json));
    assert.equal(saved.urls[0].unwound_url, 'https://example.com/final');
    assert.equal(saved.urls[0].url, 'https://t.co/a');
    await d1.batch(syncUpsertStatements(d1, ownerId, row('40', { source: 'x_api', entities: { urls: [{ expanded_url: 'https://example.com/a', url: 'https://t.co/a' }] } }), NOW + 2));
    const again = JSON.parse(String((await stored(ownerId, '40'))?.entities_json));
    assert.equal(again.urls[0].unwound_url, 'https://example.com/final');
    await d1.batch(syncUpsertStatements(d1, ownerId, row('40', { source: 'x_api', entities: { urls: [{ expanded_url: 'https://example.com/a', unwound_url: null }] } }), NOW + 3));
    const nulled = JSON.parse(String((await stored(ownerId, '40'))?.entities_json));
    assert.equal(nulled.urls[0].unwound_url, 'https://example.com/final');
  });

  it('fills a missing author username when a later capture of the same author supplies it', async () => {
    const ownerId = 'author-fill';
    await live(ownerId);
    const sparse = row('41', { source: 'capture', authorId: '55', authorUsername: 'unknown', authorName: 'Unknown author' });
    await run(ownerId, 'author-fill-1', [sparse]);
    const named = row('41', { source: 'capture', authorId: '55', authorUsername: 'ada', authorName: 'Ada', createdAt: '2024-02-02T00:00:00.000Z', language: 'en' });
    const second = await run(ownerId, 'author-fill-2', [named]);
    assert.equal(second.upgraded, 1);
    const saved = await stored(ownerId, '41');
    assert.deepEqual([saved?.author_username, saved?.author_name, saved?.created_at, saved?.language], ['ada', 'Ada', named.createdAt, 'en']);
  });

  it('lets a lower-ranked archive fill richer fields of a stored capture in either upload order', async () => {
    const thin = row('51', { source: 'capture', text: 'short', authorId: 'handle:ada', authorUsername: 'ada' });
    const archive = row('51', { source: 'archive', text: 'The full archived text of this saved post', authorId: '42', authorUsername: 'ada', authorName: 'Ada' });
    await live('lower-second');
    await run('lower-second', 'lower-second-1', [thin]);
    assert.equal((await run('lower-second', 'lower-second-2', [archive])).upgraded, 1);
    const saved = await stored('lower-second', '51');
    assert.deepEqual([saved?.text, saved?.author_id, saved?.source], [archive.text, '42', 'capture']);

    await live('lower-first');
    await run('lower-first', 'lower-first-1', [archive]);
    await run('lower-first', 'lower-first-2', [thin]);
    const other = await stored('lower-first', '51');
    assert.deepEqual([other?.text, other?.author_id, other?.source], [archive.text, '42', 'capture']);
  });

  it('fills a missing API author username from a later capture with the same author id', async () => {
    await live('api-author');
    const api = row('71', { source: 'x_api', authorId: '55', authorUsername: 'unknown', authorName: 'Unknown author' });
    await run('api-author', 'api-author-1', [api]);
    const capture = row('71', { source: 'capture', authorId: '55', authorUsername: 'ada', authorName: 'Ada' });
    assert.equal((await run('api-author', 'api-author-2', [capture])).upgraded, 1);
    const saved = await stored('api-author', '71');
    assert.deepEqual([saved?.author_username, saved?.author_name, saved?.source], ['ada', 'Ada', 'x_api']);
  });
});
