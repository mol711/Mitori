import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowRight, ArrowUpRight, FileCode2, Folder, GitBranch, Globe, Layers, Maximize2, Network, Search, Terminal, Workflow, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { FolderNode, RelationEdge, WorkspaceCodeAnalysis } from '../../shared/types.js';
import { CAPABILITY_COLORS, CAPABILITY_LABELS } from '../lib/format.js';
import type { Lang } from '../lib/i18n.js';
import { buildRelationships, layoutRelationships, type RelationshipNode } from '../lib/relationships.js';
import '../styles/relations.css';

interface FlowGraphViewProps {
  allFolders: FolderNode[]; edges: RelationEdge[]; codeAnalysis?: WorkspaceCodeAnalysis;
  visibleRootIds: string[]; selectedId: string;
  onSelectFolder: (node: FolderNode) => void; onInspectFolder: (node: FolderNode) => void; lang: Lang;
}
type Tab = 'deps' | 'flows' | 'bridges';
const text = {
  ja: {
    title: 'コードのつながり', subtitle: '構造を見渡し、依存をたどる', deps: '依存関係', flows: 'フロー推定', bridges: 'API連携',
    files: 'ファイル', folders: 'フォルダ', search: '名前・パスで検索', explorer: 'エクスプローラー', all: '全体', near: '選択周辺',
    runtime: '実行時', types: '型のみ', api: 'API', circular: '循環', references: '参照先', dependents: '参照元',
    details: '選択した対象', noSelection: 'ファイルを選択すると、つながりがここに表示されます。', empty: '一致する対象がありません',
    isolated: '未参照の候補', noLinks: '検出された関係はありません', inspect: 'フォルダの詳細を見る', fit: '画面に収める',
    zoomIn: '拡大', zoomOut: '縮小', reset: '倍率をリセット', static: '静的解析による推定です。実際の実行順序や未使用の確定を示すものではありません。',
    drag: '背景をドラッグして移動', limited: '表示上限120件。検索か「選択周辺」で絞り込めます。',
    external: '別ルート', flowEmpty: '入口は検出されませんでした', bridgeEmpty: 'API連携は検出されませんでした', steps: 'ステップ',
    clear: '検索をクリア', scope: '選択したルートに関係するAPI連携を表示しています。',
  },
  en: {
    title: 'Explore connections', subtitle: 'See the structure. Follow the dependencies.', deps: 'Dependencies', flows: 'Inferred flows', bridges: 'API bridges',
    files: 'Files', folders: 'Folders', search: 'Search names and paths', explorer: 'Explorer', all: 'Overview', near: 'Neighborhood',
    runtime: 'Runtime', types: 'Type only', api: 'API', circular: 'Cycle', references: 'Dependencies', dependents: 'Dependents',
    details: 'Selected item', noSelection: 'Select a file to explore its connections.', empty: 'No matching items',
    isolated: 'Possibly unreferenced', noLinks: 'No connections detected', inspect: 'Inspect folder', fit: 'Fit to view',
    zoomIn: 'Zoom in', zoomOut: 'Zoom out', reset: 'Reset zoom', static: 'Inferred from static analysis. This is not execution order or proof that code is unused.',
    drag: 'Drag the background to pan', limited: 'Showing up to 120 items. Search or use Neighborhood to narrow the view.',
    external: 'Other root', flowEmpty: 'No entry points detected', bridgeEmpty: 'No API bridges detected', steps: 'steps',
    clear: 'Clear search', scope: 'API bridges connected to the selected roots are shown.',
  },
};

