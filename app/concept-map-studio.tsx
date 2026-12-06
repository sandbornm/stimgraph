'use client';

import { useMemo, useState } from 'react';
import {
  buildTopicAtlas,
  conceptMapToMarkdown,
  conceptMapToSvg,
  extractConceptMap,
  parseCreatorIdentity,
  type AtlasNode,
  type ConceptMapNode,
} from '@/lib/atlas-model';
import { findConceptBridges, type ConceptBridge } from '@/lib/bridge-model';
import { buildExploreIndex } from '@/lib/explore-model';
import type { GraphEdge } from '@/lib/graph-model';
import { ConceptBridges } from './concept-bridges';
import { PixelIcon, PixelSigil } from './pixel-art';

type Props = {
  nodes: AtlasNode[];
  edges: GraphEdge[];
  focusTopicId: string | null;
  initialMode?: 'extract' | 'bridge';
  mode: 'demo' | 'live' | 'shared';
  theme: 'dark' | 'light';
  onFocusTopicChange: (topicId: string) => void;
  onOpenCreator: (handle: string) => void;
  onOpenTopic: (topicId: string) => void;
  onExportCapsule: () => void;
  onUseBridge: (route: ConceptBridge, question: string) => void;
  onSwitchSubmode?: (submode: 'extract' | 'bridge' | 'explore' | 'globe') => void;
};

