import type { StoredBookmark } from '@/db/storage';
import type { ImportRow, ImportSource } from './manual-import.ts';

export const IMPORT_CHUNK_ROWS = 40;
const PLACEHOLDER_BATCH = 80;
const MAX_AMBIGUOUS_ATTEMPTS = 5;

export const IMPORT_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS import_runs (
    id TEXT PRIMARY KEY NOT NULL,
    owner_id TEXT NOT NULL,
    format TEXT NOT NULL,
    label TEXT,
    fingerprint TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    total INTEGER NOT NULL DEFAULT 0,
    processed INTEGER NOT NULL DEFAULT 0,
    inserted INTEGER NOT NULL DEFAULT 0,
    upgraded INTEGER NOT NULL DEFAULT 0,
    unchanged INTEGER NOT NULL DEFAULT 0,
    skipped INTEGER NOT NULL DEFAULT 0,
    pending INTEGER NOT NULL DEFAULT 0,
    hydrated INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    started_at INTEGER NOT NULL,
    finished_at INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS idx_import_runs_owner_started ON import_runs(owner_id, started_at)',
  `CREATE TABLE IF NOT EXISTS import_pending (
    owner_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    bookmarked_at INTEGER,
    run_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (owner_id, post_id)
  )`,
  'CREATE INDEX IF NOT EXISTS idx_import_pending_owner_status ON import_pending(owner_id, status)',
  `CREATE TABLE IF NOT EXISTS import_hydration_cooldowns (
    owner_id TEXT PRIMARY KEY NOT NULL,
    retry_at INTEGER NOT NULL
  )`,
];

export const BOOKMARK_IMPORT_COLUMNS = [
  { name: 'source', ddl: "ALTER TABLE bookmarks ADD COLUMN source TEXT NOT NULL DEFAULT 'x_api'" },
  { name: 'first_seen_at', ddl: 'ALTER TABLE bookmarks ADD COLUMN first_seen_at INTEGER' },
  { name: 'bookmarked_at', ddl: 'ALTER TABLE bookmarks ADD COLUMN bookmarked_at INTEGER' },
  { name: 'text_imported', ddl: 'ALTER TABLE bookmarks ADD COLUMN text_imported INTEGER' },
  { name: 'entities_imported', ddl: 'ALTER TABLE bookmarks ADD COLUMN entities_imported INTEGER' },
  { name: 'ambiguous_attempts', ddl: 'ALTER TABLE import_pending ADD COLUMN ambiguous_attempts INTEGER NOT NULL DEFAULT 0' },
] as const;

const BACKFILL_FIRST_SEEN_SQL = `UPDATE bookmarks SET first_seen_at = COALESCE(
    (SELECT observed_at FROM bookmark_observations o WHERE o.owner_id = bookmarks.owner_id AND o.post_id = bookmarks.post_id),
    synced_at)
  WHERE first_seen_at IS NULL`;

function authorRankSql(column: string) {
  return `CASE WHEN ${column} GLOB '[0-9]*' THEN 3 WHEN ${column} LIKE 'handle:%' THEN 2 ELSE 1 END`;
}

const KEEP_INCOMING_AUTHOR = `(${authorRankSql('excluded.author_id')} >= ${authorRankSql('bookmarks.author_id')})`;

const UPDATE_AUTHOR = `author_id = CASE WHEN ${KEEP_INCOMING_AUTHOR} THEN excluded.author_id ELSE bookmarks.author_id END,
      author_username = CASE WHEN ${KEEP_INCOMING_AUTHOR} AND trim(excluded.author_username) NOT IN ('', 'unknown')
        THEN excluded.author_username ELSE bookmarks.author_username END,
      author_name = CASE WHEN ${KEEP_INCOMING_AUTHOR} AND trim(excluded.author_name) NOT IN ('', 'Unknown author')
        THEN excluded.author_name ELSE bookmarks.author_name END,
      author_profile_image_url = CASE WHEN ${KEEP_INCOMING_AUTHOR}
        THEN COALESCE(excluded.author_profile_image_url, bookmarks.author_profile_image_url)
        ELSE COALESCE(bookmarks.author_profile_image_url, excluded.author_profile_image_url) END`;

const ENTITY_KEYS = { urls: 'expanded_url', mentions: 'username', hashtags: 'tag', cashtags: 'tag' } as const;
const ENTITIES_IMPORTED = "COALESCE(bookmarks.entities_imported, bookmarks.source IN ('archive', 'capture'))";

