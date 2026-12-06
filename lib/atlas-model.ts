import { isFollowOnlyPerson, isSelfId, type GraphEdge } from './graph-model.ts';

export type AtlasNode = {
  id: string;
  label: string;
  kind: 'topic' | 'person' | 'source' | 'scout';
  size: number;
  color: string;
  note: string;
  evidence: string;
  url?: string;
  followed?: boolean;
  self?: boolean;
  origin?: 'local' | 'seed' | 'bridge';
};

export type TopicDossier = {
  id: string;
  label: string;
  color: string;
  note: string;
  evidence: string;
  bookmarkCount: number;
  creatorCount: number;
  scoutCount: number;
  posts: AtlasNode[];
  creators: Array<{ node: AtlasNode; count: number }>;
  neighbors: Array<{ node: AtlasNode; sharedBookmarks: number; weight: number }>;
  scouts: AtlasNode[];
  leadExcerpt: string;
};

export type SimilarCreatorMatch = {
  node: AtlasNode;
  handle: string;
  displayName: string;
  sharedTopics: string[];
  score: number;
};

export type CreatorProfile = {
  id: string;
  node: AtlasNode;
  handle: string;
  displayName: string;
  followed: boolean;
  followOnly: boolean;
  bookmarkCount: number;
  posts: AtlasNode[];
  topics: Array<{ id: string; label: string; color: string; count: number }>;
  similar: SimilarCreatorMatch[];
};

export type ScoutedVoiceGroup = {
  handle: string;
  displayName: string;
  topics: string[];
  finds: AtlasNode[];
};

export type ConceptMapNode = {
  id: string;
  label: string;
  shortLabel: string;
  kind: 'focus' | 'topic' | 'source' | 'person' | 'scout';
  x: number;
  y: number;
  r: number;
  color: string;
  meta: string;
  sourceId: string;
};

export type ConceptMapEdge = {
  id: string;
  from: string;
  to: string;
  kind: 'evidence' | 'affinity';
  weight: number;
  label?: string;
};

export type ExtractedConceptMap = {
  focus: AtlasNode;
  width: number;
  height: number;
  nodes: ConceptMapNode[];
  edges: ConceptMapEdge[];
  summary: {
    concepts: number;
    posts: number;
    creators: number;
    scouts: number;
  };
};

export function parseCreatorIdentity(label: string) {
  const handleMatch = label.match(/@([a-z0-9_]+)/i);
  const handle = handleMatch ? `@${handleMatch[1]}` : label;
  const displayName = label.includes('·') ? label.split('·')[0].trim() : label;
  return { handle, displayName };
}

function truncate(text: string, max: number) {
  const cleaned = text.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > max ? `${cleaned.slice(0, max - 1).trim()}…` : cleaned;
}

function buildAdjacency(nodes: AtlasNode[], edges: GraphEdge[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const links = new Map<string, Array<{ node: AtlasNode; edge: GraphEdge }>>();
  for (const node of nodes) links.set(node.id, []);
  for (const edge of edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to || from.id === to.id) continue;
    links.get(from.id)?.push({ node: to, edge });
    links.get(to.id)?.push({ node: from, edge });
  }
  return { byId, links };
}