function downloadFile(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ConceptMapStudio({
  nodes,
  edges,
  focusTopicId,
  initialMode = 'extract',
  mode,
  theme,
  onFocusTopicChange,
  onOpenCreator,
  onOpenTopic,
  onExportCapsule,
  onUseBridge,
  onSwitchSubmode,
}: Props) {
  const dossiers = useMemo(() => buildTopicAtlas(nodes, edges), [nodes, edges]);
  const exploreIndex = useMemo(() => buildExploreIndex(nodes, edges), [nodes, edges]);
  const [studioTab, setStudioTab] = useState<'extract' | 'bridge'>(initialMode);
  const [showPosts, setShowPosts] = useState(true);
  const [showCreators, setShowCreators] = useState(true);
  const [showScouts, setShowScouts] = useState(false);
  const [selectedMapNodeId, setSelectedMapNodeId] = useState<string | null>(null);
  const [bridgeFrom, setBridgeFrom] = useState(focusTopicId ?? dossiers[0]?.id ?? '');
  const [bridgeTo, setBridgeTo] = useState(dossiers[1]?.id ?? '');

  const resolvedFocusId = dossiers.some((item) => item.id === focusTopicId)
    ? focusTopicId!
    : dossiers[0]?.id ?? '';

  const map = useMemo(
    () => resolvedFocusId ? extractConceptMap(nodes, edges, resolvedFocusId, { showPosts, showCreators, showScouts }) : null,
    [edges, nodes, resolvedFocusId, showCreators, showPosts, showScouts],
  );

  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const mapNodeById = useMemo(() => new Map((map?.nodes ?? []).map((node) => [node.id, node])), [map]);
  const activeMapNode: ConceptMapNode | null = useMemo(
    () => (selectedMapNodeId ? mapNodeById.get(selectedMapNodeId) : null) ?? map?.nodes[0] ?? null,
    [map, mapNodeById, selectedMapNodeId],
  );
  const activeRawNode = activeMapNode ? nodeById.get(activeMapNode.sourceId) ?? null : null;

  const previewRoutes = useMemo(() => {
    if (!bridgeFrom || !bridgeTo || bridgeFrom === bridgeTo) return [];
    return findConceptBridges(exploreIndex, bridgeFrom, bridgeTo);
  }, [bridgeFrom, bridgeTo, exploreIndex]);

  const slugName = (map?.focus.label ?? 'concept-map').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  return (
    <section className="atlas-view maps-studio" aria-label="Concept Map Studio">
      <header className="atlas-header">
        <div>
          <p className="eyebrow">CONCEPT MAP STUDIO · EXTRACT &amp; BRIDGE</p>
          <h1>{studioTab === 'extract' ? (map ? `Concept Map: ${map.focus.label}` : 'Extract a concept map') : 'Visual Concept Bridges (A → B)'}</h1>
        </div>
        <div className="atlas-header-actions">
          <div className="desk-triage-tabs" role="tablist" aria-label="Map studio modes">
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === 'extract'}
              className={studioTab === 'extract' ? 'active' : ''}
              onClick={() => setStudioTab('extract')}
            >
              <PixelIcon name="maps" size={13} /> 2D Concept Map
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={studioTab === 'bridge'}
              className={studioTab === 'bridge' ? 'active' : ''}
              onClick={() => setStudioTab('bridge')}
            >
              <PixelIcon name="bridge" size={13} /> Bridge A → B
            </button>
            {onSwitchSubmode ? (
              <>
                <button type="button" onClick={() => onSwitchSubmode('explore')}>
                  <PixelIcon name="spark" size={13} /> Trail &amp; Research
                </button>
                <button type="button" onClick={() => onSwitchSubmode('globe')}>
                  <PixelIcon name="globe" size={13} /> 3D Globe
                </button>
              </>
            ) : null}
          </div>
        </div>
      </header>

      {studioTab === 'extract' ? (
        <>
          <div className="map-controls-bar">
            <label className="map-topic-picker">
              <span>FOCUS CONCEPT</span>
              <select
                value={resolvedFocusId}
                onChange={(event) => { onFocusTopicChange(event.target.value); setSelectedMapNodeId(null); }}
              >
                {dossiers.map((topic) => (
                  <option key={topic.id} value={topic.id}>
                    {topic.label} ({topic.bookmarkCount} saves)
                  </option>
                ))}
              </select>
            </label>

            <div className="map-layer-toggles" role="group" aria-label="Map layers">
              <button type="button" className={showPosts ? 'active' : ''} onClick={() => setShowPosts((v) => !v)}>Posts</button>
              <button type="button" className={showCreators ? 'active' : ''} onClick={() => setShowCreators((v) => !v)}>Creators</button>
              <button type="button" className={showScouts ? 'active scout' : ''} onClick={() => setShowScouts((v) => !v)}>Scout</button>
            </div>

            <div className="map-export-bar">
              <button
                type="button"
                className="atlas-action-btn"
                disabled={!map}
                onClick={() => { if (map) downloadFile(conceptMapToSvg(map, theme), `${slugName}-map.svg`, 'image/svg+xml;charset=utf-8'); }}
              >
                <PixelIcon name="export" size={13} /> Export SVG
              </button>
              <button
                type="button"
                className="atlas-action-btn"
                disabled={!map}
                onClick={() => { if (map) downloadFile(conceptMapToMarkdown(map), `${slugName}-map.md`, 'text/markdown;charset=utf-8'); }}
              >
                Export .md
              </button>
              <button type="button" className="atlas-action-btn" onClick={onExportCapsule}>
                .stimgraph
              </button>
            </div>
          </div>

          <div className="map-studio-split">
            <div className="map-canvas-frame">
              {map ? (
                <svg
                  className="concept-svg"
                  viewBox={`0 0 ${map.width} ${map.height}`}
                  role="img"
                  aria-label={`2D concept map centered on ${map.focus.label}`}
                >
                  <g className="concept-orbit-rings">
                    <ellipse cx={map.width / 2} cy={map.height / 2} rx={225} ry={162} />
                    <ellipse cx={map.width / 2} cy={map.height / 2} rx={390} ry={264} className="outer" />
                  </g>

                  <g className="concept-edges">
                    {map.edges.map((edge) => {
                      const a = mapNodeById.get(edge.from);
                      const b = mapNodeById.get(edge.to);
                      if (!a || !b) return null;
                      const lit = activeMapNode?.id === a.id || activeMapNode?.id === b.id;
                      const mx = (a.x + b.x) / 2;
                      const my = (a.y + b.y) / 2;
                      return (
                        <g key={edge.id}>
                          <line
                            x1={a.x}
                            y1={a.y}
                            x2={b.x}
                            y2={b.y}
                            className={`concept-edge ${edge.kind} ${b.kind} ${lit ? 'lit' : ''}`}
                          />
                          {edge.label ? (
                            <g transform={`translate(${mx}, ${my})`}>
                              <rect x={-11} y={-9} width={22} height={18} rx={9} className="edge-pill" />
                              <text textAnchor="middle" dy="0.35em" className="edge-pill-text">{edge.label}</text>
                            </g>
                          ) : null}
                        </g>
                      );
                    })}
                  </g>

                  <g className="concept-nodes">
                    {map.nodes.map((node) => {
                      const selected = activeMapNode?.id === node.id;
                      return (
                        <g
                          key={node.id}
                          transform={`translate(${node.x}, ${node.y})`}
                          className={`concept-node ${node.kind} ${selected ? 'selected' : ''}`}
                          onClick={() => setSelectedMapNodeId(node.id)}
                          onDoubleClick={() => {
                            if (node.kind === 'topic') {
                              onFocusTopicChange(node.sourceId);
                              setSelectedMapNodeId(null);
                            }
                          }}
                        >
                          {node.kind === 'scout' ? (
                            <rect x={-9} y={-9} width={18} height={18} transform="rotate(45)" className="node-shape" />
                          ) : (
                            <circle r={node.r} className="node-shape" />
                          )}
                          {node.kind === 'focus' || node.kind === 'topic' ? (
                            <circle r={4} className="node-core" />
                          ) : null}
                          <text y={node.r + 16} textAnchor="middle" className="node-label">
                            {node.shortLabel}
                          </text>
                        </g>
                      );
                    })}
                  </g>
                </svg>
              ) : (
                <div className="atlas-empty">
                  <PixelIcon name="maps" size={28} />
                  <h3>No topics available to map yet.</h3>
                </div>
              )}
              <div className="map-canvas-legend">
                <span>Click any node to read</span>
                <span>·</span>
                <span>Double-click a concept to re-center</span>
                {map ? (
                  <>
                    <span>·</span>
                    <span>{map.summary.concepts} concepts · {map.summary.posts} posts · {map.summary.creators} creators</span>
                  </>
                ) : null}
              </div>
            </div>

            <aside className="dossier-pane map-inspector" aria-label="Selected map node reader">
              {activeRawNode && activeMapNode ? (
                <>
                  <div className="dossier-hero">
                    <PixelSigil
                      seed={activeRawNode.id}
                      color={activeRawNode.kind === 'scout' ? 'var(--cyan-text)' : activeRawNode.color}
                      size={34}
                      variant={activeRawNode.kind === 'person' ? 'creator' : activeRawNode.kind === 'scout' ? 'scout' : 'topic'}
                    />
                    <div>
                      <p className="eyebrow">
                        {activeMapNode.kind === 'focus' ? 'FOCAL CONCEPT' : activeRawNode.kind === 'source' ? 'SAVED POST' : activeRawNode.kind.toUpperCase()} · {activeMapNode.meta}
                      </p>
                      <h2>{activeRawNode.label}</h2>
                    </div>
                  </div>

                  <p className="map-reader-prose">{activeRawNode.note}</p>
                  <p className="dossier-note">{activeRawNode.evidence}</p>

                  <div className="dossier-cta-row">
                    {activeRawNode.kind === 'topic' && activeRawNode.id !== resolvedFocusId ? (
                      <button
                        type="button"
                        className="atlas-primary-btn"
                        onClick={() => { onFocusTopicChange(activeRawNode.id); setSelectedMapNodeId(null); }}
                      >
                        <PixelIcon name="maps" size={14} /> Re-center map here
                      </button>
                    ) : null}
                    {activeRawNode.kind === 'topic' ? (
                      <button type="button" className="atlas-secondary-btn" onClick={() => onOpenTopic(activeRawNode.id)}>
                        Open topic dossier →
                      </button>
                    ) : null}
                    {activeRawNode.kind === 'person' ? (
                      <button
                        type="button"
                        className="atlas-secondary-btn"
                        onClick={() => onOpenCreator(parseCreatorIdentity(activeRawNode.label).handle)}
                      >
                        Find similar creators →
                      </button>
                    ) : null}
                    {activeRawNode.url ? (
                      <a className="atlas-secondary-btn" href={activeRawNode.url} target="_blank" rel="noreferrer">
                        <PixelIcon name="external" size={14} /> Open on X
                      </a>
                    ) : null}
                  </div>
                </>
              ) : null}
            </aside>
          </div>
        </>
      ) : (
        <div className="bridge-studio-wrap">
          {previewRoutes[0] ? (
            <div className="bridge-visual-strip" aria-label="Visual bridge route">
              {previewRoutes[0].conceptIds.map((conceptId, idx) => {
                const concept = nodeById.get(conceptId);
                const hop = previewRoutes[0].hops[idx];
                return (
                  <div key={conceptId} className="bridge-visual-step">
                    <button
                      type="button"
                      className="bridge-visual-node"
                      onClick={() => { onFocusTopicChange(conceptId); setStudioTab('extract'); }}
                    >
                      <PixelSigil seed={conceptId} color={concept?.color} size={20} variant="topic" />
                      <span>{concept?.label ?? conceptId}</span>
                    </button>
                    {hop ? (
                      <span className="bridge-visual-hop">
                        ── {hop.bookmarkIds.length} saved {hop.bookmarkIds.length === 1 ? 'post' : 'posts'} ──→
                      </span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
          <div className="bridge-picker-sync">
            <ConceptBridges
              index={exploreIndex}
              selectedId={resolvedFocusId}
              mode={mode}
              onUse={(route, question) => {
                setBridgeFrom(route.conceptIds[0] ?? bridgeFrom);
                setBridgeTo(route.conceptIds.at(-1) ?? bridgeTo);
                onUseBridge(route, question);
              }}
            />
          </div>
        </div>
      )}
    </section>
  );
}