function missingEntityEntries(from: string, to: string, kind: string, field: string) {
  const key = (alias: string) => kind === 'urls'
    ? `COALESCE(NULLIF(json_extract(${alias}.value, '$.expanded_url'), ''), json_extract(${alias}.value, '$.url'))`
    : `json_extract(${alias}.value, '$.${field}')`;
  return `SELECT entry.value FROM json_each(${from}, '$.${kind}') entry
    WHERE entry.type = 'object' AND NOT EXISTS (
      SELECT 1 FROM json_each(${to}, '$.${kind}') match
      WHERE match.type = 'object' AND ${key('match')} = ${key('entry')}
    )`;
}

const ENTITY_LISTS = Object.entries(ENTITY_KEYS);
const STORED_ONLY_ENTITIES = ENTITY_LISTS.map(([kind, field]) =>
  missingEntityEntries('bookmarks.entities_json', 'excluded.entities_json', kind, field));
const RETAINED_ENTITY_FIELDS = ENTITY_LISTS.map(([kind, field]) => {
  const key = (alias: string) => kind === 'urls'
    ? `COALESCE(NULLIF(json_extract($A.value, '$.expanded_url'), ''), json_extract($A.value, '$.url'))`.replaceAll('$A', alias)
    : `json_extract($A.value, '$.$F')`.replace('$A', alias).replace('$F', field);
  return `EXISTS (SELECT 1 FROM json_each(excluded.entities_json, '$.$K') entry,
      json_each(bookmarks.entities_json, '$.$K') stored, json_each(stored.value) kept
    WHERE entry.type = 'object' AND stored.type = 'object' AND @LEFT@ = @RIGHT@
      AND (json_type(entry.value, '$.' || kept.key) IS NULL OR json_type(entry.value, '$.' || kept.key) = 'null'))`.replaceAll('$K', kind).replace('@LEFT@', key('stored')).replace('@RIGHT@', key('entry'));
});
const HAS_RETAINED_ENTITY_FIELDS = `(${RETAINED_ENTITY_FIELDS.join(' OR ')})`;

const HAS_STORED_ONLY_ENTITIES = `(${STORED_ONLY_ENTITIES.map((sql) => `EXISTS (${sql})`).join(' OR ')})`;

function mergedEntityEntries(kind: string, field: string) {
  const key = (alias: string) => kind === 'urls'
    ? `COALESCE(NULLIF(json_extract(${alias}.value, '$.expanded_url'), ''), json_extract(${alias}.value, '$.url'))`
    : `json_extract(${alias}.value, '$.${field}')`;
  const match = `(SELECT stored.value FROM json_each(bookmarks.entities_json, '$.${kind}') stored
      WHERE stored.type = 'object' AND ${key('stored')} = ${key('entry')} LIMIT 1)`;
  return `SELECT CASE WHEN ${match} IS NULL THEN entry.value ELSE json_patch(${match}, (WITH RECURSIVE cleaned(doc, n) AS (SELECT entry.value, 0 UNION ALL SELECT json_remove(doc, '$.' || (SELECT key FROM json_each(cleaned.doc) WHERE type = 'null' LIMIT 1)), n + 1 FROM cleaned WHERE EXISTS (SELECT 1 FROM json_each(cleaned.doc) WHERE type = 'null') AND n < 50) SELECT doc FROM cleaned ORDER BY n DESC LIMIT 1)) END AS value
    FROM json_each(excluded.entities_json, '$.${kind}') entry WHERE entry.type = 'object'`;
}

