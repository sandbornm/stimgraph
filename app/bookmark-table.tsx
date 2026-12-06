'use client';

import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { filterRows, keywordTopics, rowsFromGraph, topicCounts, type TableRow } from '@/lib/bookmark-table';
import type { AtlasNode } from '@/lib/atlas-model';
import { buildCreatorDirectory } from '@/lib/atlas-model';
import type { GraphEdge } from '@/lib/graph-model';
import { PixelIcon, PixelSigil } from './pixel-art';

type ReviewState = {
  reviewed: Record<string, boolean>;
  starred: Record<string, boolean>;
  intents: Record<string, string>;
};

const REVIEW_STORAGE_KEY = 'stimgraph:review:v1';
const INTENTS = ['curious', 'method', 'tension', 'evidence', 'revisit'] as const;

function loadReviewState(): ReviewState {
  if (typeof window === 'undefined') return { reviewed: {}, starred: {}, intents: {} };
  try {
    const raw = window.localStorage.getItem(REVIEW_STORAGE_KEY);
    if (!raw) return { reviewed: {}, starred: {}, intents: {} };
    const parsed = JSON.parse(raw) as Partial<ReviewState>;
    return {
      reviewed: parsed.reviewed && typeof parsed.reviewed === 'object' ? parsed.reviewed : {},
      starred: parsed.starred && typeof parsed.starred === 'object' ? parsed.starred : {},
      intents: parsed.intents && typeof parsed.intents === 'object' ? parsed.intents : {},
    };
  } catch {
    return { reviewed: {}, starred: {}, intents: {} };
  }
}

type Props = {
  live: boolean;
  refreshKey: string | number;
  nodes: AtlasNode[];
  edges: GraphEdge[];
  shortcutsBlocked?: boolean;
  onOpenTopic?: (topicId: string) => void;
  onOpenCreator?: (handle: string) => void;
  onExtractMap?: (topicId: string) => void;
};

const PAGE = 100;
const chipSource = (id: string) => (id.startsWith('jev-') ? ' jev' : id.startsWith('kw-') ? ' kw' : '');
const chipTitle = (id: string) => (id.startsWith('jev-') ? 'Topic labeled by Jev (TypeSafe AI)' : id.startsWith('kw-') ? 'Keyword topic' : 'Hashtag or Grok topic');
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

function resolveTopicNodeId(topicId: string, label: string, nodes: AtlasNode[]) {
  const exact = nodes.find((node) => node.kind === 'topic' && (node.id === `topic:${topicId}` || node.id === topicId));
  if (exact) return exact.id;
  const byLabel = nodes.find((node) => node.kind === 'topic' && node.label.toLowerCase() === label.toLowerCase());
  return byLabel?.id ?? null;
}