export function buildTopicAtlas(nodes: AtlasNode[], edges: GraphEdge[]): TopicDossier[] {
  const { links } = buildAdjacency(nodes, edges);
  const topics = nodes.filter((node) => node.kind === 'topic');

  const postTopics = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (edge.kind !== 'evidence') continue;
    if (edge.from.startsWith('bookmark:') && edge.to.startsWith('topic:')) {
      const set = postTopics.get(edge.from) ?? new Set<string>();
      set.add(edge.to);
      postTopics.set(edge.from, set);
    } else if (edge.to.startsWith('bookmark:') && edge.from.startsWith('topic:')) {
      const set = postTopics.get(edge.to) ?? new Set<string>();
      set.add(edge.from);
      postTopics.set(edge.to, set);
    }
  }

  return topics
    .map((topic) => {
      const connected = links.get(topic.id) ?? [];
      const posts = connected
        .filter(({ node, edge }) => node.kind === 'source' && edge.kind === 'evidence')
        .map(({ node }) => node);
      const uniquePosts = [...new Map(posts.map((post) => [post.id, post])).values()];
      const scouts = [...new Map(
        connected.filter(({ node }) => node.kind === 'scout').map(({ node }) => [node.id, node]),
      ).values()];

      const creatorCounts = new Map<string, { node: AtlasNode; count: number }>();
      for (const post of uniquePosts) {
        for (const neighbor of links.get(post.id) ?? []) {
          if (neighbor.node.kind === 'person' && !isSelfId(neighbor.node.id) && neighbor.edge.kind === 'evidence') {
            const current = creatorCounts.get(neighbor.node.id);
            creatorCounts.set(neighbor.node.id, { node: neighbor.node, count: (current?.count ?? 0) + 1 });
          }
        }
      }
      for (const { node, edge } of connected) {
        if (node.kind === 'person' && !isSelfId(node.id) && edge.kind === 'evidence' && !creatorCounts.has(node.id)) {
          creatorCounts.set(node.id, { node, count: 1 });
        }
      }

      const neighborMap = new Map<string, { node: AtlasNode; sharedBookmarks: number; weight: number }>();
      for (const post of uniquePosts) {
        for (const otherTopicId of postTopics.get(post.id) ?? []) {
          if (otherTopicId === topic.id) continue;
          const other = topics.find((candidate) => candidate.id === otherTopicId);
          if (!other) continue;
          const prev = neighborMap.get(otherTopicId);
          neighborMap.set(otherTopicId, {
            node: other,
            sharedBookmarks: (prev?.sharedBookmarks ?? 0) + 1,
            weight: Math.min(1, (prev?.weight ?? 0.2) + 0.14),
          });
        }
      }
      for (const { node, edge } of connected) {
        if (node.kind !== 'topic' || node.id === topic.id) continue;
        if (!neighborMap.has(node.id)) {
          neighborMap.set(node.id, { node, sharedBookmarks: 0, weight: edge.weight });
        }
      }

      const creators = [...creatorCounts.values()].sort((a, b) => b.count - a.count || a.node.label.localeCompare(b.node.label));
      const neighbors = [...neighborMap.values()].sort(
        (a, b) => b.sharedBookmarks - a.sharedBookmarks || b.weight - a.weight || a.node.label.localeCompare(b.node.label),
      );
      const lead = uniquePosts[0];
      return {
        id: topic.id,
        label: topic.label,
        color: topic.color,
        note: topic.note,
        evidence: topic.evidence,
        bookmarkCount: uniquePosts.length,
        creatorCount: creators.length,
        scoutCount: scouts.length,
        posts: uniquePosts,
        creators,
        neighbors,
        scouts,
        leadExcerpt: lead ? truncate(lead.note || lead.label, 128) : truncate(topic.note, 128),
      };
    })
    .sort((a, b) => b.bookmarkCount - a.bookmarkCount || b.creatorCount - a.creatorCount || a.label.localeCompare(b.label));
}

