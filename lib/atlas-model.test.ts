import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCreatorDirectory,
  buildTopicAtlas,
  conceptMapToMarkdown,
  conceptMapToSvg,
  extractConceptMap,
  type AtlasNode,
} from './atlas-model.ts';
import type { GraphEdge } from './graph-model.ts';

const nodes: AtlasNode[] = [
  { id: 'person:self', label: 'You', kind: 'person', size: 10, color: '#fff', note: 'You', evidence: 'You', self: true },
  { id: 'topic:interfaces', label: 'Generative interfaces', kind: 'topic', size: 14, color: '#9cd4be', note: 'Spatial tools', evidence: '2 bookmarks' },
  { id: 'topic:agents', label: 'Agent ecologies', kind: 'topic', size: 12, color: '#7ee0ff', note: 'Multi-agent coordination', evidence: '2 bookmarks' },
  { id: 'person:mira', label: 'Mira Chen · @mirafields', kind: 'person', size: 8, color: '#fff', note: 'Author', evidence: '1 bookmark', followed: true },
  { id: 'person:jules', label: 'Jules Soto · @softprotocol', kind: 'person', size: 8, color: '#fff', note: 'Author', evidence: '1 bookmark' },
  { id: 'bookmark:1', label: 'Interfaces that bloom', kind: 'source', size: 4, color: '#666', note: 'Full saved post about spatial interfaces and agents.', evidence: 'Saved from @mirafields' },
  { id: 'bookmark:2', label: 'Agent handoff atlas', kind: 'source', size: 4, color: '#666', note: 'How agents pass state across interfaces.', evidence: 'Saved from @softprotocol' },
  { id: 'scout:99', label: 'Prompt rooms <beta>', kind: 'scout', size: 5, color: '#7ee0ff', note: 'Suggested thread', evidence: 'Scouted · Generative interfaces · 88%', url: 'https://x.com/newvoice/status/99' },
];

const edges: GraphEdge[] = [
  { from: 'bookmark:1', to: 'person:mira', weight: 0.4, kind: 'evidence' },
  { from: 'bookmark:1', to: 'topic:interfaces', weight: 0.6, kind: 'evidence' },
  { from: 'bookmark:1', to: 'topic:agents', weight: 0.6, kind: 'evidence' },
  { from: 'bookmark:2', to: 'person:jules', weight: 0.4, kind: 'evidence' },
  { from: 'bookmark:2', to: 'topic:interfaces', weight: 0.6, kind: 'evidence' },
  { from: 'bookmark:2', to: 'topic:agents', weight: 0.6, kind: 'evidence' },
  { from: 'person:mira', to: 'person:jules', weight: 0.5, kind: 'affinity' },
  { from: 'scout:99', to: 'topic:interfaces', weight: 0.5, kind: 'affinity' },
];

test('buildTopicAtlas aggregates posts, creators, and co-occurring neighbor topics', () => {
  const atlas = buildTopicAtlas(nodes, edges);
  assert.equal(atlas.length, 2);
  const iface = atlas.find((t) => t.id === 'topic:interfaces');
  assert.ok(iface);
  assert.equal(iface.bookmarkCount, 2);
  assert.equal(iface.creatorCount, 2);
  assert.equal(iface.scoutCount, 1);
  assert.equal(iface.neighbors[0]?.node.id, 'topic:agents');
  assert.equal(iface.neighbors[0]?.sharedBookmarks, 2);
});

test('buildCreatorDirectory computes similar creators by shared topics and keeps scouted voices separate', () => {
  const { creators, scoutedVoices } = buildCreatorDirectory(nodes, edges);
  assert.equal(creators.length, 2);
  const mira = creators.find((c) => c.handle === '@mirafields');
  assert.ok(mira);
  assert.equal(mira.similar[0]?.handle, '@softprotocol');
  assert.deepEqual(mira.similar[0]?.sharedTopics, ['Agent ecologies', 'Generative interfaces']);
  assert.equal(scoutedVoices.length, 1);
  assert.equal(scoutedVoices[0]?.handle, '@newvoice');
});

test('extractConceptMap builds a 2D map and escapes SVG/Markdown exports', () => {
  const map = extractConceptMap(nodes, edges, 'topic:interfaces', {
    showPosts: true,
    showCreators: true,
    showScouts: true,
  });
  assert.ok(map);
  assert.equal(map.summary.concepts, 2);
  assert.equal(map.summary.posts, 2);
  assert.equal(map.summary.creators, 2);
  assert.equal(map.summary.scouts, 1);

  const svg = conceptMapToSvg(map, 'dark');
  assert.match(svg, /^<svg /);
  assert.match(svg, /Prompt rooms &lt;beta&gt;/);
  assert.doesNotMatch(svg, /<beta>/);

  const md = conceptMapToMarkdown(map);
  assert.match(md, /# Concept Map: Generative interfaces/);
  assert.match(md, /Agent ecologies/);
  assert.match(md, /Scout Suggestions \(Not Saved\)/);
});
