import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { visibleBookmarksSql, visibleBookmarkTopicsSql } from '../db/agent-bookmark-queries.ts';

test('topic rows follow the same owner and cutoff as visible bookmarks', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE bookmarks (
        owner_id TEXT, post_id TEXT, author_username TEXT, author_name TEXT,
        text TEXT, created_at TEXT, synced_at INTEGER, PRIMARY KEY (owner_id, post_id)
      );
      CREATE TABLE topics (
        owner_id TEXT, id TEXT, label TEXT, PRIMARY KEY (owner_id, id)
      );
      CREATE TABLE bookmark_topics (
        owner_id TEXT, post_id TEXT, topic_id TEXT, confidence INTEGER,
        PRIMARY KEY (owner_id, post_id, topic_id)
      );
      INSERT INTO bookmarks VALUES
        ('me','c','author','Author','third','2026-11-28',1),
        ('me','b','author','Author','second','2026-11-28',1),
        ('me','a','author','Author','first','2026-11-28',1),
        ('other','a','author','Author','private','2026-11-29',2);
      INSERT INTO topics VALUES
        ('me','x','First'), ('me','y','Second'), ('other','x','Private');
      INSERT INTO bookmark_topics VALUES
        ('me','a','x',60), ('me','a','y',90), ('me','b','x',70),
        ('me','c','y',100), ('other','a','x',100);
    `);
    const bookmarks = db.prepare(visibleBookmarksSql).all('me', 2);
    const topics = db.prepare(visibleBookmarkTopicsSql).all('me', 'me', 2);
    assert.deepEqual(bookmarks.map((row) => row.post_id), ['a', 'b']);
    assert.deepEqual(topics.map((row) => [row.post_id, row.topic_id, row.label]), [
      ['a', 'y', 'Second'],
      ['b', 'x', 'First'],
      ['a', 'x', 'First'],
    ]);
  } finally {
    db.close();
  }
});