function updateEntities(sync = false) {
  const replace = sync ? '1' : atLeastAsLong('entities_json');
  const patches = ENTITY_LISTS.map(([kind, field], index) => `SELECT '${kind}' AS kind, json_group_array(json(value)) AS entries FROM (
      ${mergedEntityEntries(kind, field)}
      UNION ALL
      ${STORED_ONLY_ENTITIES[index]}
    ) HAVING COUNT(*) > 0`);
  const merged = `(SELECT json_patch(json_patch(bookmarks.entities_json, excluded.entities_json),
      (SELECT json_group_object(kind, json(entries)) FROM (${patches.join(' UNION ALL ')}))))`;
  return `entities_json = CASE WHEN ${ENTITIES_IMPORTED} THEN ${merged}
        WHEN ${replace} THEN excluded.entities_json ELSE bookmarks.entities_json END,
      entities_imported = CASE WHEN ${ENTITIES_IMPORTED} AND (${HAS_STORED_ONLY_ENTITIES}
          OR ${HAS_RETAINED_ENTITY_FIELDS} OR EXISTS (SELECT 1 FROM json_each(bookmarks.entities_json) kept WHERE kept.key NOT IN ('urls', 'mentions', 'hashtags', 'cashtags') AND (json_type(excluded.entities_json, '$.' || kept.key) IS NULL OR json_type(excluded.entities_json, '$.' || kept.key) = 'null'))) THEN 1
        WHEN ${ENTITIES_IMPORTED} OR ${replace} THEN excluded.entities_imported ELSE bookmarks.entities_imported END`;
}
const IMPROVES = `${authorRankSql('excluded.author_id')} > ${authorRankSql('bookmarks.author_id')}
  OR length(excluded.text) > length(bookmarks.text)
  OR length(excluded.entities_json) > length(bookmarks.entities_json)
  OR (${ENTITIES_IMPORTED} AND (${ENTITY_LISTS.map(([kind, field]) =>
    `EXISTS (${missingEntityEntries('excluded.entities_json', 'bookmarks.entities_json', kind, field)})`).join(' OR ')}))
  OR length(excluded.metrics_json) > length(bookmarks.metrics_json)
  OR (excluded.author_id = bookmarks.author_id AND (
    (trim(bookmarks.author_username) IN ('', 'unknown') AND trim(excluded.author_username) NOT IN ('', 'unknown'))
    OR (trim(bookmarks.author_name) IN ('', 'Unknown author') AND trim(excluded.author_name) NOT IN ('', 'Unknown author'))
    OR (bookmarks.created_at IS NULL AND excluded.created_at IS NOT NULL)
    OR (bookmarks.language IS NULL AND excluded.language IS NOT NULL)))`;

function atLeastAsLong(column: string) {
  return `(length(excluded.${column}) >= length(bookmarks.${column}))`;
}

function updateImportedField(column: string, flag: string, sync = false) {
  const imported = `COALESCE(bookmarks.${flag}, bookmarks.source IN ('archive', 'capture'))`;
  const replace = sync ? `(NOT ${imported} OR ${atLeastAsLong(column)})` : atLeastAsLong(column);
  return `${column} = CASE WHEN ${replace} THEN excluded.${column} ELSE bookmarks.${column} END,
      ${flag} = CASE WHEN ${replace} THEN excluded.${flag} ELSE ${imported} END`;
}

function rankSql(column: string) {
  return `CASE ${column} WHEN 'x_api' THEN 3 WHEN 'capture' THEN 2 ELSE 1 END`;
}

export async function ensureImportSchema(d1: D1Database) {
  await d1.batch(IMPORT_SCHEMA_STATEMENTS.map((sql) => d1.prepare(sql)));
  for (const column of BOOKMARK_IMPORT_COLUMNS) {
    try {
      await d1.prepare(column.ddl).run();
    } catch (error) {
      if (!/duplicate column/i.test(String(error))) throw error;
    }
  }
  const unfilled = await d1.prepare('SELECT 1 AS found FROM bookmarks WHERE first_seen_at IS NULL LIMIT 1').first();
  if (unfilled) await d1.prepare(BACKFILL_FIRST_SEEN_SQL).run();
}

export function hashtagTopicId(label: string) {
  return label.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 72);
}

export type ImportCounts = { inserted: number; upgraded: number; unchanged: number };

export type ImportRunSnapshot = ImportCounts & {
  id: string;
  format: string;
  label: string | null;
  status: string;
  total: number;
  processed: number;
  skipped: number;
  pending: number;
  hydrated: number;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
};

export async function startImportRun(d1: D1Database, input: {
  id: string; ownerId: string; format: string; label: string | null; total: number; skipped: number; now: number;
  fingerprint?: string | null;
}) {
  await d1.prepare(`INSERT INTO import_runs (id, owner_id, format, label, fingerprint, status, total, skipped, started_at)
    VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)`)
    .bind(input.id, input.ownerId, input.format, input.label, input.fingerprint ?? null, input.total, input.skipped, input.now).run();
}

export async function loadImportRun(d1: D1Database, ownerId: string, runId: string) {
  return d1.prepare('SELECT id, status, processed, fingerprint, inserted, upgraded, unchanged, skipped, hydrated FROM import_runs WHERE owner_id = ? AND id = ?')
    .bind(ownerId, runId).first<ImportCounts & { id: string; status: string; processed: number; skipped: number; hydrated: number; fingerprint: string | null }>();
}

export async function reopenImportRun(d1: D1Database, ownerId: string, runId: string) {
  await d1.prepare("UPDATE import_runs SET status = 'running', error = NULL, finished_at = NULL WHERE owner_id = ? AND id = ?")
    .bind(ownerId, runId).run();
}

