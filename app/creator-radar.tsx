'use client';

import { useMemo, useState } from 'react';
import { buildCreatorDirectory, type AtlasNode } from '@/lib/atlas-model';
import type { GraphEdge } from '@/lib/graph-model';
import { PixelIcon, PixelSigil } from './pixel-art';

type Props = {
  nodes: AtlasNode[];
  edges: GraphEdge[];
  selectedHandle: string | null;
  live: boolean;
  scoutBusy: boolean;
  scoutMessage: string;
  onSelectHandle: (handle: string) => void;
  onOpenTopic: (topicId: string) => void;
  onExtractMap: (topicId: string) => void;
  onScout?: () => void;
  onTryCombine?: () => void;
  onImportCapsule?: () => void;
};

export function CreatorRadar({
  nodes,
  edges,
  selectedHandle,
  live,
  scoutBusy,
  scoutMessage,
  onSelectHandle,
  onOpenTopic,
  onExtractMap,
  onScout,
  onTryCombine,
  onImportCapsule,
}: Props) {
  const { creators, scoutedVoices } = useMemo(() => buildCreatorDirectory(nodes, edges), [nodes, edges]);
  const [tab, setTab] = useState<'saved' | 'scout'>('saved');
  const [query, setQuery] = useState('');
  const [activePostId, setActivePostId] = useState<string | null>(null);

  const filteredCreators = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return creators;
    return creators.filter(
      (creator) => creator.handle.toLowerCase().includes(needle)
        || creator.displayName.toLowerCase().includes(needle)
        || creator.topics.some((topic) => topic.label.toLowerCase().includes(needle)),
    );
  }, [creators, query]);

  const activeCreator = useMemo(() => {
    if (selectedHandle) {
      const normalized = selectedHandle.startsWith('@') ? selectedHandle.toLowerCase() : `@${selectedHandle.toLowerCase()}`;
      const match = creators.find((creator) => creator.handle.toLowerCase() === normalized);
      if (match) return match;
    }
    return filteredCreators[0] ?? creators[0] ?? null;
  }, [creators, filteredCreators, selectedHandle]);

  const activePost = useMemo(
    () => activeCreator?.posts.find((post) => post.id === activePostId) ?? activeCreator?.posts[0] ?? null,
    [activeCreator, activePostId],
  );
  const maxTopicCount = Math.max(1, ...(activeCreator?.topics.map((topic) => topic.count) ?? [1]));

  return (
    <section className="atlas-view" aria-label="Creators and similar voices">
      <header className="atlas-header">
        <div>
          <p className="eyebrow">VOICES · {creators.length} CREATORS · {scoutedVoices.length} SCOUTED</p>
          <h1>Find similar creators from your topic overlap.</h1>
        </div>
        <div className="atlas-header-actions">
          <div className="desk-triage-tabs" role="tablist" aria-label="Creator source">
            <button type="button" role="tab" aria-selected={tab === 'saved'} className={tab === 'saved' ? 'active' : ''} onClick={() => setTab('saved')}>
              In your saves ({creators.length})
            </button>
            <button type="button" role="tab" aria-selected={tab === 'scout'} className={tab === 'scout' ? 'active' : ''} onClick={() => setTab('scout')}>
              Scouted voices ({scoutedVoices.length})
            </button>
          </div>
          {tab === 'saved' ? (
            <input
              type="search"
              className="atlas-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter @creators or topics…"
              aria-label="Filter creators"
            />
          ) : null}
          {live && onScout ? (
            <button type="button" className="atlas-action-btn scout" disabled={scoutBusy} onClick={onScout}>
              <PixelIcon name="scout" size={14} />
              {scoutBusy ? 'Scouting X…' : 'Scout X for similar voices'}
            </button>
          ) : null}
        </div>
      </header>
      {scoutMessage ? <p className="atlas-inline-status">{scoutMessage}</p> : null}

      {tab === 'scout' ? (
        <div className="scout-voices-grid">
          <div className="scout-banner">
            <PixelIcon name="scout" size={20} />
            <div>
              <strong>Scout suggestions are separate from your saved bookmarks.</strong>
              <p>Grok Scout searches X using your top topics and frequent authors only when you ask. You can also overlay another person’s <code>.stimgraph</code> capsule to find creators in shared topics.</p>
            </div>
            <div className="scout-banner-actions">
              {onTryCombine ? <button type="button" className="atlas-action-btn" onClick={onTryCombine}>Try a second field</button> : null}
              {onImportCapsule ? <button type="button" className="atlas-action-btn" onClick={onImportCapsule}>Import .stimgraph</button> : null}
            </div>
          </div>

          <div className="scout-cards">
            {scoutedVoices.map((group) => (
              <article key={group.handle} className="scout-voice-card">
                <div className="topic-card-top">
                  <PixelSigil seed={group.handle} color="var(--cyan-text)" size={26} variant="scout" />
                  <span className="scout-tag">SCOUT · NOT SAVED</span>
                </div>
                <h3>{group.handle}</h3>
                <div className="topic-card-neighbors">
                  {group.topics.map((topic) => <span key={topic}>{topic}</span>)}
                </div>
                {group.finds.map((find) => (
                  <div key={find.id} className="scout-find-item">
                    <strong>{find.label}</strong>
                    <p>{find.note}</p>
                    <small>{find.evidence}</small>
                    {find.url ? <a href={find.url} target="_blank" rel="noreferrer">Inspect on X ↗</a> : null}
                  </div>
                ))}
              </article>
            ))}
          </div>
        </div>
      ) : (
        <div className="atlas-body-split">
          <div className="creator-grid" role="list" aria-label="Saved creators">
            {filteredCreators.map((creator) => (
              <button
                key={creator.id}
                type="button"
                role="listitem"
                className={`creator-card ${activeCreator?.id === creator.id ? 'active' : ''}`}
                onClick={() => { onSelectHandle(creator.handle); setActivePostId(null); }}
              >
                <div className="creator-card-head">
                  <PixelSigil seed={creator.id} size={28} variant="creator" />
                  <div className="creator-card-id">
                    <strong>{creator.displayName}</strong>
                    <span>{creator.handle}</span>
                  </div>
                  <span className="creator-save-badge">
                    {creator.followOnly ? 'Following' : `${creator.bookmarkCount} saves`}
                  </span>
                </div>
                {creator.topics.length > 0 ? (
                  <div className="topic-card-neighbors">
                    {creator.topics.slice(0, 3).map((topic) => <span key={topic.id}>{topic.label}</span>)}
                  </div>
                ) : null}
                {creator.similar.length > 0 ? (
                  <p className="creator-similar-preview">
                    Similar to {creator.similar.slice(0, 2).map((peer) => peer.handle).join(', ')}
                  </p>
                ) : null}
              </button>
            ))}
          </div>

          <aside className="dossier-pane" aria-label="Creator lens">
            {activeCreator ? (
              <>
                <div className="dossier-hero">
                  <PixelSigil seed={activeCreator.id} size={38} variant="creator" />
                  <div>
                    <p className="eyebrow">
                      {activeCreator.handle} {activeCreator.followed ? '· FOLLOWING' : ''} · {activeCreator.bookmarkCount} SAVED POSTS
                    </p>
                    <h2>{activeCreator.displayName}</h2>
                    <p className="dossier-note">{activeCreator.node.note}</p>
                  </div>
                </div>

                <div className="dossier-cta-row">
                  {activeCreator.topics[0] ? (
                    <button type="button" className="atlas-primary-btn" onClick={() => onExtractMap(activeCreator.topics[0].id)}>
                      <PixelIcon name="maps" size={14} />
                      Map {activeCreator.topics[0].label}
                    </button>
                  ) : null}
                  {activeCreator.node.url ? (
                    <a className="atlas-secondary-btn" href={activeCreator.node.url} target="_blank" rel="noreferrer">
                      <PixelIcon name="external" size={14} />
                      Open profile on X
                    </a>
                  ) : null}
                </div>

                {activeCreator.topics.length > 0 ? (
                  <section className="dossier-section">
                    <span className="eyebrow">TOPIC FINGERPRINT</span>
                    <div className="fingerprint-list">
                      {activeCreator.topics.slice(0, 6).map((topic) => (
                        <button
                          key={topic.id}
                          type="button"
                          className="fingerprint-row"
                          onClick={() => onOpenTopic(topic.id)}
                        >
                          <span>{topic.label}</span>
                          <i className="fingerprint-bar">
                            <b style={{ width: `${Math.max(16, Math.round((topic.count / maxTopicCount) * 100))}%` }} />
                          </i>
                          <small>{topic.count}</small>
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}

                <section className="dossier-section">
                  <span className="eyebrow">SIMILAR CREATORS ({activeCreator.similar.length})</span>
                  {activeCreator.similar.length > 0 ? (
                    <div className="similar-constellation">
                      {activeCreator.similar.map((peer) => (
                        <button
                          key={peer.node.id}
                          type="button"
                          className="similar-peer-card"
                          onClick={() => { onSelectHandle(peer.handle); setActivePostId(null); }}
                        >
                          <PixelSigil seed={peer.node.id} size={22} variant="creator" />
                          <div>
                            <strong>{peer.displayName} <span>{peer.handle}</span></strong>
                            <small>
                              {peer.sharedTopics.length > 0
                                ? `Shared topics: ${peer.sharedTopics.slice(0, 3).join(' · ')}`
                                : 'Connected through overlapping bookmarks'}
                            </small>
                          </div>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="dossier-note">No overlapping creators in this slice yet. Try labeling more bookmarks or importing a friend’s .stimgraph capsule.</p>
                  )}
                </section>

                {activeCreator.posts.length > 0 ? (
                  <section className="dossier-section">
                    <span className="eyebrow">SAVED POSTS FROM {activeCreator.handle.toUpperCase()}</span>
                    <div className="dossier-posts">
                      {activeCreator.posts.slice(0, 10).map((post) => (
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
                        {activePost.url ? <a href={activePost.url} target="_blank" rel="noreferrer">Open original on X ↗</a> : null}
                      </div>
                    ) : null}
                  </section>
                ) : null}
              </>
            ) : null}
          </aside>
        </div>
      )}
    </section>
  );
}
