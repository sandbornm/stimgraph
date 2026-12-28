import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { applyImportRows } from './bookmark-import-store.ts';
import { UNKNOWN_AUTHOR_ID, needsAuthorHydration, parseImportPayload, postIdFromString } from './manual-import.ts';
import { createTestD1 } from './test-d1.ts';

const BIG_ID = '1881234567890123456';

describe('post id extraction', () => {
  it('reads numeric ids and status urls from every host form', () => {
    assert.deepEqual(postIdFromString(' 1234567890123456789 '), { postId: '1234567890123456789' });
    assert.deepEqual(postIdFromString('https://x.com/ada_l/status/123?s=20'), { postId: '123', handle: 'ada_l' });
    assert.deepEqual(postIdFromString('https://twitter.com/i/web/status/456'), { postId: '456', handle: undefined });
    assert.deepEqual(postIdFromString('https://mobile.twitter.com/bob/statuses/789#x'), { postId: '789', handle: 'bob' });
    assert.equal(postIdFromString('https://example.com/status/123'), null);
    assert.equal(postIdFromString('not an id'), null);
  });
});

describe('X archive bookmarks.js', () => {
  const archive = `window.YTD.bookmarks.part0 = [
    { "bookmark": { "tweetId": "${BIG_ID}", "fullText": "Notes on #Rust compilers", "expandedUrl": "https://twitter.com/i/web/status/${BIG_ID}" } },
    { "bookmark": { "tweetId": 222, "fullText": "Short one", "expandedUrl": "https://twitter.com/ada/status/222" } },
    { "bookmark": { "fullText": "no id at all" } }
  ];`;

  it('strips the window.YTD prefix and keeps archive provenance', () => {
    const parsed = parseImportPayload(archive);
    assert.equal(parsed.format, 'archive');
    assert.equal(parsed.rows.length, 2);
    assert.equal(parsed.skipped, 1);
    assert.deepEqual(parsed.rows.map((row) => row.source), ['archive', 'archive']);
    assert.equal(parsed.rows[0].postId, BIG_ID);
    assert.deepEqual(parsed.rows[0].hashtags, ['Rust']);
    assert.equal(parsed.rows[0].authorId, UNKNOWN_AUTHOR_ID);
    assert.equal(needsAuthorHydration(parsed.rows[0]), true);
  });

  it('turns a handle found in the status url into a stable handle author id', () => {
    const row = parseImportPayload(archive).rows[1];
    assert.equal(row.authorId, 'handle:ada');
    assert.equal(row.authorUsername, 'ada');
    assert.equal(needsAuthorHydration(row), true);
  });

  it('accepts a bare json array of archive items and tolerates a bom', () => {
    const parsed = parseImportPayload('\uFEFF[{"bookmark":{"tweetId":"5","fullText":"saved text"}}]');
    assert.equal(parsed.rows[0].postId, '5');
    assert.equal(parsed.rows[0].source, 'archive');
  });

  it('reports invalid json after the prefix', () => {
    const parsed = parseImportPayload('window.YTD.bookmarks.part0 = [{oops');
    assert.equal(parsed.rows.length, 0);
    assert.match(parsed.errors[0], /not valid JSON/);
  });
});