export async function finishImportRun(d1: D1Database, input: {
  id: string; ownerId: string; status: 'complete' | 'failed'; error?: string; pending: number; hydrated: number; now: number;
}) {
  await d1.prepare(`UPDATE import_runs SET status = ?, error = ?, pending = ?, hydrated = ?, finished_at = ?
    WHERE owner_id = ? AND id = ?`)
    .bind(input.status, input.error ?? null, input.pending, input.hydrated, input.now, input.ownerId, input.id).run();
}

export async function existingSources(d1: D1Database, ownerId: string, postIds: string[]) {
  const found = new Map<string, ImportSource>();
  for (let index = 0; index < postIds.length; index += PLACEHOLDER_BATCH) {
    const slice = postIds.slice(index, index + PLACEHOLDER_BATCH);
    const result = await d1.prepare(
      `SELECT post_id, source FROM bookmarks WHERE owner_id = ? AND post_id IN (${slice.map(() => '?').join(',')})`,
    ).bind(ownerId, ...slice).all<{ post_id: string; source: ImportSource }>();
    for (const row of result.results) found.set(row.post_id, row.source);
  }
  return found;
}

const NOT_STORED_FROM_API = `NOT EXISTS (SELECT 1 FROM bookmarks b
  WHERE b.owner_id = p.owner_id AND b.post_id = p.post_id AND b.source = 'x_api')`;

const RANK_ORDER: Record<ImportSource, number> = { archive: 1, capture: 2, x_api: 3 };

function unionEntities(stored: Record<string, unknown>, incoming: Record<string, unknown>) {
  let changed = false;
  for (const [kind, field] of Object.entries(ENTITY_KEYS)) {
    const additions = incoming[kind];
    if (!Array.isArray(additions)) continue;
    const current = stored[kind];
    const items = Array.isArray(current) ? [...current] : [];
    const keyOf = (item: unknown) => {
      if (!item || typeof item !== 'object') return undefined;
      const entity = item as Record<string, unknown>;
      const key = entity[field] || (kind === 'urls' ? entity.url : undefined);
      return typeof key === 'string' && key ? key : undefined;
    };
    const seen = new Set(items.map(keyOf));
    for (const item of additions) {
      const key = keyOf(item);
      if (!key || seen.has(key)) continue;
      items.push(item);
      seen.add(key);
    }
    if (items.length > (Array.isArray(current) ? current.length : 0)) {
      stored[kind] = items;
      changed = true;
    }
  }
  return changed ? JSON.stringify(stored) : null;
}

async function fillApiRow(d1: D1Database, ownerId: string, row: ImportRow) {
  const stored = await d1.prepare("SELECT text, entities_json, metrics_json, author_id, author_username, author_name FROM bookmarks WHERE owner_id = ? AND post_id = ? AND source = 'x_api'")
    .bind(ownerId, row.postId).first<{ text: string; entities_json: string; metrics_json: string; author_id: string; author_username: string; author_name: string }>();
  if (!stored) return null;
  const incoming = row.text.trim();
  const prefix = stored.text.trim();
  const shortened = prefix.replace(/(?:…|\.\.\.)$/, '').trimEnd();
  const extendsPrefix = (value: string) => value.length > 0 && incoming.length > value.length && incoming.startsWith(value);
  const text = incoming !== prefix && (extendsPrefix(prefix) || extendsPrefix(shortened)) ? row.text : null;
  const entities = unionEntities(JSON.parse(stored.entities_json), row.entities);
  const metrics = Object.keys(row.metrics).length && !Object.keys(JSON.parse(stored.metrics_json)).length
    ? JSON.stringify(row.metrics) : null;
  const sameAuthor = stored.author_id === row.authorId;
  const username = sameAuthor && ['', 'unknown'].includes(stored.author_username.trim()) && !['', 'unknown'].includes(row.authorUsername.trim())
    ? row.authorUsername : null;
  const name = sameAuthor && ['', 'Unknown author'].includes(stored.author_name.trim()) && !['', 'Unknown author'].includes(row.authorName.trim())
    ? row.authorName : null;
  if (text === null && entities === null && metrics === null && username === null && name === null) return null;
  return d1.prepare(`UPDATE bookmarks SET text = COALESCE(?, text),
    text_imported = CASE WHEN ? THEN 1 ELSE text_imported END,
    entities_json = COALESCE(?, entities_json),
    entities_imported = CASE WHEN ? THEN 1 ELSE entities_imported END,
    metrics_json = COALESCE(?, metrics_json), author_username = COALESCE(?, author_username),
    author_name = COALESCE(?, author_name), bookmarked_at = COALESCE(bookmarked_at, ?)
    WHERE owner_id = ? AND post_id = ? AND source = 'x_api'`)
    .bind(text, Number(text !== null), entities, Number(entities !== null), metrics, username, name, row.bookmarkedAt ?? null, ownerId, row.postId);
}

