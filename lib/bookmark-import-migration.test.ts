import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ensureImportSchema, syncUpsertStatements } from './bookmark-import-store.ts';
import { createTestD1 } from './test-d1.ts';

function migrations() {
  return readdirSync('drizzle').filter((name) => name.endsWith('.sql')).sort();
}

function freshD1() {
  return createTestD1(join(mkdtempSync(join(tmpdir(), 'stimgraph-migration-')), 'test.sqlite'));
}

async function shape(d1: D1Database) {
  const entries = await d1.prepare(`SELECT type, name, tbl_name FROM sqlite_master
    WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`).all<{ type: string; name: string }>();
  const columns = await d1.prepare("SELECT name FROM pragma_table_info('bookmarks') ORDER BY cid").all<{ name: string }>();
  return JSON.stringify({ entries: entries.results.map((entry) => ({ ...entry })), columns: columns.results.map((column) => column.name) });
}

describe('bookmark import schema', () => {
  it('ensureSchema-style setup is a no-op on a database that already ran every migration', async () => {
    const d1 = freshD1();
    for (const name of migrations()) await d1.exec(readFileSync(join('drizzle', name), 'utf8'));
    const migrated = await shape(d1);
    await ensureImportSchema(d1);
    await ensureImportSchema(d1);
    assert.equal(await shape(d1), migrated);
  });

  it('creates the same shape from a legacy database as from the migrations', async () => {
    const legacy = freshD1();
    for (const name of migrations().filter((entry) => entry < '0012')) await legacy.exec(readFileSync(join('drizzle', name), 'utf8'));
    await ensureImportSchema(legacy);
    await ensureImportSchema(legacy);
    const migrated = freshD1();
    for (const name of migrations()) await migrated.exec(readFileSync(join('drizzle', name), 'utf8'));
    assert.equal(await shape(legacy), await shape(migrated));
  });

  it('migration 0012 backfills first_seen_at from the first observation', async () => {
    const d1 = freshD1();
    for (const name of migrations().filter((entry) => entry < '0012')) await d1.exec(readFileSync(join('drizzle', name), 'utf8'));
    await d1.prepare("INSERT INTO x_sessions (id, owner_id, payload, expires_at, created_at, updated_at) VALUES ('s', 'o', 'p', 9, 1, 1)").run();
    await d1.prepare(`INSERT INTO bookmarks (owner_id, post_id, author_id, author_username, author_name, text, entities_json, metrics_json, synced_at)
      VALUES ('o', '1', '1', 'a', 'A', 't', '{}', '{}', 800)`).run();
    await d1.prepare("INSERT INTO bookmark_observations (owner_id, post_id, observed_at) VALUES ('o', '1', 120)").run();
    await d1.exec(readFileSync(join('drizzle', '0012_bookmark_import.sql'), 'utf8'));
    const row = await d1.prepare("SELECT source, first_seen_at, bookmarked_at FROM bookmarks WHERE post_id = '1'").first<Record<string, unknown>>();
    assert.deepEqual({ ...row }, { source: 'x_api', first_seen_at: 120, bookmarked_at: null });
  });

  it('finishes the first_seen_at backfill when an earlier upgrade stopped after adding the column', async () => {
    const d1 = freshD1();
    for (const name of migrations().filter((entry) => entry < '0012')) await d1.exec(readFileSync(join('drizzle', name), 'utf8'));
    await d1.prepare("INSERT INTO x_sessions (id, owner_id, payload, expires_at, created_at, updated_at) VALUES ('s', 'o', 'p', 9, 1, 1)").run();
    await d1.prepare(`INSERT INTO bookmarks (owner_id, post_id, author_id, author_username, author_name, text, entities_json, metrics_json, synced_at)
      VALUES ('o', '1', '1', 'a', 'A', 't', '{}', '{}', 800)`).run();
    await d1.prepare("ALTER TABLE bookmarks ADD COLUMN source TEXT NOT NULL DEFAULT 'x_api'").run();
    await d1.prepare('ALTER TABLE bookmarks ADD COLUMN first_seen_at INTEGER').run();
    await d1.prepare('ALTER TABLE bookmarks ADD COLUMN bookmarked_at INTEGER').run();
    await ensureImportSchema(d1);
    const row = await d1.prepare("SELECT first_seen_at FROM bookmarks WHERE post_id = '1'").first<{ first_seen_at: number | null }>();
    assert.equal(row?.first_seen_at, 800);
  });

  for (const upgrade of ['migration', 'runtime schema'] as const) {
    it(`preserves preexisting archive and capture fields after a ${upgrade} upgrade`, async () => {
      const d1 = freshD1();
      for (const name of migrations().filter((entry) => entry < '0013')) await d1.exec(readFileSync(join('drizzle', name), 'utf8'));
      await d1.prepare("INSERT INTO x_sessions (id, owner_id, payload, expires_at, created_at, updated_at) VALUES ('s', 'o', 'p', 9, 1, 1)").run();
      for (const source of ['archive', 'capture', 'x_api']) {
        await d1.prepare(`INSERT INTO bookmarks (owner_id, post_id, author_id, author_username, author_name, text, entities_json, metrics_json, synced_at, source)
          VALUES ('o', ?, '1', 'a', 'A', 'Full post', '{"hashtags":[{"tag":"local"}]}', '{}', 1, ?)`).bind(source, source).run();
      }
      if (upgrade === 'migration') await d1.exec(readFileSync(join('drizzle', '0013_bookmark_field_provenance.sql'), 'utf8'));
      else await ensureImportSchema(d1);

      for (const postId of ['archive', 'capture', 'x_api']) {
        const incoming = { postId, authorId: '1', authorUsername: 'a', authorName: 'A', text: 'Short', entities: {}, metrics: {}, hashtags: [] };
        await d1.batch(syncUpsertStatements(d1, 'o', incoming, 2));
        await d1.batch(syncUpsertStatements(d1, 'o', incoming, 3));
      }
      const saved = await d1.prepare('SELECT text, entities_json FROM bookmarks ORDER BY post_id').all<{ text: string; entities_json: string }>();
      assert.deepEqual(saved.results.map((row) => [row.text, row.entities_json]), [
        ['Full post', '{"hashtags":[{"tag":"local"}]}'],
        ['Full post', '{"hashtags":[{"tag":"local"}]}'],
        ['Short', '{}'],
      ]);
    });
  }

  it('wires the schema upgrade into ensureSchema and every X write path', () => {
    const storage = readFileSync('db/storage.ts', 'utf8');
    assert.match(storage, /await ensureImportSchema\(d1\);\n  initialized = true;/);
    assert.match(storage, /syncUpsertStatements\(d1, owner\.id, bookmark, now\)/);
    const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as { entries: Array<{ tag: string }> };
    assert.equal(journal.entries.at(-1)?.tag, '0014_import_hydration_cooldowns');
  });
});
