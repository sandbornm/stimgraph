import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { graphAuthors, graphAuthorAffinities } from '../db/graph-authors.ts';

test('graph affinity uses visible people, distinct topics and the active owner in both scopes', () => {
  const db = new DatabaseSync(':memory:');
  try {
    for (const migration of ['0000_amusing_the_spike.sql', '0001_concept_trajectories.sql']) {
      db.exec(readFileSync(new URL('../drizzle/' + migration, import.meta.url), 'utf8'));
    }
    const insert = db.prepare(`INSERT INTO bookmarks
      (owner_id, post_id, author_id, author_username, author_name, text, entities_json, metrics_json, synced_at)
      VALUES (?, ?, ?, ?, ?, '', '{}', '{}', ?)`);
    const tag = db.prepare("INSERT INTO bookmark_topics (owner_id, post_id, topic_id, confidence, evidence, source) VALUES (?, ?, ?, 100, '', '')");
    function bookmark(owner: string, post: string, author: string, topics: string[], name = author, synced = 1) {
      insert.run(owner, post, author, name, name, synced);
      for (const topic of topics) tag.run(owner, post, topic);
    }
    for (let i = 0; i < 150; i++) {
      const author = String(i).padStart(3, '0');
      bookmark('one', author, author, ['shared']);
    }
    bookmark('one', 'new', '000', ['shared', 'second'], 'new handle', 2);
    bookmark('one', 'extra', '001', ['shared', 'second']);
    bookmark('one', 'follow', 'zz', ['shared', 'second']);
    bookmark('one', 'hidden', 'zzz', ['shared', 'second']);
    bookmark('other', 'new', '000', ['private'], 'other name', 3);
    bookmark('other', 'extra', '001', ['private']);
    const follow = db.prepare("INSERT INTO follows (owner_id, user_id, username, name, synced_at) VALUES (?, ?, 'same', '', 1)");
    for (let i = 0; i < 79; i++) follow.run('one', 'aa' + i);
    follow.run('one', 'zz');
    follow.run('one', 'zzwide');
    bookmark('one', 'wide', 'zzwide', ['shared', 'second']);
    follow.run('other', 'zzz');

    for (const [authors, follows, affinities] of [[90, 80, 160], [140, 140, 280]]) {
      const nodes = db.prepare(graphAuthors).all('one', authors, 'one');
      assert.equal(nodes.length, authors);
      assert.deepEqual(nodes.map(row => row.author_id), Array.from({ length: authors }, (_, i) => String(i).padStart(3, '0')));
      assert.equal(nodes[0].bookmark_count, 2);
      assert.equal(nodes[0].author_username, 'new handle');
      const edges = db.prepare(graphAuthorAffinities).all('one', authors, 'one', follows, 'one', affinities);
      assert.equal(edges.length, affinities);
      const visible = new Set([...nodes.map(row => row.author_id), 'zz']);
      if (follows === 140) visible.add('zzwide');
      assert.ok(edges.every(edge => visible.has(edge.first_author_id) && visible.has(edge.second_author_id)));
      const weightedPairs = edges.filter(edge => edge.shared_topics > 1);
      assert.ok(weightedPairs.every(edge => edge.shared_topics === 2));
      assert.deepEqual(weightedPairs.map(edge => [edge.first_author_id, edge.second_author_id]), follows === 80
        ? [['000', '001'], ['000', 'zz'], ['001', 'zz']]
        : [['000', '001'], ['000', 'zz'], ['000', 'zzwide'], ['001', 'zz'], ['001', 'zzwide'], ['zz', 'zzwide']]);
    }
  } finally {
    db.close();
  }
});