async function improvesStored(d1: D1Database, ownerId: string, row: ImportRow) {
  return Boolean(await d1.prepare(`SELECT 1
    FROM (SELECT ? AS author_id, ? AS text, ? AS entities_json, ? AS metrics_json,
      ? AS author_username, ? AS author_name, ? AS created_at, ? AS language) AS excluded, bookmarks
    WHERE bookmarks.owner_id = ? AND bookmarks.post_id = ? AND (${IMPROVES})`)
    .bind(row.authorId, row.text, JSON.stringify(row.entities), JSON.stringify(row.metrics),
      row.authorUsername, row.authorName, row.createdAt ?? null, row.language ?? null, ownerId, row.postId).first());
}

export async function applyImportRows(d1: D1Database, input: {
  ownerId: string; runId: string; rows: ImportRow[]; startIndex?: number; now: number; trackCursor?: boolean;
}): Promise<ImportCounts & { processed: number }> {
  const counts: ImportCounts = { inserted: 0, upgraded: 0, unchanged: 0 };
  let processed = input.startIndex ?? 0;
  for (let offset = processed; offset < input.rows.length; offset += IMPORT_CHUNK_ROWS) {
    const chunk = input.rows.slice(offset, offset + IMPORT_CHUNK_ROWS);
    const existing = await existingSources(d1, input.ownerId, chunk.map((row) => row.postId));
    const statements: D1PreparedStatement[] = [];
    const chunkCounts: ImportCounts = { inserted: 0, upgraded: 0, unchanged: 0 };
    for (const row of chunk) {
      const current = existing.get(row.postId);
      const writes = current === undefined || RANK_ORDER[row.source] > RANK_ORDER[current]
        || (current !== 'x_api' && current !== row.source && RANK_ORDER[row.source] < RANK_ORDER[current] && await improvesStored(d1, input.ownerId, row))
        || (current === row.source && await d1.prepare(`SELECT 1
          FROM (SELECT ? AS author_id, ? AS text, ? AS entities_json, ? AS metrics_json,
            ? AS author_username, ? AS author_name, ? AS created_at, ? AS language) AS excluded, bookmarks
          WHERE bookmarks.owner_id = ? AND bookmarks.post_id = ? AND (${IMPROVES})`)
          .bind(row.authorId, row.text, JSON.stringify(row.entities), JSON.stringify(row.metrics),
            row.authorUsername, row.authorName, row.createdAt ?? null, row.language ?? null, input.ownerId, row.postId).first());
      const fill = current === 'x_api' && row.source !== 'x_api' ? await fillApiRow(d1, input.ownerId, row) : null;
      if (current === undefined) chunkCounts.inserted += 1;
      else if (writes || fill) chunkCounts.upgraded += 1;
      else chunkCounts.unchanged += 1;
      if (writes || fill) {
        statements.push(fill ?? upsertStatement(d1, input.ownerId, row, input.now));
        for (const hashtag of row.hashtags) {
          const topic = hashtagTopicId(hashtag);
          if (!topic) continue;
          statements.push(
            d1.prepare(`INSERT INTO topics (owner_id, id, label, source, created_at) VALUES (?, ?, ?, 'hashtag', ?)
              ON CONFLICT(owner_id, id) DO UPDATE SET label = excluded.label`).bind(input.ownerId, topic, hashtag, input.now),
            d1.prepare(`INSERT INTO bookmark_topics (owner_id, post_id, topic_id, confidence, evidence, source)
              VALUES (?, ?, ?, 100, ?, 'hashtag')
              ON CONFLICT(owner_id, post_id, topic_id) DO UPDATE SET evidence = excluded.evidence`)
              .bind(input.ownerId, row.postId, topic, '#' + hashtag),
          );
        }
      } else if (row.bookmarkedAt !== undefined) {
        statements.push(d1.prepare(`UPDATE bookmarks SET bookmarked_at = ?
          WHERE owner_id = ? AND post_id = ? AND bookmarked_at IS NULL`).bind(row.bookmarkedAt, input.ownerId, row.postId));
      }
    }
    processed = offset + chunk.length;
    counts.inserted += chunkCounts.inserted;
    counts.upgraded += chunkCounts.upgraded;
    counts.unchanged += chunkCounts.unchanged;
    statements.push(d1.prepare(`UPDATE import_runs SET processed = MAX(processed, ?), inserted = inserted + ?, upgraded = upgraded + ?, unchanged = unchanged + ?
      WHERE owner_id = ? AND id = ?`).bind(input.trackCursor === false ? 0 : processed, chunkCounts.inserted, chunkCounts.upgraded, chunkCounts.unchanged, input.ownerId, input.runId));
    await d1.batch(statements);
  }
  return { ...counts, processed };
}