export function FlowGraphView({ allFolders, edges, codeAnalysis, visibleRootIds, selectedId, onSelectFolder, onInspectFolder, lang }: FlowGraphViewProps) {
  const s = text[lang];
  const markerPrefix = useId().replace(/:/g, '');
  const [tab, setTab] = useState<Tab>('deps');
  const [mode, setMode] = useState<'file' | 'folder'>('file');
  const [query, setQuery] = useState('');
  const [neighborhood, setNeighborhood] = useState(false);
  const [hopDepth, setHopDepth] = useState<1 | 2 | 3>(1);
  const [showTypes, setShowTypes] = useState(true);
  const [selection, setSelection] = useState('');
  const [selectedFlow, setSelectedFlow] = useState('');
  const [zoom, setZoom] = useState(1);
  const viewport = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; pointer: number } | null>(null);
  const folderById = useMemo(() => new Map(allFolders.map(f => [f.id, f])), [allFolders]);
  const scope = useMemo(() => new Set(visibleRootIds), [visibleRootIds]);
  const rootNames = useMemo(() => new Map(allFolders.filter(f => f.depth === 0).map(f => [f.rootId, f.name])), [allFolders]);
  const graph = useMemo(() => {
    const model = buildRelationships(mode, allFolders, edges, codeAnalysis);
    const nodes = model.nodes.filter(n => scope.has(n.rootId));
    const ids = new Set(nodes.map(n => n.id));
    return { nodes, edges: model.edges.filter(e => ids.has(e.from) && ids.has(e.to) && (showTypes || e.kind !== 'type')) };
  }, [mode, allFolders, edges, codeAnalysis, scope, showTypes]);
  const nodeById = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [graph.nodes]);
  const counts = useMemo(() => {
    const result = new Map(graph.nodes.map(n => [n.id, { incoming: 0, outgoing: 0 }]));
    for (const edge of graph.edges) { result.get(edge.from)!.outgoing++; result.get(edge.to)!.incoming++; }
    return result;
  }, [graph]);
  const selected = nodeById.get(selection) ?? (mode === 'folder' ? nodeById.get(selectedId) : undefined);
  const incoming = useMemo(() => graph.edges.filter(e => e.to === selected?.id), [graph.edges, selected]);
  const outgoing = useMemo(() => graph.edges.filter(e => e.from === selected?.id), [graph.edges, selected]);
  const connected = useMemo(() => {
    const visited = new Set<string>();
    if (!selected?.id) return visited;
    visited.add(selected.id);
    let frontier = [selected.id];
    for (let hop = 0; hop < hopDepth && frontier.length > 0; hop++) {
      const nextFrontier: string[] = [];
      for (const cur of frontier) {
        for (const edge of graph.edges) {
          const peer = edge.from === cur ? edge.to : edge.to === cur ? edge.from : null;
          if (peer && !visited.has(peer)) {
            visited.add(peer);
            nextFrontier.push(peer);
          }
        }
      }
      frontier = nextFrontier;
    }
    return visited;
  }, [selected, graph.edges, hopDepth]);
  const matchingNodes = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return graph.nodes.filter(n => !needle || `${n.path} ${n.language} ${rootNames.get(n.rootId)}`.toLowerCase().includes(needle))
      .sort((a, b) => a.path.localeCompare(b.path) || a.id.localeCompare(b.id));
  }, [graph.nodes, query, rootNames]);
  const displayGraph = useMemo(() => {
    const candidates = matchingNodes.filter(n => !neighborhood || !selected || connected.has(n.id));
    const nodes = candidates.slice(0, 120);
    if (selected && candidates.some(n => n.id === selected.id) && !nodes.some(n => n.id === selected.id)) nodes[nodes.length - 1] = selected;
    const ids = new Set(nodes.map(n => n.id));
    return { nodes, edges: graph.edges.filter(e => ids.has(e.from) && ids.has(e.to)), limited: candidates.length > nodes.length };
  }, [matchingNodes, neighborhood, selected, connected, graph.edges]);
  const layout = useMemo(() => layoutRelationships(displayGraph), [displayGraph]);
  const flows = useMemo(() => (codeAnalysis?.flows ?? []).filter(f => scope.has(f.rootId)), [codeAnalysis, scope]);
  const activeFlow = flows.find(f => f.id === selectedFlow) ?? flows[0];
  const bridges = useMemo(() => (codeAnalysis?.apiBridges ?? []).filter(b => scope.has(b.clientRootId) || scope.has(b.serverRootId)), [codeAnalysis, scope]);
  const choose = (node: RelationshipNode) => {
    setSelection(node.id);
    if (query && !node.path.toLowerCase().includes(query.trim().toLowerCase())) setQuery('');
    const folder = folderById.get(node.folderId);
    if (folder) onSelectFolder(folder);
  };
  const jumpToFile = (folderId: string, fileRelPath: string) => {
    const file = Object.values(codeAnalysis?.files ?? {}).find(f => f.folderId === folderId && f.fileRelPath === fileRelPath);
    const folder = folderById.get(folderId);
    if (!file || !scope.has(file.rootId)) return;
    setMode('file'); setSelection(file.fileKey); setTab('deps'); setQuery(''); setNeighborhood(true);
    if (folder) onSelectFolder(folder);
  };
  const fit = () => {
    if (!viewport.current) return;
    setZoom(Math.max(0.25, Math.min(1, (viewport.current.clientWidth - 32) / layout.width, (viewport.current.clientHeight - 32) / layout.height)));
    viewport.current.scrollTo({ left: 0, top: 0 });
  };
  const edgeColor = (kind: string, circular: boolean) => circular ? 'var(--danger)' : kind === 'api' ? 'var(--relation-api)' : kind === 'type' ? 'var(--text-muted)' : 'var(--accent)';
  const NodeIcon = mode === 'file' ? FileCode2 : Folder;
  const coverage = codeAnalysis?.coverage;
  const hasLimits = coverage && (coverage.omittedFiles + coverage.truncatedFiles + coverage.unreadableFiles + coverage.omittedFlows + coverage.limitedFlows > 0);
  useEffect(() => {
    const position = selected && layout.positions.get(selected.id);
    const current = viewport.current;
    if (!position || !current) return;
    const frame = requestAnimationFrame(() => current.scrollTo({
      left: Math.max(0, (position.x + layout.nodeWidth / 2) * zoom - current.clientWidth / 2),
      top: Math.max(0, (position.y + layout.nodeHeight / 2) * zoom - current.clientHeight / 2),
    }));
    return () => cancelAnimationFrame(frame);
  }, [selected, layout, zoom]);

  return <section className="relations" aria-label={s.title}>
    <header className="relations-header">
      <div className="relations-heading"><span className="relations-emblem"><Network size={21} /></span><div><h1>{s.title}</h1><p>{s.subtitle}</p></div></div>
      <nav className="relations-tabs" aria-label={s.title}>
        {([{ id: 'deps', label: s.deps, icon: GitBranch, count: graph.edges.length }, { id: 'flows', label: s.flows, icon: Workflow, count: flows.length }, { id: 'bridges', label: s.bridges, icon: Globe, count: bridges.length }] as const).map(item => <button type="button" key={item.id} className={tab === item.id ? 'active' : ''} aria-pressed={tab === item.id} onClick={() => setTab(item.id)}><item.icon size={15} />{item.label}<span>{item.count}</span></button>)}
      </nav>
    </header>
    {coverage && <div className={`relations-coverage ${hasLimits ? 'limited' : ''}`}><span>{lang === 'ja' ? 'ワークスペース全体の解析' : 'Workspace analysis'} <strong>{coverage.analyzedFiles} / {coverage.eligibleFiles}</strong> {s.files}</span>{hasLimits && <span>{lang === 'ja'
      ? `省略 ${coverage.omittedFiles} · 部分読込 ${coverage.truncatedFiles} · 読取不可 ${coverage.unreadableFiles} · フロー省略 ${coverage.omittedFlows} · フロー打切り ${coverage.limitedFlows}`
      : `${coverage.omittedFiles} omitted · ${coverage.truncatedFiles} partial · ${coverage.unreadableFiles} unreadable · ${coverage.omittedFlows} omitted flows · ${coverage.limitedFlows} limited flows`}</span>}</div>}
    {tab === 'deps' && <div className="relations-workbench">
      <aside className="relations-explorer">
        <div className="relations-explorer-head"><span>{s.explorer}</span><span className="relation-count">{matchingNodes.length}</span></div>
        <div className="relations-mode" aria-label={s.explorer}><button type="button" className={mode === 'file' ? 'active' : ''} aria-pressed={mode === 'file'} onClick={() => { setMode('file'); setSelection(''); }}><FileCode2 size={14} />{s.files}</button><button type="button" className={mode === 'folder' ? 'active' : ''} aria-pressed={mode === 'folder'} onClick={() => { setMode('folder'); setSelection(''); }}><Folder size={14} />{s.folders}</button></div>
        <div className="relations-search"><Search size={15} /><input aria-label={s.search} placeholder={s.search} value={query} onChange={e => setQuery(e.target.value)} />{query && <button type="button" aria-label={s.clear} onClick={() => setQuery('')}><X size={13} /></button>}</div>
        <div className="relations-file-list">
          {matchingNodes.map(node => <button type="button" key={node.id} className={`relations-file ${selected?.id === node.id ? 'active' : ''}`} aria-pressed={selected?.id === node.id} onClick={() => choose(node)} title={`${rootNames.get(node.rootId)}/${node.path}`}><NodeIcon size={16} /><span className="relations-file-name"><strong>{node.label}</strong><small>{node.path === node.label ? rootNames.get(node.rootId) : node.path.slice(0, node.path.lastIndexOf('/')) || rootNames.get(node.rootId)}</small></span><span className="relations-file-degree">{counts.get(node.id)!.incoming + counts.get(node.id)!.outgoing}</span></button>)}
          {!matchingNodes.length && <div className="relations-empty compact"><Search size={22} /><p>{s.empty}</p></div>}
        </div>
        <div className="relations-explorer-foot"><Layers size={13} />{rootNames.size > 1 ? `${scope.size} / ${rootNames.size}` : rootNames.values().next().value} · {graph.nodes.length} {mode === 'file' ? s.files : s.folders}</div>
      </aside>
      <div className="relations-canvas">
        <div className="relations-canvas-toolbar"><div className="relations-mode compact"><button type="button" className={!neighborhood ? 'active' : ''} aria-pressed={!neighborhood} onClick={() => setNeighborhood(false)}>{s.all}</button><button type="button" disabled={!selected} className={neighborhood ? 'active' : ''} aria-pressed={neighborhood} onClick={() => setNeighborhood(true)}>{s.near}</button></div>{neighborhood && selected && <div className="relations-mode compact" aria-label={lang === 'ja' ? '探索進度' : 'Hop depth'}>{([1, 2, 3] as const).map(h => <button key={h} type="button" className={hopDepth === h ? 'active' : ''} aria-pressed={hopDepth === h} onClick={() => setHopDepth(h)}>+{h}</button>)}</div>}{mode === 'file' && <label className="relations-toggle"><input type="checkbox" checked={showTypes} onChange={e => setShowTypes(e.target.checked)} />{s.types}</label>}<span className="relations-displayed">{displayGraph.nodes.length} / {graph.nodes.length}</span></div>
        <div ref={viewport} className="relations-viewport" onPointerDown={e => {
          if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
          const current = e.currentTarget;
          drag.current = { x: e.clientX, y: e.clientY, left: current.scrollLeft, top: current.scrollTop, pointer: e.pointerId };
          current.setPointerCapture(e.pointerId); current.classList.add('dragging');
        }} onPointerMove={e => {
          if (!drag.current || drag.current.pointer !== e.pointerId) return;
          e.currentTarget.scrollLeft = drag.current.left - (e.clientX - drag.current.x);
          e.currentTarget.scrollTop = drag.current.top - (e.clientY - drag.current.y);
        }} onPointerUp={e => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
          drag.current = null; e.currentTarget.classList.remove('dragging');
        }} onPointerCancel={e => { drag.current = null; e.currentTarget.classList.remove('dragging'); }}>
          {displayGraph.nodes.length ? <div className="relations-stage-size" style={{ width: layout.width * zoom, height: layout.height * zoom }}><div className="relations-stage" style={{ width: layout.width, height: layout.height, transform: `scale(${zoom})` }}>
            <svg width={layout.width} height={layout.height} className="relations-wires" aria-hidden="true"><defs>{['import', 'type', 'api', 'cycle'].map(kind => <marker key={kind} id={`${markerPrefix}-${kind}`} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M 0 0 L 8 4 L 0 8 z" fill={edgeColor(kind, kind === 'cycle')} /></marker>)}</defs>
              {displayGraph.edges.map(edge => {
                const from = layout.positions.get(edge.from)!, to = layout.positions.get(edge.to)!;
                const sameColumn = from.x === to.x, startX = from.x + layout.nodeWidth, startY = from.y + layout.nodeHeight / 2;
                const endX = sameColumn ? to.x + layout.nodeWidth : to.x, endY = to.y + layout.nodeHeight / 2;
                const distance = Math.max(56, Math.abs(endX - startX) * 0.5);
                const d = sameColumn ? `M ${startX} ${startY} C ${startX + 42} ${startY}, ${endX + 42} ${endY}, ${endX} ${endY}` : `M ${startX} ${startY} C ${startX + distance} ${startY}, ${endX - distance} ${endY}, ${endX} ${endY}`;
                const emphasized = edge.from === selected?.id || edge.to === selected?.id;
                return <path key={edge.id} d={d} fill="none" stroke={edgeColor(edge.kind, edge.circular)} strokeWidth={emphasized ? 2.5 : 1.5} opacity={selected && !emphasized ? 0.13 : emphasized ? 0.95 : 0.45} strokeDasharray={edge.kind === 'type' ? '3 5' : edge.kind === 'api' ? '8 5' : undefined} markerEnd={`url(#${markerPrefix}-${edge.circular ? 'cycle' : edge.kind})`} />;
              })}
            </svg>
            {displayGraph.nodes.map(node => {
              const position = layout.positions.get(node.id)!, degree = counts.get(node.id)!;
              return <button type="button" key={node.id} className={`relation-node ${selected?.id === node.id ? 'selected' : ''} ${selected && !connected.has(node.id) ? 'dimmed' : ''}`} aria-pressed={selected?.id === node.id} title={`${rootNames.get(node.rootId)}/${node.path}`} onClick={() => choose(node)} style={{ left: position.x, top: position.y, width: layout.nodeWidth, height: layout.nodeHeight }}><div className="relation-node-head"><span className="relation-node-icon"><NodeIcon size={17} /></span><strong>{node.label}</strong><span className="relation-node-port input" /><span className="relation-node-port output" /></div><div className="relation-node-path">{node.path === node.label ? rootNames.get(node.rootId) : node.path}</div><div className="relation-node-foot"><span>{node.language || '—'}</span><span><ArrowDownLeft size={11} />{degree.incoming}<ArrowUpRight size={11} />{degree.outgoing}</span></div></button>;
            })}
          </div></div> : <div className="relations-empty"><Network size={36} /><h2>{s.empty}</h2><p>{query || s.noLinks}</p></div>}
        </div>
        <div className="relations-canvas-footer"><div className="relations-legend"><span><i className="runtime" />{s.runtime}</span>{showTypes && mode === 'file' && <span><i className="type" />{s.types}</span>}<span><i className="api" />{s.api}</span><span><i className="cycle" />{s.circular}</span></div><span className="relations-pan-hint">{s.drag}</span></div>
        <div className="relations-zoom"><button type="button" aria-label={s.zoomOut} disabled={zoom <= 0.25} onClick={() => setZoom(z => Math.max(0.25, z - 0.15))}><ZoomOut size={17} /></button><button type="button" className="relations-zoom-value" aria-label={s.reset} onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button><button type="button" aria-label={s.zoomIn} disabled={zoom >= 1.75} onClick={() => setZoom(z => Math.min(1.75, z + 0.15))}><ZoomIn size={17} /></button><span /><button type="button" aria-label={s.fit} title={s.fit} onClick={fit}><Maximize2 size={16} /></button></div>
        {displayGraph.limited && <div className="relations-limit">{s.limited}</div>}
      </div>
      <aside className="relations-detail"><div className="relations-detail-label">{s.details}</div>
        {selected ? <><span className="relations-detail-icon"><NodeIcon size={24} /></span><h2>{selected.label}</h2><p className="relations-detail-path">{rootNames.get(selected.rootId)}/{selected.path}</p><div className="relations-tags"><span>{selected.language}</span>{selected.orphan && <span className="candidate">{s.isolated}</span>}</div><div className="relations-metrics"><div><strong>{incoming.length}</strong><span>{s.dependents}</span></div><div><strong>{outgoing.length}</strong><span>{s.references}</span></div></div><div className="relations-tags">{selected.capabilities.map(cap => <span key={cap} style={{ color: CAPABILITY_COLORS[cap] }}>{CAPABILITY_LABELS[cap][lang]}</span>)}</div>
          {[{ label: s.references, items: outgoing, incoming: false }, { label: s.dependents, items: incoming, incoming: true }].map(group => <div className="relations-connection-group" key={group.label}><h3>{group.incoming ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}{group.label}<span>{group.items.length}</span></h3>{group.items.length ? group.items.map(edge => {
            const peer = nodeById.get(group.incoming ? edge.from : edge.to)!;
            return <button type="button" key={edge.id} className="relations-connection" onClick={() => choose(peer)} title={`${peer.path}${edge.label ? ` · ${edge.label}` : ''}`}><span className={`relations-edge-dot ${edge.circular ? 'cycle' : edge.kind}`} /><span><strong>{peer.label}</strong><small>{edge.label || peer.path}</small></span><ArrowRight size={13} /></button>;
          }) : <p className="relations-none">{s.noLinks}</p>}</div>)}
          <button type="button" className="relations-inspect" onClick={() => { const folder = folderById.get(selected.folderId); if (folder) onInspectFolder(folder); }}><Folder size={14} />{s.inspect}<ArrowUpRight size={14} /></button>
        </> : <div className="relations-empty compact"><GitBranch size={30} /><p>{s.noSelection}</p></div>}
        <p className="relations-analysis-note">{s.static}</p>
      </aside>
    </div>}
    {tab === 'flows' && <div className="relations-flow-workbench"><aside className="relations-flow-list">{flows.map(flow => <button type="button" key={flow.id} className={activeFlow?.id === flow.id ? 'active' : ''} onClick={() => setSelectedFlow(flow.id)}>{flow.kind === 'http-endpoint' ? <Globe size={16} /> : flow.kind === 'ui-entry' ? <Workflow size={16} /> : <Terminal size={16} />}<span><strong>{flow.label}</strong><small>{flow.entryFileRelPath}</small></span><span>{flow.steps.length}</span></button>)}</aside><div className="relations-flow-content"><p className="relations-analysis-note">{s.static}</p>{activeFlow ? <><div className="relations-section-title"><h2>{activeFlow.label}</h2><span>{activeFlow.steps.length} {s.steps}</span></div><div className="relations-flow-steps">{activeFlow.steps.map((step, i) => <button type="button" key={`${step.fileRelPath}-${i}`} style={{ marginLeft: Math.min(step.depth, 4) * 22 }} disabled={!scope.has(folderById.get(step.folderId)?.rootId ?? "")} onClick={() => jumpToFile(step.folderId, step.fileRelPath)}><span className="relations-step-number">{i + 1}</span><span><strong>{step.symbol}</strong><small>{step.fileRelPath}</small></span><span className="relations-via">{step.via}</span></button>)}</div></> : <div className="relations-empty"><Workflow size={36} /><h2>{s.flowEmpty}</h2></div>}</div></div>}
    {tab === 'bridges' && <div className="relations-bridge-content"><p className="relations-analysis-note">{s.scope}</p>{bridges.length ? <div className="relations-bridge-grid">{bridges.map((bridge, i) => <article className="relations-bridge-card" key={`${bridge.method}-${bridge.routePath}-${i}`}><div className="relations-bridge-route"><span>{bridge.method}</span><code>{bridge.routePath}</code></div>{[{ id: bridge.clientFolderId, file: bridge.clientFileRelPath, root: bridge.clientRootId, label: 'CLIENT' }, { id: bridge.serverFolderId, file: bridge.serverFileRelPath, root: bridge.serverRootId, label: 'SERVER' }].map((end, j) => <div key={end.label}>{j === 1 && <ArrowDownLeft className="relations-bridge-arrow" size={18} />}<button type="button" disabled={!scope.has(end.root)} onClick={() => jumpToFile(end.id, end.file)}><span>{end.label}{!scope.has(end.root) ? ` · ${s.external}` : ''}</span><strong>{end.file}</strong><small>{rootNames.get(end.root)}</small></button></div>)}</article>)}</div> : <div className="relations-empty"><Globe size={36} /><h2>{s.bridgeEmpty}</h2></div>}</div>}
  </section>;
}