export function BookmarkTable({
  live,
  refreshKey,
  nodes,
  edges,
  shortcutsBlocked = false,
  onOpenTopic,
  onOpenCreator,
  onExtractMap,
}: Props) {
  const graphRows = useMemo(() => keywordTopics(rowsFromGraph(nodes, edges)), [nodes, edges]);
  const [liveRows, setLiveRows] = useState<TableRow[] | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<string[]>([]);
  const [triage, setTriage] = useState<'all' | 'unreviewed' | 'starred' | 'reviewed'>('all');
  const [shown, setShown] = useState(PAGE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [review, setReview] = useState<ReviewState>(loadReviewState);
  const deferredQuery = useDeferredValue(query);

  useEffect(() => {
    try {
      window.localStorage.setItem(REVIEW_STORAGE_KEY, JSON.stringify(review));
    } catch {
    }
  }, [review]);

  useEffect(() => {
    if (!live) return;
    const controller = new AbortController();
    fetch('/api/agent/bookmarks?limit=2000', { cache: 'no-store', signal: controller.signal })
      .then((r) => (r.ok ? r.json() as Promise<{ bookmarks?: TableRow[] }> : null))
      .then((data: { bookmarks?: TableRow[] } | null) => { if (data?.bookmarks) setLiveRows(data.bookmarks); })
      .catch(() => {});
    return () => controller.abort();
  }, [live, refreshKey]);

  const rows = live && liveRows ? liveRows : graphRows;
  const topicFiltered = useMemo(() => filterRows(rows, { q: deferredQuery, topics: active }), [rows, deferredQuery, active]);
  const filtered = useMemo(() => {
    if (triage === 'all') return topicFiltered;
    if (triage === 'starred') return topicFiltered.filter((row) => Boolean(review.starred[row.id]));
    if (triage === 'reviewed') return topicFiltered.filter((row) => Boolean(review.reviewed[row.id]));
    return topicFiltered.filter((row) => !review.reviewed[row.id]);
  }, [review.reviewed, review.starred, topicFiltered, triage]);

  const chips = useMemo(() => topicCounts(topicFiltered).slice(0, 14), [topicFiltered]);
  const { creators } = useMemo(() => buildCreatorDirectory(nodes, edges), [nodes, edges]);
  const activeRow = useMemo(
    () => filtered.find((row) => row.id === selectedId) ?? filtered[0] ?? null,
    [filtered, selectedId],
  );
  const activeCreator = useMemo(() => {
    if (!activeRow) return null;
    const handle = `@${activeRow.handle.replace(/^@/, '').toLowerCase()}`;
    return creators.find((creator) => creator.handle.toLowerCase() === handle) ?? null;
  }, [activeRow, creators]);

  const toggleTopic = (id: string) => {
    setShown(PAGE);
    setActive((cur) => cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
  };

  const toggleReviewed = useCallback((id: string) => {
    setReview((prev) => ({ ...prev, reviewed: { ...prev.reviewed, [id]: !prev.reviewed[id] } }));
  }, []);

  const toggleStarred = useCallback((id: string) => {
    setReview((prev) => ({ ...prev, starred: { ...prev.starred, [id]: !prev.starred[id] } }));
  }, []);

  const setIntent = useCallback((id: string, intent: string) => {
    setReview((prev) => ({
      ...prev,
      intents: { ...prev.intents, [id]: prev.intents[id] === intent ? '' : intent },
    }));
  }, []);

  const reviewedCount = useMemo(
    () => rows.filter((row) => Boolean(review.reviewed[row.id])).length,
    [review.reviewed, rows],
  );
  const starredCount = useMemo(
    () => rows.filter((row) => Boolean(review.starred[row.id])).length,
    [review.starred, rows],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (shortcutsBlocked || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable)) return;
      if (!filtered.length) return;
      const index = activeRow ? filtered.findIndex((row) => row.id === activeRow.id) : 0;
      if (event.key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault();
        const next = filtered[Math.min(filtered.length - 1, index + 1)];
        if (next) setSelectedId(next.id);
      } else if (event.key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault();
        const prev = filtered[Math.max(0, index - 1)];
        if (prev) setSelectedId(prev.id);
      } else if (event.key === 'e' && activeRow) {
        event.preventDefault();
        toggleReviewed(activeRow.id);
      } else if (event.key === 's' && activeRow) {
        event.preventDefault();
        toggleStarred(activeRow.id);
      } else if (event.key === 'm' && activeRow && onExtractMap) {
        const firstTopic = activeRow.topics[0];
        const topicNodeId = firstTopic ? resolveTopicNodeId(firstTopic.id, firstTopic.label, nodes) : null;
        if (topicNodeId) {
          event.preventDefault();
          onExtractMap(topicNodeId);
        }
      } else if (event.key === 'o' && activeRow?.url) {
        event.preventDefault();
        window.open(activeRow.url, '_blank', 'noopener,noreferrer');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeRow, filtered, nodes, onExtractMap, shortcutsBlocked, toggleReviewed, toggleStarred]);

  const primaryTopicId = activeRow?.topics[0]
    ? resolveTopicNodeId(activeRow.topics[0].id, activeRow.topics[0].label, nodes)
    : null;

  return (
    <section className="bm-table desk-shell" aria-label="Reading desk and bookmark review">
      <div className="desk-toolbar">
        <div className="bm-bar">
          <input
            type="search"
            value={query}
            placeholder="Filter saved posts, @creators, or topics…"
            aria-label="Filter bookmarks"
            onChange={(e) => { setShown(PAGE); setQuery(e.target.value); }}
          />
          <div className="desk-triage-tabs" role="tablist" aria-label="Review status">
            {([
              ['all', `All (${rows.length})`],
              ['unreviewed', `Unreviewed (${rows.length - reviewedCount})`],
              ['starred', `Starred (${starredCount})`],
              ['reviewed', `Reviewed (${reviewedCount})`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={triage === key}
                className={triage === key ? 'active' : ''}
                onClick={() => { setTriage(key); setShown(PAGE); }}
              >
                {label}
              </button>
            ))}
          </div>
          <span className="bm-count">{filtered.length} shown</span>
        </div>
        <div className="bm-chips" role="list">
          {active.map((id) => (
            <button key={`a-${id}`} type="button" className="bm-chip on" onClick={() => toggleTopic(id)}>
              {rows.flatMap((r) => r.topics).find((t) => t.id === id)?.label ?? id} ×
            </button>
          ))}
          {chips.filter((c) => !active.includes(c.id)).map((c) => (
            <button key={c.id} type="button" className={`bm-chip${chipSource(c.id)}`} title={chipTitle(c.id)} onClick={() => toggleTopic(c.id)}>
              {c.label}<small>{c.count}</small>
            </button>
          ))}
        </div>
      </div>

      <div className="desk-split">
        <div className="desk-stream bm-scroll" role="listbox" aria-label="Saved bookmarks list">
          {filtered.slice(0, shown).map((row) => (
            <DeskRow
              key={row.id}
              row={row}
              selected={activeRow?.id === row.id}
              reviewed={Boolean(review.reviewed[row.id])}
              starred={Boolean(review.starred[row.id])}
              intent={review.intents[row.id] || ''}
              activeTopics={active}
              onSelect={() => setSelectedId(row.id)}
              onTopic={toggleTopic}
            />
          ))}
          {filtered.length > shown ? (
            <button type="button" className="bm-more" onClick={() => setShown((n) => n + PAGE)}>
              Show {Math.min(PAGE, filtered.length - shown)} more
            </button>
          ) : null}
          {filtered.length === 0 ? (
            <div className="atlas-empty">
              <PixelIcon name="compass" size={28} />
              <h3>Nothing matches this slice.</h3>
              <p>Clear a topic filter or switch review tabs to keep reading.</p>
            </div>
          ) : null}
        </div>

        <aside className="desk-reader" aria-label="Bookmark reader">
          {activeRow ? (
            <>
              <div className="desk-reader-head">
                <button
                  type="button"
                  className="desk-author-btn"
                  onClick={() => onOpenCreator?.(`@${activeRow.handle}`)}
                >
                  <PixelSigil seed={`person:${activeRow.handle}`} size={26} variant="creator" />
                  <span>
                    <strong>@{activeRow.handle}</strong>
                    <small>
                      {activeRow.createdAt && !Number.isNaN(Date.parse(activeRow.createdAt))
                        ? `Posted ${dateFmt.format(new Date(activeRow.createdAt))}`
                        : 'Saved in collection'}
                    </small>
                  </span>
                </button>
                <div className="desk-reader-actions">
                  <button
                    type="button"
                    className={`atlas-action-btn ${review.reviewed[activeRow.id] ? 'active' : ''}`}
                    onClick={() => toggleReviewed(activeRow.id)}
                    title="Toggle reviewed (E)"
                  >
                    <PixelIcon name="check" size={14} />
                    {review.reviewed[activeRow.id] ? 'Reviewed' : 'Mark reviewed'}
                  </button>
                  <button
                    type="button"
                    className={`atlas-action-btn ${review.starred[activeRow.id] ? 'starred' : ''}`}
                    onClick={() => toggleStarred(activeRow.id)}
                    title="Star bookmark (S)"
                  >
                    <PixelIcon name="star" size={14} />
                    {review.starred[activeRow.id] ? 'Starred' : 'Star'}
                  </button>
                </div>
              </div>

              <div className="desk-reader-body">
                <p className="desk-reader-prose">{activeRow.text || 'Saved post'}</p>
                {activeRow.topics.length ? (
                  <div className="desk-reader-topics">
                    <span className="eyebrow">TOPICS ON THIS SAVE</span>
                    <div className="bm-chips">
                      {activeRow.topics.map((topic) => {
                        const topicNodeId = resolveTopicNodeId(topic.id, topic.label, nodes);
                        return (
                          <button
                            key={topic.id}
                            type="button"
                            className={`bm-chip${chipSource(topic.id)}`}
                            title={chipTitle(topic.id)}
                            onClick={() => {
                              if (topicNodeId && onOpenTopic) onOpenTopic(topicNodeId);
                              else toggleTopic(topic.id);
                            }}
                          >
                            {topic.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                <div className="desk-intent-strip">
                  <span className="eyebrow">WHY I SAVED THIS (LOCAL NOTE)</span>
                  <div className="desk-intent-pills">
                    {INTENTS.map((intent) => (
                      <button
                        key={intent}
                        type="button"
                        className={review.intents[activeRow.id] === intent ? 'active' : ''}
                        onClick={() => setIntent(activeRow.id, intent)}
                      >
                        {intent}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="desk-primary-cta">
                  {primaryTopicId && onExtractMap ? (
                    <button type="button" className="atlas-primary-btn" onClick={() => onExtractMap(primaryTopicId)}>
                      <PixelIcon name="maps" size={14} />
                      Extract concept map for {activeRow.topics[0]?.label}
                    </button>
                  ) : null}
                  {activeRow.url ? (
                    <a className="atlas-secondary-btn" href={activeRow.url} target="_blank" rel="noreferrer">
                      <PixelIcon name="external" size={14} />
                      Open original on X
                    </a>
                  ) : null}
                </div>

                {activeCreator && activeCreator.similar.length > 0 ? (
                  <section className="desk-similar-box" aria-label="Similar creators">
                    <div className="desk-similar-head">
                      <span className="eyebrow">SIMILAR CREATORS TO {activeCreator.handle.toUpperCase()}</span>
                      <button type="button" onClick={() => onOpenCreator?.(activeCreator.handle)}>Open creator lens →</button>
                    </div>
                    <div className="desk-similar-list">
                      {activeCreator.similar.slice(0, 3).map((match) => (
                        <button
                          key={match.node.id}
                          type="button"
                          className="desk-similar-pill"
                          onClick={() => onOpenCreator?.(match.handle)}
                        >
                          <PixelSigil seed={match.node.id} size={18} variant="creator" />
                          <span>
                            <strong>{match.handle}</strong>
                            <small>{match.sharedTopics.slice(0, 2).join(' · ') || 'Overlapping saves'}</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  </section>
                ) : null}
              </div>

              <footer className="desk-reader-keys">
                <span><kbd>J</kbd><kbd>K</kbd> move</span>
                <span><kbd>E</kbd> review</span>
                <span><kbd>S</kbd> star</span>
                <span><kbd>M</kbd> concept map</span>
                <span><kbd>O</kbd> open X</span>
              </footer>
            </>
          ) : (
            <div className="atlas-empty">
              <PixelIcon name="desk" size={28} />
              <h3>Select a saved post to read</h3>
              <p>Use J and K to skim through your collection without leaving the page.</p>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}

const DeskRow = memo(function DeskRow({
  row,
  selected,
  reviewed,
  starred,
  intent,
  activeTopics,
  onSelect,
  onTopic,
}: {
  row: TableRow;
  selected: boolean;
  reviewed: boolean;
  starred: boolean;
  intent: string;
  activeTopics: string[];
  onSelect: () => void;
  onTopic: (id: string) => void;
}) {
  const text = row.text.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
  return (
    <article
      role="option"
      aria-selected={selected}
      tabIndex={0}
      className={`desk-row ${selected ? 'selected' : ''} ${reviewed ? 'reviewed' : ''}`}
      onClick={onSelect}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect();
        }
      }}
    >
      <div className="desk-row-top">
        <span className="bm-author">@{row.handle}</span>
        <div className="desk-row-badges">
          {intent ? <span className="desk-intent-tag">{intent}</span> : null}
          {starred ? <span className="desk-star-mark" aria-label="Starred"><PixelIcon name="star" size={12} /></span> : null}
          {reviewed ? <span className="desk-reviewed-mark" aria-label="Reviewed"><PixelIcon name="check" size={12} /></span> : null}
          <span className="bm-date">
            {row.createdAt && !Number.isNaN(Date.parse(row.createdAt)) ? dateFmt.format(new Date(row.createdAt)) : '—'}
          </span>
        </div>
      </div>
      <p className="desk-row-text">{text.length > 170 ? `${text.slice(0, 169)}…` : text || 'Saved post'}</p>
      {row.topics.length ? (
        <div className="desk-row-topics">
          {row.topics.slice(0, 4).map((topic) => (
            <button
              key={topic.id}
              type="button"
              className={`bm-chip${chipSource(topic.id)} ${activeTopics.includes(topic.id) ? 'on' : ''}`}
              title={chipTitle(topic.id)}
              onClick={(event) => { event.stopPropagation(); onTopic(topic.id); }}
            >
              {topic.label}
            </button>
          ))}
        </div>
      ) : null}
    </article>
  );
});