function upsertStatement(d1: D1Database, ownerId: string, row: ImportRow, now: number) {
  const imported = row.source === 'x_api' ? 0 : 1;
  return d1.prepare(`INSERT INTO bookmarks (
      owner_id, post_id, author_id, author_username, author_name, author_profile_image_url, text, created_at, language,
      entities_json, metrics_json, synced_at, source, first_seen_at, text_imported, entities_imported, bookmarked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
      COALESCE(?, (SELECT p.bookmarked_at FROM import_pending p WHERE p.owner_id = ? AND p.post_id = ?)))
    ON CONFLICT(owner_id, post_id) DO UPDATE SET
      ${UPDATE_AUTHOR},
      ${updateImportedField('text', 'text_imported')},
      created_at = COALESCE(excluded.created_at, bookmarks.created_at),
      language = COALESCE(excluded.language, bookmarks.language),
      ${updateEntities()},
      metrics_json = CASE WHEN ${atLeastAsLong('metrics_json')} THEN excluded.metrics_json ELSE bookmarks.metrics_json END,
      synced_at = excluded.synced_at,
      source = CASE WHEN ${rankSql('excluded.source')} >= ${rankSql('bookmarks.source')} THEN excluded.source ELSE bookmarks.source END,
      bookmarked_at = COALESCE(bookmarks.bookmarked_at, excluded.bookmarked_at)
    WHERE ${rankSql('excluded.source')} > ${rankSql('bookmarks.source')} OR (${IMPROVES})`).bind(
    ownerId, row.postId, row.authorId, row.authorUsername, row.authorName, row.authorProfileImageUrl ?? null, row.text,
    row.createdAt ?? null, row.language ?? null, JSON.stringify(row.entities), JSON.stringify(row.metrics), now,
    row.source, now, imported, imported, row.bookmarkedAt ?? null, ownerId, row.postId,
  );
}

export function syncUpsertStatements(d1: D1Database, ownerId: string, bookmark: StoredBookmark, now: number) {
  return [
    d1.prepare(`INSERT INTO bookmarks (
      owner_id, post_id, author_id, author_username, author_name, author_profile_image_url, text, created_at, language,
      entities_json, metrics_json, synced_at, source, first_seen_at, text_imported, entities_imported
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'x_api', ?, 0, 0)
    ON CONFLICT(owner_id, post_id) DO UPDATE SET
      ${UPDATE_AUTHOR},
      ${updateImportedField('text', 'text_imported', true)},
      created_at = COALESCE(excluded.created_at, bookmarks.created_at),
      language = COALESCE(excluded.language, bookmarks.language),
      ${updateEntities(true)},
      metrics_json = CASE WHEN excluded.metrics_json <> '{}' THEN excluded.metrics_json ELSE bookmarks.metrics_json END,
      synced_at = excluded.synced_at,
      source = 'x_api'`).bind(
      ownerId, bookmark.postId, bookmark.authorId, bookmark.authorUsername, bookmark.authorName, bookmark.authorProfileImageUrl ?? null,
      bookmark.text, bookmark.createdAt ?? null, bookmark.language ?? null, JSON.stringify(bookmark.entities), JSON.stringify(bookmark.metrics), now, now,
    ),
    d1.prepare(`INSERT OR IGNORE INTO bookmark_observations
      (owner_id, post_id, observed_at) VALUES (?, ?, ?)`).bind(ownerId, bookmark.postId, now),
  ];
}

export async function queuePendingHydration(d1: D1Database, input: {
  ownerId: string; runId: string; items: Array<{ postId: string; bookmarkedAt?: number }>; now: number;
}) {
  for (let index = 0; index < input.items.length; index += IMPORT_CHUNK_ROWS) {
    const statements = input.items.slice(index, index + IMPORT_CHUNK_ROWS).map((item) => d1.prepare(
      `INSERT INTO import_pending (owner_id, post_id, status, bookmarked_at, run_id, created_at, updated_at)
      SELECT ?, ?, 'pending', ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM bookmarks WHERE owner_id = ? AND post_id = ? AND source = 'x_api')
      ON CONFLICT(owner_id, post_id) DO UPDATE SET bookmarked_at = COALESCE(import_pending.bookmarked_at, excluded.bookmarked_at)`,
    ).bind(input.ownerId, item.postId, item.bookmarkedAt ?? null, input.runId, input.now, input.now, input.ownerId, item.postId));
    if (statements.length) await d1.batch(statements);
  }
}