export function buildCreatorDirectory(nodes: AtlasNode[], edges: GraphEdge[]): {
  creators: CreatorProfile[];
  scoutedVoices: ScoutedVoiceGroup[];
} {
  const { links } = buildAdjacency(nodes, edges);
  const people = nodes.filter((node) => node.kind === 'person' && !isSelfId(node.id));
  const topicSets = new Map<string, Map<string, { id: string; label: string; color: string; count: number }>>();
  const postsByPerson = new Map<string, AtlasNode[]>();

  for (const person of people) {
    const connected = links.get(person.id) ?? [];
    const posts = [...new Map(
      connected
        .filter(({ node, edge }) => node.kind === 'source' && edge.kind === 'evidence')
        .map(({ node }) => [node.id, node]),
    ).values()];
    postsByPerson.set(person.id, posts);

    const topics = new Map<string, { id: string; label: string; color: string; count: number }>();
    for (const post of posts) {
      for (const { node, edge } of links.get(post.id) ?? []) {
        if (node.kind === 'topic' && edge.kind === 'evidence') {
          const prev = topics.get(node.id);
          topics.set(node.id, { id: node.id, label: node.label, color: node.color, count: (prev?.count ?? 0) + 1 });
        }
      }
    }
    for (const { node, edge } of connected) {
      if (node.kind === 'topic' && edge.kind === 'evidence' && !topics.has(node.id)) {
        topics.set(node.id, { id: node.id, label: node.label, color: node.color, count: 1 });
      }
    }
    topicSets.set(person.id, topics);
  }

  const creators: CreatorProfile[] = people
    .map((person) => {
      const { handle, displayName } = parseCreatorIdentity(person.label);
      const posts = postsByPerson.get(person.id) ?? [];
      const myTopics = topicSets.get(person.id) ?? new Map();
      const sortedTopics = [...myTopics.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
      const affinityWeights = new Map<string, number>();
      for (const { node, edge } of links.get(person.id) ?? []) {
        if (node.kind === 'person' && !isSelfId(node.id) && edge.kind === 'affinity') {
          affinityWeights.set(node.id, Math.max(affinityWeights.get(node.id) ?? 0, edge.weight));
        }
      }

      const similar: SimilarCreatorMatch[] = [];
      for (const other of people) {
        if (other.id === person.id) continue;
        const otherTopics = topicSets.get(other.id) ?? new Map();
        const shared: string[] = [];
        for (const [topicId, info] of myTopics) {
          if (otherTopics.has(topicId)) shared.push(info.label);
        }
        const edgeWeight = affinityWeights.get(other.id) ?? 0;
        if (shared.length === 0 && edgeWeight === 0) continue;
        const union = Math.max(1, myTopics.size + otherTopics.size - shared.length);
        const score = shared.length / union + edgeWeight * 0.65 + shared.length * 0.12;
        const identity = parseCreatorIdentity(other.label);
        similar.push({
          node: other,
          handle: identity.handle,
          displayName: identity.displayName,
          sharedTopics: shared.sort((a, b) => a.localeCompare(b)),
          score,
        });
      }
      similar.sort((a, b) => b.score - a.score || b.sharedTopics.length - a.sharedTopics.length || a.handle.localeCompare(b.handle));

      return {
        id: person.id,
        node: person,
        handle,
        displayName,
        followed: Boolean(person.followed),
        followOnly: isFollowOnlyPerson(person.kind, person.followed, person.evidence, person.id),
        bookmarkCount: posts.length,
        posts,
        topics: sortedTopics,
        similar: similar.slice(0, 6),
      };
    })
    .sort((a, b) => Number(a.followOnly) - Number(b.followOnly) || b.bookmarkCount - a.bookmarkCount || b.topics.length - a.topics.length || a.handle.localeCompare(b.handle));

  const scoutGroups = new Map<string, { handle: string; displayName: string; topics: Set<string>; finds: AtlasNode[] }>();
  for (const scout of nodes.filter((node) => node.kind === 'scout')) {
    const urlHandle = scout.url?.match(/(?:x\.com|twitter\.com)\/([^/]+)\/status\//i)?.[1];
    const evidenceTopic = scout.evidence.split('·')[1]?.trim() || 'Topic match';
    const handle = urlHandle ? `@${urlHandle}` : `@scout-${scout.id.replace(/^scout:/, '').slice(0, 10)}`;
    const group = scoutGroups.get(handle) ?? {
      handle,
      displayName: urlHandle ? urlHandle : evidenceTopic,
      topics: new Set<string>(),
      finds: [],
    };
    group.topics.add(evidenceTopic);
    group.finds.push(scout);
    scoutGroups.set(handle, group);
  }

  const scoutedVoices: ScoutedVoiceGroup[] = [...scoutGroups.values()]
    .map((group) => ({
      handle: group.handle,
      displayName: group.displayName,
      topics: [...group.topics],
      finds: group.finds,
    }))
    .sort((a, b) => b.finds.length - a.finds.length || a.handle.localeCompare(b.handle));

  return { creators, scoutedVoices };
}

export function extractConceptMap(
  nodes: AtlasNode[],
  edges: GraphEdge[],
  focusTopicId: string,
  options: { showPosts: boolean; showCreators: boolean; showScouts: boolean },
): ExtractedConceptMap | null {
  const dossiers = buildTopicAtlas(nodes, edges);
  const focusDossier = dossiers.find((item) => item.id === focusTopicId) ?? dossiers[0];
  if (!focusDossier) return null;
  const focus = nodes.find((node) => node.id === focusDossier.id);
  if (!focus) return null;

  const width = 960;
  const height = 640;
  const cx = width / 2;
  const cy = height / 2;

  const mapNodes: ConceptMapNode[] = [
    {
      id: focus.id,
      label: focus.label,
      shortLabel: truncate(focus.label, 28),
      kind: 'focus',
      x: cx,
      y: cy,
      r: 34,
      color: focus.color,
      meta: `${focusDossier.bookmarkCount} saves · ${focusDossier.creatorCount} creators`,
      sourceId: focus.id,
    },
  ];
  const mapEdges: ConceptMapEdge[] = [];
  const addedIds = new Set<string>([focus.id]);

  const relatedTopics = focusDossier.neighbors.slice(0, 6);
  const innerRx = 225;
  const innerRy = 162;
  relatedTopics.forEach((neighbor, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI * 2) / Math.max(1, relatedTopics.length);
    const x = Math.round(cx + Math.cos(angle) * innerRx);
    const y = Math.round(cy + Math.sin(angle) * innerRy);
    mapNodes.push({
      id: neighbor.node.id,
      label: neighbor.node.label,
      shortLabel: truncate(neighbor.node.label, 22),
      kind: 'topic',
      x,
      y,
      r: 20,
      color: neighbor.node.color,
      meta: neighbor.sharedBookmarks > 0 ? `${neighbor.sharedBookmarks} shared` : 'related topic',
      sourceId: neighbor.node.id,
    });
    addedIds.add(neighbor.node.id);
    mapEdges.push({
      id: `edge:${focus.id}:${neighbor.node.id}`,
      from: focus.id,
      to: neighbor.node.id,
      kind: neighbor.sharedBookmarks > 0 ? 'evidence' : 'affinity',
      weight: neighbor.weight,
      label: neighbor.sharedBookmarks > 0 ? `${neighbor.sharedBookmarks}` : undefined,
    });
  });

  const outerItems: Array<{ node: AtlasNode; kind: 'source' | 'person' | 'scout'; meta: string }> = [];
  if (options.showPosts) {
    for (const post of focusDossier.posts.slice(0, 8)) {
      outerItems.push({ node: post, kind: 'source', meta: truncate(post.evidence, 36) });
    }
  }
  if (options.showCreators) {
    for (const { node, count } of focusDossier.creators.slice(0, 5)) {
      const identity = parseCreatorIdentity(node.label);
      outerItems.push({ node, kind: 'person', meta: `${identity.handle} · ${count} save${count === 1 ? '' : 's'}` });
    }
  }
  if (options.showScouts) {
    for (const scout of focusDossier.scouts.slice(0, 4)) {
      outerItems.push({ node: scout, kind: 'scout', meta: 'Scout suggestion' });
    }
  }

  const outerRx = 390;
  const outerRy = 264;
  const { links } = buildAdjacency(nodes, edges);
  outerItems.forEach((item, index) => {
    if (addedIds.has(item.node.id)) return;
    const angle = -Math.PI / 2 + 0.24 + (index * Math.PI * 2) / Math.max(1, outerItems.length);
    const x = Math.round(cx + Math.cos(angle) * outerRx);
    const y = Math.round(cy + Math.sin(angle) * outerRy);
    const identity = item.kind === 'person' ? parseCreatorIdentity(item.node.label) : null;
    mapNodes.push({
      id: item.node.id,
      label: item.node.label,
      shortLabel: identity ? identity.handle : truncate(item.node.label, 24),
      kind: item.kind,
      x,
      y,
      r: item.kind === 'person' ? 14 : 11,
      color: item.kind === 'scout' ? '#7ee0ff' : item.node.color,
      meta: item.meta,
      sourceId: item.node.id,
    });
    addedIds.add(item.node.id);

    const attachedTopic = (links.get(item.node.id) ?? []).find(
      ({ node }) => node.kind === 'topic' && node.id !== focus.id && addedIds.has(node.id),
    );
    const anchorId = attachedTopic ? attachedTopic.node.id : focus.id;
    mapEdges.push({
      id: `edge:${anchorId}:${item.node.id}`,
      from: anchorId,
      to: item.node.id,
      kind: item.kind === 'scout' ? 'affinity' : 'evidence',
      weight: item.kind === 'scout' ? 0.35 : 0.55,
    });
  });

  return {
    focus,
    width,
    height,
    nodes: mapNodes,
    edges: mapEdges,
    summary: {
      concepts: relatedTopics.length + 1,
      posts: mapNodes.filter((node) => node.kind === 'source').length,
      creators: mapNodes.filter((node) => node.kind === 'person').length,
      scouts: mapNodes.filter((node) => node.kind === 'scout').length,
    },
  };
}

function escapeXml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function conceptMapToSvg(map: ExtractedConceptMap, theme: 'dark' | 'light') {
  const bg = theme === 'light' ? '#f5f4ef' : '#0b0c0b';
  const card = theme === 'light' ? '#eceae2' : '#111312';
  const fg = theme === 'light' ? '#111210' : '#f2f2ee';
  const muted = theme === 'light' ? '#5d605a' : '#838680';
  const accent = theme === 'light' ? '#2d6a5a' : '#9cd4be';
  const scout = theme === 'light' ? '#0a6a82' : '#7ee0ff';
  const line = theme === 'light' ? 'rgba(17,18,16,0.18)' : 'rgba(242,242,238,0.18)';
  const byId = new Map(map.nodes.map((node) => [node.id, node]));

  const edgesMarkup = map.edges
    .map((edge) => {
      const a = byId.get(edge.from);
      const b = byId.get(edge.to);
      if (!a || !b) return '';
      const dash = edge.kind === 'affinity' ? ' stroke-dasharray="4 4"' : '';
      const stroke = b.kind === 'scout' ? scout : b.kind === 'topic' ? accent : line;
      return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${stroke}" stroke-opacity="0.55" stroke-width="${edge.kind === 'evidence' ? 1.5 : 1.1}"${dash} />`;
    })
    .join('\n  ');

  const nodesMarkup = map.nodes
    .map((node) => {
      const stroke = node.kind === 'focus' || node.kind === 'topic' ? accent : node.kind === 'scout' ? scout : line;
      const shape = node.kind === 'scout'
        ? `<rect x="${node.x - 8}" y="${node.y - 8}" width="16" height="16" transform="rotate(45 ${node.x} ${node.y})" fill="${card}" stroke="${scout}" stroke-width="1.6" />`
        : `<circle cx="${node.x}" cy="${node.y}" r="${node.r}" fill="${card}" stroke="${stroke}" stroke-width="${node.kind === 'focus' ? 2.2 : 1.4}" />`;
      const labelY = node.y + node.r + 16;
      return `${shape}\n  <text x="${node.x}" y="${labelY}" text-anchor="middle" fill="${fg}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="${node.kind === 'focus' ? 14 : 11}" font-weight="${node.kind === 'focus' ? 600 : 500}">${escapeXml(node.shortLabel)}</text>`;
    })
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${map.width}" height="${map.height}" viewBox="0 0 ${map.width} ${map.height}">
  <rect width="100%" height="100%" fill="${bg}" />
  <text x="28" y="34" fill="${accent}" font-family="ui-monospace, monospace" font-size="10" letter-spacing="2">STIMGRAPH CONCEPT MAP</text>
  <text x="28" y="56" fill="${fg}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="20" font-weight="600">${escapeXml(map.focus.label)}</text>
  <text x="28" y="74" fill="${muted}" font-family="ui-monospace, monospace" font-size="10">${map.summary.concepts} concepts · ${map.summary.posts} posts · ${map.summary.creators} creators</text>
  ${edgesMarkup}
  ${nodesMarkup}
</svg>`;
}

export function conceptMapToMarkdown(map: ExtractedConceptMap) {
  const related = map.nodes.filter((node) => node.kind === 'topic');
  const posts = map.nodes.filter((node) => node.kind === 'source');
  const creators = map.nodes.filter((node) => node.kind === 'person');
  const scouts = map.nodes.filter((node) => node.kind === 'scout');
  const lines = [
    `# Concept Map: ${map.focus.label}`,
    '',
    `> Extracted from Stimgraph · ${map.summary.concepts} concepts · ${map.summary.posts} posts · ${map.summary.creators} creators`,
    '',
    '## Related Concepts',
    ...(related.length ? related.map((node) => `- **${node.label}** (${node.meta})`) : ['- None in this slice']),
    '',
    '## Supporting Saved Posts',
    ...(posts.length ? posts.map((node) => `- ${node.label} — *${node.meta}*`) : ['- None selected']),
    '',
    '## Key Creators',
    ...(creators.length ? creators.map((node) => `- ${node.label} (${node.meta})`) : ['- None selected']),
  ];
  if (scouts.length) {
    lines.push('', '## Scout Suggestions (Not Saved)', ...scouts.map((node) => `- ${node.label}`));
  }
  return `${lines.join('\n')}\n`;
}
