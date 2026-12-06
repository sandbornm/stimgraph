'use client';

import { useMemo, useState } from 'react';
import { buildTopicAtlas, parseCreatorIdentity, type AtlasNode } from '@/lib/atlas-model';
import type { GraphEdge } from '@/lib/graph-model';
import { PixelIcon, PixelSigil } from './pixel-art';

type Props = {
  nodes: AtlasNode[];
  edges: GraphEdge[];
  selectedTopicId: string | null;
  live: boolean;
  enrichBusy: boolean;
  enrichMessage: string;
  onSelectTopic: (topicId: string) => void;
  onExtractMap: (topicId: string) => void;
  onBridgeTopic: (topicId: string) => void;
  onOpenCreator: (handle: string) => void;
  onEnrich?: () => void;
};

export function TopicAtlas({
  nodes,
  edges,
  selectedTopicId,
  live,
  enrichBusy,
  enrichMessage,
  onSelectTopic,
  onExtractMap,
  onBridgeTopic,
  onOpenCreator,
  onEnrich,
}: Props) {
  const dossiers = useMemo(() => buildTopicAtlas(nodes, edges), [nodes, edges]);
  const [query, setQuery] = useState('');
  const [activePostId, setActivePostId] = useState<string | null>(null);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return dossiers;
    return dossiers.filter(
      (topic) => topic.label.toLowerCase().includes(needle)
        || topic.leadExcerpt.toLowerCase().includes(needle)
        || topic.neighbors.some((n) => n.node.label.toLowerCase().includes(needle)),
    );
  }, [dossiers, query]);

  const active = useMemo(
    () => visible.find((item) => item.id === selectedTopicId) ?? dossiers.find((item) => item.id === selectedTopicId) ?? visible[0] ?? null,
    [dossiers, selectedTopicId, visible],
  );

  const activePost = useMemo(
    () => active?.posts.find((post) => post.id === activePostId) ?? active?.posts[0] ?? null,
    [active, activePostId],
  );

  return (
    <section className="atlas-view" aria-label="Topic Atlas">
      <header className="atlas-header">
        <div>
          <p className="eyebrow">TOPIC ATLAS · {dossiers.length} CONCEPTS</p>
          <h1>Peruse topics &amp; jump straight into concept maps.</h1>
        </div>
        <div className="atlas-header-actions">
          <input
            type="search"
            className="atlas-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter topics…"
            aria-label="Filter topics"
          />
          {live && onEnrich ? (
            <button type="button" className="atlas-action-btn" disabled={enrichBusy} onClick={onEnrich}>
              <PixelIcon name="spark" size={14} />
              {enrichBusy ? 'Naming topics…' : 'Name next 40 (Grok)'}
            </button>
          ) : null}
        </div>
      </header>
      {enrichMessage ? <p className="atlas-inline-status">{enrichMessage}</p> : null}

      <div className="atlas-body-split">
        <div className="topic-grid" role="list" aria-label="Topics">
          {visible.map((topic) => (
            <button
              key={topic.id}
              type="button"
              role="listitem"
              className={`topic-card ${active?.id === topic.id ? 'active' : ''}`}
              onClick={() => { onSelectTopic(topic.id); setActivePostId(null); }}
            >
              <div className="topic-card-top">
                <PixelSigil seed={topic.id} color={topic.color} size={26} variant="topic" />
                <div className="topic-card-counts">
                  <span>{topic.bookmarkCount} saves</span>
                  <span>{topic.creatorCount} voices</span>
                  {topic.scoutCount > 0 ? <span className="scout-tag">+{topic.scoutCount} scout</span> : null}
                </div>
              </div>
              <h2>{topic.label}</h2>
              <p className="topic-card-lead">{topic.leadExcerpt}</p>
              {topic.neighbors.length > 0 ? (
                <div className="topic-card-neighbors">
                  {topic.neighbors.slice(0, 3).map((neighbor) => (
                    <span key={neighbor.node.id}>
                      {neighbor.node.label}
                      {neighbor.sharedBookmarks > 0 ? ` · ${neighbor.sharedBookmarks}` : ''}
                    </span>
                  ))}
                </div>
              ) : null}
            </button>
          ))}
          {visible.length === 0 ? (
            <div className="atlas-empty">
              <PixelIcon name="topics" size={28} />
              <h3>No matching topics.</h3>
              <p>Try another filter or connect X to label your own bookmarks.</p>
            </div>
          ) : null}
        </div>

        <aside className="dossier-pane" aria-label="Topic dossier">
          {active ? (
            <>
              <div className="dossier-hero">
                <PixelSigil seed={active.id} color={active.color} size={36} variant="topic" />
                <div>
                  <p className="eyebrow">{active.evidence}</p>
                  <h2>{active.label}</h2>
                  <p className="dossier-note">{active.note}</p>
                </div>
              </div>

              <div className="dossier-cta-row">
                <button type="button" className="atlas-primary-btn" onClick={() => onExtractMap(active.id)}>
                  <PixelIcon name="maps" size={14} />
                  Extract concept map
                </button>
                <button type="button" className="atlas-secondary-btn" onClick={() => onBridgeTopic(active.id)}>
                  <PixelIcon name="bridge" size={14} />
                  Bridge A → B
                </button>
              </div>

              {active.neighbors.length > 0 ? (
                <section className="dossier-section">
                  <span className="eyebrow">ADJACENT CONCEPTS</span>
                  <div className="dossier-pills">
                    {active.neighbors.slice(0, 6).map((neighbor) => (
                      <button
                        key={neighbor.node.id}
                        type="button"
                        className="bm-chip"
                        onClick={() => { onSelectTopic(neighbor.node.id); setActivePostId(null); }}
                      >
                        {neighbor.node.label}
                        {neighbor.sharedBookmarks > 0 ? <small>{neighbor.sharedBookmarks}</small> : null}
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              {active.creators.length > 0 ? (
                <section className="dossier-section">
                  <span className="eyebrow">TOP VOICES IN THIS TOPIC</span>
                  <div className="dossier-voices">
                    {active.creators.slice(0, 6).map(({ node, count }) => {
                      const identity = parseCreatorIdentity(node.label);
                      return (
                        <button
                          key={node.id}
                          type="button"
                          className="desk-similar-pill"
                          onClick={() => onOpenCreator(identity.handle)}
                        >
                          <PixelSigil seed={node.id} size={18} variant="creator" />
                          <span>
                            <strong>{identity.handle}</strong>
                            <small>{count} save{count === 1 ? '' : 's'}</small>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              <section className="dossier-section">
                <span className="eyebrow">SAVED POSTS ({active.posts.length})</span>
                <div className="dossier-posts">
                  {active.posts.slice(0, 12).map((post) => (
                    <button
                      key={post.id}
                      type="button"
                      className={`dossier-post-row ${activePost?.id === post.id ? 'active' : ''}`}
                      onClick={() => setActivePostId(post.id)}
                    >
                      <strong>{post.label}</strong>
                      <small>{post.evidence}</small>
                    </button>
                  ))}
                </div>
                {activePost ? (
                  <div className="dossier-reader-card">
                    <span className="eyebrow">INLINE READER</span>
                    <p>{activePost.note}</p>
                    {activePost.url ? (
                      <a href={activePost.url} target="_blank" rel="noreferrer">Open original on X ↗</a>
                    ) : null}
                  </div>
                ) : null}
              </section>
            </>
          ) : null}
        </aside>
      </div>
    </section>
  );
}