export function settlePendingStatements(d1: D1Database, ownerId: string, postId: string) {
  return [
    d1.prepare(`UPDATE bookmarks SET bookmarked_at = (SELECT p.bookmarked_at FROM import_pending p
      WHERE p.owner_id = bookmarks.owner_id AND p.post_id = bookmarks.post_id)
      WHERE owner_id = ? AND post_id = ? AND bookmarked_at IS NULL`).bind(ownerId, postId),
    d1.prepare('DELETE FROM import_pending WHERE owner_id = ? AND post_id = ?').bind(ownerId, postId),
  ];
}

export async function applyBookmarkTimes(d1: D1Database, ownerId: string, times: Record<string, number>) {
  const entries = Object.entries(times);
  for (let index = 0; index < entries.length; index += IMPORT_CHUNK_ROWS) {
    await d1.batch(entries.slice(index, index + IMPORT_CHUNK_ROWS).map(([postId, bookmarkedAt]) => d1.prepare(
      'UPDATE bookmarks SET bookmarked_at = ? WHERE owner_id = ? AND post_id = ? AND bookmarked_at IS NULL',
    ).bind(bookmarkedAt, ownerId, postId)));
  }
}

export async function resolvePendingHydration(d1: D1Database, input: {
  ownerId: string; hydrated: string[]; unavailable: string[]; ambiguous?: string[]; deferred?: string[]; now: number;
}) {
  const statements: D1PreparedStatement[] = [];
  for (const postId of input.hydrated) statements.push(...settlePendingStatements(d1, input.ownerId, postId));
  for (const postId of input.unavailable) {
    statements.push(d1.prepare(`UPDATE import_pending SET status = 'unavailable', attempts = attempts + 1,
      last_error = 'not returned by X', updated_at = ? WHERE owner_id = ? AND post_id = ?`).bind(input.now, input.ownerId, postId));
  }
  for (const postId of input.ambiguous ?? []) {
    statements.push(d1.prepare(`UPDATE import_pending SET attempts = attempts + 1, ambiguous_attempts = ambiguous_attempts + 1,
      last_error = 'no result from X',
      status = CASE WHEN ambiguous_attempts + 1 >= ${MAX_AMBIGUOUS_ATTEMPTS} THEN 'unavailable' ELSE status END, updated_at = ?
      WHERE owner_id = ? AND post_id = ?`).bind(input.now, input.ownerId, postId));
  }
  for (const postId of input.deferred ?? []) {
    statements.push(d1.prepare(`UPDATE import_pending SET attempts = attempts + 1, last_error = 'retry later', updated_at = ?
      WHERE owner_id = ? AND post_id = ?`).bind(input.now, input.ownerId, postId));
  }
  statements.push(d1.prepare("DELETE FROM import_pending WHERE owner_id = ? AND post_id IN (SELECT post_id FROM bookmarks WHERE owner_id = ? AND source = 'x_api')")
    .bind(input.ownerId, input.ownerId));
  for (let index = 0; index < statements.length; index += IMPORT_CHUNK_ROWS) {
    await d1.batch(statements.slice(index, index + IMPORT_CHUNK_ROWS));
  }
}

export async function existingForSync(d1: D1Database, ownerId: string, postIds: string[]) {
  const found = new Set<string>();
  const needsObservation = new Set<string>();
  for (let index = 0; index < postIds.length; index += PLACEHOLDER_BATCH) {
    const slice = postIds.slice(index, index + PLACEHOLDER_BATCH);
    const result = await d1.prepare(
      `SELECT b.post_id, b.source, EXISTS (SELECT 1 FROM bookmark_observations o
        WHERE o.owner_id = b.owner_id AND o.post_id = b.post_id) AS observed
      FROM bookmarks b WHERE b.owner_id = ? AND b.post_id IN (${slice.map(() => '?').join(',')})`,
    ).bind(ownerId, ...slice).all<{ post_id: string; source: string; observed: number }>();
    for (const row of result.results) {
      found.add(row.post_id);
      if (row.source !== 'x_api' || !row.observed) needsObservation.add(row.post_id);
    }
  }
  return { found, needsObservation };
}

export async function countPendingAmong(d1: D1Database, ownerId: string, postIds: string[]) {
  let total = 0;
  for (let index = 0; index < postIds.length; index += PLACEHOLDER_BATCH) {
    const slice = postIds.slice(index, index + PLACEHOLDER_BATCH);
    const result = await d1.prepare(
      `SELECT COUNT(*) AS n FROM import_pending WHERE owner_id = ? AND status = 'pending' AND post_id IN (${slice.map(() => '?').join(',')})`,
    ).bind(ownerId, ...slice).first<{ n: number }>();
    total += Number(result?.n ?? 0);
  }
  return total;
}