describe('generic capture json', () => {
  it('fills author fields for duplicate captures with the same numeric author in either order', () => {
    const sparse = { id: '10', text: 'saved', author_id: '99' };
    const complete = { ...sparse, user: { username: 'ada', name: 'Ada', profile_image_url: 'https://img.example/ada.jpg' } };
    for (const input of [[sparse, complete], [complete, sparse]]) {
      const parsed = parseImportPayload(JSON.stringify(input));
      assert.equal(parsed.duplicates, 1);
      const row = parsed.rows[0];
      assert.deepEqual([row.authorId, row.authorUsername, row.authorName, row.authorProfileImageUrl],
        ['99', 'ada', 'Ada', 'https://img.example/ada.jpg']);
    }
  });

  it('keeps unsafe integer ids exact', () => {
    const parsed = parseImportPayload('[{"id": 1881234567890123456, "text": "big", "author_id": 77, "username": "ada"}]');
    assert.equal(parsed.rows[0].postId, BIG_ID);
    assert.equal(parsed.rows[0].authorId, '77');
    assert.equal(parsed.rows[0].source, 'capture');
  });

  it('joins an X API style response with its included users', () => {
    const parsed = parseImportPayload(JSON.stringify({
      data: [{ id: '10', text: 'API shaped #tag', author_id: '99', created_at: '2024-05-01T10:00:00.000Z', lang: 'en',
        entities: { hashtags: [{ tag: 'tag' }] }, public_metrics: { like_count: 3 } }],
      includes: { users: [{ id: '99', username: 'grace', name: 'Grace H', profile_image_url: 'https://img.example/a.jpg' }] },
    }));
    const row = parsed.rows[0];
    assert.equal(row.authorId, '99');
    assert.equal(row.authorUsername, 'grace');
    assert.equal(row.authorName, 'Grace H');
    assert.equal(row.createdAt, '2024-05-01T10:00:00.000Z');
    assert.deepEqual(row.metrics, { like_count: 3 });
    assert.equal(needsAuthorHydration(row), false);
  });

  it('stores normalized capture entities and extracts valid hashtags', async () => {
    const parsed = parseImportPayload(JSON.stringify([
      { id: '11', text: 'first', entities: { urls: 'https://example.com/drop', hashtags: [null, 7, { text: 'Rust' }, 'SQLite'] } },
      { id: '12', text: 'second', entities: {
        urls: [null, 7, [], 'ftp://example.com/drop', 'https://example.com/link', { expanded_url: 'https://example.com/other' }],
        mentions: ['grace', { username: 'ada', id: '5' }], cashtags: [null, 'ABC'],
        hashtags: [false, 1], annotations: [{ type: 'Other' }],
      } },
    ]));
    const d1 = createTestD1(':memory:');
    for (const name of readdirSync('drizzle').filter((entry) => entry.endsWith('.sql')).sort()) {
      await d1.exec(readFileSync('drizzle/' + name, 'utf8'));
    }
    await d1.prepare(`INSERT INTO x_sessions (id, owner_id, payload, expires_at, created_at, updated_at)
      VALUES ('session', 'owner', 'sealed', 2, 1, 1)`).run();
    const result = await applyImportRows(d1, { ownerId: 'owner', runId: 'capture', rows: parsed.rows, now: 1 });
    assert.equal(result.inserted, 2);
    const stored = await d1.prepare('SELECT entities_json FROM bookmarks WHERE owner_id = ? ORDER BY post_id')
      .bind('owner').all<{ entities_json: string }>();
    const [first, second] = stored.results.map(({ entities_json }) => JSON.parse(entities_json));
    assert.deepEqual(first, { hashtags: [{ text: 'Rust' }, { tag: 'SQLite' }] });
    assert.deepEqual(parsed.rows[0].hashtags, ['Rust', 'SQLite']);
    assert.deepEqual(second, {
      urls: [{ url: 'https://example.com/link', expanded_url: 'https://example.com/link' }, { expanded_url: 'https://example.com/other' }],
      mentions: [{ username: 'grace' }, { username: 'ada', id: '5' }],
      cashtags: [{ tag: 'ABC' }],
      annotations: [{ type: 'Other' }],
    });
  });

  it('reads graphql style extension captures', () => {
    const parsed = parseImportPayload(JSON.stringify([{
      rest_id: '31',
      legacy: { full_text: 'graphql text', created_at: 'Wed Oct 10 20:19:24 +0000 2018', user_id_str: '8', lang: 'en',
        favorite_count: 4, entities: { hashtags: [{ text: 'ml' }] } },
      core: { user_results: { result: { rest_id: '8', legacy: { screen_name: 'turing', name: 'Alan T' } } } },
    }]));
    const row = parsed.rows[0];
    assert.equal(row.postId, '31');
    assert.equal(row.authorUsername, 'turing');
    assert.equal(row.createdAt, '2018-10-10T20:19:24.000Z');
    assert.deepEqual(row.hashtags, ['ml']);
    assert.deepEqual(row.metrics, { like_count: 4 });
  });

  it('records bookmark time from capture fields', () => {
    const parsed = parseImportPayload('[{"id":"1","text":"t","username":"a","bookmarked_at":"2025-01-02T03:04:05Z"}]');
    assert.equal(parsed.rows[0].bookmarkedAt, Date.parse('2025-01-02T03:04:05Z'));
  });

  it('parses ndjson and counts bad lines without failing the file', () => {
    const parsed = parseImportPayload('{"id":"1","text":"one","username":"a"}\n{broken\n{"id":"2","text":"two","username":"b"}\n');
    assert.deepEqual(parsed.rows.map((row) => row.postId), ['1', '2']);
    assert.equal(parsed.skipped, 1);
    assert.match(parsed.errors[0], /Line 2/);
  });

  it('collapses duplicate ids and prefers the row that has an author', () => {
    const parsed = parseImportPayload('[{"id":"1","text":"thin"},{"id":"1","text":"rich","author_id":"5","username":"a"}]');
    assert.equal(parsed.rows.length, 1);
    assert.equal(parsed.duplicates, 1);
    assert.equal(parsed.rows[0].text, 'rich');
  });

  it('treats an object without text as an id to hydrate', () => {
    const parsed = parseImportPayload('[{"id":"1"},{"url":"https://x.com/a/status/2"}]');
    assert.deepEqual(parsed.idsOnly, ['1', '2']);
    assert.equal(parsed.rows.length, 0);
  });
});