async function pendingHydrationBatch(d1: D1Database, ownerId: string, limit: number, requestedAt = Number.MAX_SAFE_INTEGER) {
  const result = await d1.prepare(`SELECT p.post_id, p.attempts FROM import_pending p WHERE p.owner_id = ? AND p.status = 'pending'
    AND ${NOT_STORED_FROM_API} AND (p.attempts = 0 OR p.updated_at < ?)
    ORDER BY p.attempts ASC, p.created_at ASC, p.post_id ASC LIMIT ?`).bind(ownerId, requestedAt, limit).all<{ post_id: string; attempts: number }>();
  return result.results;
}

export async function listPendingHydration(d1: D1Database, ownerId: string, limit: number) {
  return (await pendingHydrationBatch(d1, ownerId, limit)).map((row) => row.post_id);
}

export async function selectHydrationIds(d1: D1Database, ownerId: string, postIds: string[], limit: number, requestedAt: number) {
  const carried = await pendingHydrationBatch(d1, ownerId, limit, requestedAt);
  const unattempted = carried.filter((row) => row.attempts === 0).map((row) => row.post_id);
  if (unattempted.length === limit) return unattempted;

  const fresh: string[] = [];
  const distinct = [...new Set(postIds)];
  for (let index = 0; index < distinct.length && unattempted.length + fresh.length < limit; index += PLACEHOLDER_BATCH) {
    const slice = distinct.slice(index, index + PLACEHOLDER_BATCH);
    const queued = await d1.prepare(`SELECT post_id FROM import_pending WHERE owner_id = ?
      AND post_id IN (${slice.map(() => '?').join(',')})`).bind(ownerId, ...slice).all<{ post_id: string }>();
    const queuedIds = new Set(queued.results.map((row) => row.post_id));
    fresh.push(...slice.filter((postId) => !queuedIds.has(postId)));
  }
  return [...unattempted, ...fresh, ...carried.filter((row) => row.attempts > 0).map((row) => row.post_id)].slice(0, limit);
}

export async function listImportRuns(d1: D1Database, ownerId: string, limit = 10): Promise<ImportRunSnapshot[]> {
  const result = await d1.prepare(`SELECT id, format, label, status, total, processed, inserted, upgraded, unchanged, skipped,
    pending, hydrated, error, started_at AS startedAt, finished_at AS finishedAt
    FROM import_runs WHERE owner_id = ? ORDER BY started_at DESC, id DESC LIMIT ?`).bind(ownerId, limit).all<ImportRunSnapshot>();
  return result.results;
}

export type BookmarkCoverage = {
  totalStored: number;
  fromApi: number;
  fromImport: number;
  fromArchive: number;
  fromCapture: number;
  pendingHydration: number;
  unavailable: number;
  xWindowLimit: number;
  beyondXWindow: number;
  oldestPostAt: string | null;
  newestPostAt: string | null;
};

export async function readBookmarkCoverage(d1: D1Database, ownerId: string, xWindowLimit: number): Promise<BookmarkCoverage> {
  const counts = await d1.prepare(`SELECT COUNT(*) AS total,
    COALESCE(SUM(source = 'x_api'), 0) AS api, COALESCE(SUM(source = 'archive'), 0) AS archive,
    COALESCE(SUM(source = 'capture'), 0) AS capture, MIN(created_at) AS oldest, MAX(created_at) AS newest
    FROM bookmarks WHERE owner_id = ?`).bind(ownerId)
    .first<{ total: number; api: number; archive: number; capture: number; oldest: string | null; newest: string | null }>();
  const pending = await d1.prepare(`SELECT COALESCE(SUM(p.status = 'pending'), 0) AS pending,
    COALESCE(SUM(p.status = 'unavailable'), 0) AS unavailable FROM import_pending p WHERE p.owner_id = ?
    AND ${NOT_STORED_FROM_API}`).bind(ownerId)
    .first<{ pending: number; unavailable: number }>();
  const total = Number(counts?.total ?? 0);
  const archive = Number(counts?.archive ?? 0);
  const capture = Number(counts?.capture ?? 0);
  return {
    totalStored: total,
    fromApi: Number(counts?.api ?? 0),
    fromImport: archive + capture,
    fromArchive: archive,
    fromCapture: capture,
    pendingHydration: Number(pending?.pending ?? 0),
    unavailable: Number(pending?.unavailable ?? 0),
    xWindowLimit,
    beyondXWindow: Math.max(0, total - xWindowLimit),
    oldestPostAt: counts?.oldest ?? null,
    newestPostAt: counts?.newest ?? null,
  };
}