describe('url and id lists', () => {
  it('parses mixed lines, commas and comments', () => {
    const parsed = parseImportPayload('# my list\nhttps://x.com/a/status/11\n22, 33\nhttps://twitter.com/b/status/11\nnope\n');
    assert.equal(parsed.format, 'ids');
    assert.deepEqual(parsed.idsOnly, ['11', '22', '33']);
    assert.equal(parsed.duplicates, 1);
    assert.equal(parsed.skipped, 1);
  });

  it('parses a json array of ids and urls as an id list', () => {
    const parsed = parseImportPayload('["https://x.com/a/status/5", 6, "7"]');
    assert.equal(parsed.format, 'ids');
    assert.deepEqual(parsed.idsOnly, ['5', '6', '7']);
  });

  it('rejects an empty import', () => {
    const parsed = parseImportPayload('  \n');
    assert.equal(parsed.rows.length + parsed.idsOnly.length, 0);
    assert.match(parsed.errors[0], /empty/);
  });

  it('keeps the bookmark time of an archive record that has no text', () => {
    const parsed = parseImportPayload('window.YTD.bookmark.part0 = [{"bookmark":{"tweetId":"1234567890123456789","bookmarkedAt":"2024-05-01T00:00:00.000Z"}}]');
    assert.deepEqual(parsed.idsOnly, ['1234567890123456789']);
    assert.deepEqual(parsed.idTimes, { '1234567890123456789': Date.parse('2024-05-01T00:00:00.000Z') });
  });

  it('keeps a textless record timestamp when a full capture of the same post is in the upload, in either order', () => {
    const textless = '{"id":"123456789","bookmarked_at":"2024-05-01T00:00:00Z"}';
    const full = '{"id":"123456789","text":"hello","username":"ada","author_id":"11"}';
    for (const items of [[textless, full], [full, textless]]) {
      const parsed = parseImportPayload('[' + items.join(',') + ']');
      assert.equal(parsed.rows.length, 1);
      assert.equal(parsed.rows[0].bookmarkedAt, Date.parse('2024-05-01T00:00:00Z'));
      assert.deepEqual(parsed.idTimes, {});
    }
  });

  it('prefers the higher-ranked source for a duplicate post whatever the upload order', () => {
    const archived = '{"bookmark":{"tweetId":"123456789","fullText":"archived words"}}';
    const captured = '{"id":"123456789","text":"captured words"}';
    for (const items of [[archived, captured], [captured, archived]]) {
      const parsed = parseImportPayload('[' + items.join(',') + ']');
      assert.equal(parsed.rows.length, 1);
      assert.equal(parsed.rows[0].source, 'capture');
      assert.equal(parsed.rows[0].text, 'captured words');
    }
  });

  it('rejects ids longer than a post id so one bad value cannot stall a hydration batch', () => {
    const parsed = parseImportPayload('123456789\n1234567890123456789012345\n0123');
    assert.deepEqual(parsed.idsOnly, ['123456789']);
    assert.equal(parsed.skipped, 2);
  });

  it('merges the richest fields of duplicate records in either order', () => {
    const archived = '{"bookmark":{"tweetId":"123456789","fullText":"the long archived text","entities":{"urls":[{"expanded_url":"https://example.com/a"}]},"username":"ada","author_id":"11"}}';
    const captured = '{"id":"123456789","text":"short"}';
    for (const items of [[archived, captured], [captured, archived]]) {
      const parsed = parseImportPayload('[' + items.join(',') + ']');
      const [merged] = parsed.rows;
      assert.equal(merged.source, 'capture');
      assert.equal(merged.text, 'the long archived text');
      assert.equal(merged.authorId, '11');
      assert.equal(merged.authorUsername, 'ada');
      assert.deepEqual(merged.entities, { urls: [{ expanded_url: 'https://example.com/a' }] });
    }
  });

  it('does not treat likes or other archive files as bookmarks', () => {
    for (const text of ['window.YTD.like.part0 = [{"like":{"tweetId":"123","fullText":"liked"}}]',
      'window.YTD.tweets.part0 = [{"tweet":{"id":"123","full_text":"mine"}}]', '[{"like":{"tweetId":"123","fullText":"liked"}}]']) {
      const parsed = parseImportPayload(text);
      assert.equal(parsed.rows.length + parsed.idsOnly.length, 0);
    }
  });

  it('applies the post id rules to status urls too', () => {
    assert.equal(postIdFromString('https://x.com/ada/status/0123'), null);
    assert.equal(postIdFromString('https://x.com/ada/status/1234567890123456789012345'), null);
    assert.equal(postIdFromString('https://x.com/ada/status/1234567890123456789')?.postId, '1234567890123456789');
  });
});

  it('unions entity links from duplicate captures in either upload order', () => {
    const left = { id: '30', text: 'saved', author_id: '99', entities: { urls: [{ expanded_url: 'https://example.com/left' }] } };
    const right = { id: '30', text: 'saved', author_id: '99', entities: { urls: [{ expanded_url: 'https://example.com/right', unwound_url: 'https://example.com/right-final' }] } };
    for (const input of [[left, right], [right, left]]) {
      const parsed = parseImportPayload(JSON.stringify(input));
      const urls = (parsed.rows[0].entities.urls as { expanded_url: string; unwound_url?: string }[]);
      assert.deepEqual(urls.map((entry) => entry.expanded_url).sort(), ['https://example.com/left', 'https://example.com/right']);
      assert.equal(urls.find((entry) => entry.expanded_url === 'https://example.com/right')?.unwound_url, 'https://example.com/right-final');
    }
  });

it('recovers later NDJSON captures when the first line is malformed and does not start with a brace', () => {
  const parsed = parseImportPayload('broken' + String.fromCharCode(10) + JSON.stringify({ id: '61', text: 'saved', author_id: '9', username: 'ada' }));
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].postId, '61');
});
