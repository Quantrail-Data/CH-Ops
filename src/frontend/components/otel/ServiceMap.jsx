// SPDX-License-Identifier: Apache-2.0
// ServiceMap.jsx - the Service Map page: a graph of services. An edge from A
// to B means a span of A is the parent of a span of B.
//
// Large maps stay fast in these ways: only the 50 busiest services show by
// default, React Flow draws only what is on screen, the nodes are memoized,
// the layout runs only when the data changes, and a large map uses a fast
// layout in columns (see serviceMapGraph.js).

import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { BaseEdge, ControlButton, Controls, EdgeLabelRenderer, Handle, MarkerType, MiniMap, Position, ReactFlow, ReactFlowProvider, getBezierPath, useReactFlow, useViewportStore } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import Icon from "../common/Icon.jsx";
import { Badge, Button, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { isLightTheme } from "../../utils/echarts.js";
import { useAuth, useConnection } from "../../App.jsx";
import OtelToolbar from "./OtelToolbar.jsx";
import { NoSourceYet, isSpanLogSource } from "./OtelTraces.jsx";
import { SqlButton } from "./TraceExplorer.jsx";
import { pickSource, rememberSource, useOtelSources, useThemeKey } from "./otelHooks.js";
import { DEFAULT_SERVICE_LIMIT, NODE_HEIGHT, NODE_WIDTH, OTHER_SERVICES, edgeId, showsPlainBoxes, edgeWidth, groupTopServices, layoutServiceGraph, neighbours, smoothPath } from "./serviceMapGraph.js";
import { formatDurationNs, formatPercent, formatRate, rangeForRequest, rateUnit, readTraceQuery, writeTraceQuery } from "./traceHelpers.js";
import "./otel.css";

// Above this many edges, the edges have no text, so the map stays readable.
const EDGE_LABEL_LIMIT = 120;
// The minimap helps on a medium map. On a very large map it draws all nodes
// again on each move, which makes panning slow, so it is not shown.
const MINIMAP_MIN_NODES = 40;
const MINIMAP_MAX_NODES = 300;
const ERROR_RATE_WARNING = 0.05;

// Space around the graph when it is fitted to the view, per side.
const FIT_VIEW_PADDING = "3.7%";

const ServiceNode = memo(function ServiceNode({ data }) {
  const { node, rate, unit, dimmed, selected } = data;
  const errorRate = node.spans ? node.errors / node.spans : 0;
  const classes = ["otel-map-node", selected ? "is-selected" : "", dimmed ? "is-dimmed" : "", errorRate >= ERROR_RATE_WARNING ? "has-errors" : ""];
  return (
    <div className={classes.join(" ")} title={node.service}>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="otel-map-node-name">
        {node.service === OTHER_SERVICES ? <Icon className="ti ti-stack-2" /> : null} {node.service}
        {node.grouped ? <span className="otel-muted"> ({node.grouped})</span> : null}
      </div>
      <div className="otel-map-node-stats">
        <span>{formatRate(rate, unit)}</span>
        <span className={errorRate >= ERROR_RATE_WARNING ? "otel-error-text" : ""}>{formatPercent(node.errors, node.spans)} err</span>
        <span>p95 {node.grouped ? "≤ " : ""}{formatDurationNs(node.p95)}</span>
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
});

// An edge along the points of the dagre layout, or a curve between the two
// nodes when the layout gives no points. Its text sits at the middle.
const RoutedEdge = memo(function RoutedEdge({ data, style, markerEnd, label, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }) {
  let path;
  let middle;
  if (data?.points?.length) {
    path = smoothPath(data.points);
    middle = data.points[Math.floor(data.points.length / 2)];
  } else {
    const [curve, labelX, labelY] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
    path = curve;
    middle = { x: labelX, y: labelY };
  }
  return (
    <>
      <BaseEdge path={path} style={style} markerEnd={markerEnd} />
      {label && (
        <EdgeLabelRenderer>
          <div className="otel-map-edge-label" style={{ transform: `translate(-50%, -50%) translate(${middle.x}px, ${middle.y}px)` }}>
            {label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
});

const NODE_TYPES = { service: ServiceNode };

function formatLocalTime(iso) {
  return new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
const EDGE_TYPES = { routed: RoutedEdge };

// The map in full screen, or back. The map body holds the map and the side
// panel, so both stay visible in full screen.
function useFullScreen(elementRef) {
  const [isFullScreen, setIsFullScreen] = useState(false);
  useEffect(() => {
    const update = () => setIsFullScreen(Boolean(elementRef.current) && document.fullscreenElement === elementRef.current);
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, [elementRef]);
  const toggle = () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else elementRef.current?.requestFullscreen?.();
  };
  return { isFullScreen, toggle };
}

function MapCanvas({ graph, positions, edgePoints, selected, onSelect, windowSeconds, unit, themeKey, fullScreen }) {
  const { fitView } = useReactFlow();
  const nodeCount = graph.nodes.length;
  // A class on the map, not a change of each node, so the nodes do not render again.
  const far = useViewportStore((state) => showsPlainBoxes(nodeCount, state.transform[2]));

  const related = useMemo(() => {
    if (!selected) return null;
    const names = new Set([selected]);
    for (const edge of graph.edges) {
      if (edge.source === selected) names.add(edge.target);
      if (edge.target === selected) names.add(edge.source);
    }
    return names;
  }, [graph, selected]);

  const flowNodes = useMemo(
    () =>
      graph.nodes.map((node) => ({
        id: node.service,
        type: "service",
        position: positions[node.service] || { x: 0, y: 0 },
        // The size is known, so React Flow does not wait to measure each node.
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        data: {
          node,
          rate: node.spans / windowSeconds,
          unit,
          selected: node.service === selected,
          dimmed: Boolean(related && !related.has(node.service)),
        },
      })),
    [graph, positions, selected, related, windowSeconds, unit],
  );

  const flowEdges = useMemo(() => {
    const maxCalls = Math.max(1, ...graph.edges.map((edge) => edge.calls));
    const showLabels = graph.edges.length <= EDGE_LABEL_LIMIT;
    // Many lines are lighter, so the nodes stay easy to see.
    const busy = !showLabels;
    return graph.edges.map((edge) => {
      const errorRate = edge.calls ? edge.errors / edge.calls : 0;
      const highlighted = selected && (edge.source === selected || edge.target === selected);
      const color = errorRate >= ERROR_RATE_WARNING ? "var(--color-danger)" : highlighted ? "var(--text-primary)" : "var(--text-muted)";
      return {
        id: edgeId(edge),
        type: "routed",
        source: edge.source,
        target: edge.target,
        data: { points: edgePoints[edgeId(edge)] },
        style: { stroke: color, strokeWidth: edgeWidth(edge.calls, maxCalls), opacity: selected && !highlighted ? 0.12 : busy ? 0.45 : 0.8 },
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 10, height: 10 },
        label: showLabels || highlighted ? `${formatRate(edge.calls / windowSeconds, unit)} · ${formatPercent(edge.errors, edge.calls)} err` : undefined,
      };
    });
  }, [graph, edgePoints, selected, windowSeconds, unit]);

  // The map is drawn again after a theme change and changes size in full
  // screen, so it is fitted again then too.
  useEffect(() => {
    const timer = setTimeout(() => fitView({ padding: FIT_VIEW_PADDING, maxZoom: 1.2 }), 30);
    return () => clearTimeout(timer);
  }, [graph, positions, fitView, themeKey, fullScreen.isFullScreen]);

  return (
    <ReactFlow
      key={themeKey}
      className={far ? "is-far" : ""}
      nodes={flowNodes}
      edges={flowEdges}
      nodeTypes={NODE_TYPES}
      edgeTypes={EDGE_TYPES}
      colorMode={isLightTheme() ? "light" : "dark"}
      onNodeClick={(event, node) => onSelect(node.id === selected ? null : node.id)}
      onPaneClick={() => onSelect(null)}
      nodesDraggable={false}
      nodesConnectable={false}
      elementsSelectable={false}
      minZoom={0.05}
      maxZoom={2}
      proOptions={{ hideAttribution: true }}
    >
      <Controls showInteractive={false} fitViewOptions={{ padding: FIT_VIEW_PADDING, maxZoom: 1.2 }}>
        <ControlButton onClick={fullScreen.toggle} title={fullScreen.isFullScreen ? "Exit full screen" : "Full screen"} aria-label={fullScreen.isFullScreen ? "Exit full screen" : "Full screen"}>
          <Icon className={fullScreen.isFullScreen ? "ti ti-minimize" : "ti ti-maximize"} />
        </ControlButton>
      </Controls>
      {graph.nodes.length > MINIMAP_MIN_NODES && graph.nodes.length <= MINIMAP_MAX_NODES && <MiniMap pannable zoomable nodeColor="var(--text-muted)" style={{ width: 160, height: 110 }} />}
    </ReactFlow>
  );
}

function ServicePanel({ service, graph, windowSeconds, unit, sourceId, onClose }) {
  const navigate = useNavigate();
  const node = graph.nodes.find((item) => item.service === service);
  if (!node) return null;
  const { callers, called } = neighbours(graph.edges, service);
  const list = (edges, nameOf) =>
    edges.slice(0, 15).map((edge) => (
      <tr key={nameOf(edge)}>
        <td className="otel-ellipsis" title={nameOf(edge)}>{nameOf(edge)}</td>
        <td className="otel-number">{formatRate(edge.calls / windowSeconds, unit)}</td>
        <td className="otel-number">{formatPercent(edge.errors, edge.calls)}</td>
        <td className="otel-number">{formatDurationNs(edge.p95)}</td>
      </tr>
    ));
  const table = (title, edges, nameOf) => (
    <div className="otel-detail-block">
      <div className="otel-detail-title">{title} <span className="otel-muted">({edges.length})</span></div>
      {edges.length ? (
        <table className="otel-kv-table">
          <thead><tr><th>Service</th><th className="otel-number">Rate</th><th className="otel-number">Err</th><th className="otel-number">p95</th></tr></thead>
          <tbody>{list(edges, nameOf)}</tbody>
        </table>
      ) : (
        <div className="otel-muted otel-small">None</div>
      )}
    </div>
  );
  return (
    <div className="card otel-map-panel">
      <div className="otel-section-title">
        <span className="otel-ellipsis" title={service}>{service}</span>
        <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close"><Icon className="ti ti-x" /></Button>
      </div>
      <div className="otel-span-facts">
        <span className="otel-muted">Rate</span><span>{formatRate(node.spans / windowSeconds, unit)}</span>
        <span className="otel-muted">Errors</span><span>{formatPercent(node.errors, node.spans)}</span>
        <span className="otel-muted">p95</span><span>{formatDurationNs(node.p95)}</span>
      </div>
      {service !== OTHER_SERVICES && (
        <Button variant="secondary" size="sm" onClick={() => navigate(`/otel/traces?${writeTraceQuery({ sourceId, filters: { service } })}`)}>
          <Icon className="ti ti-list-tree" /> Show its spans
        </Button>
      )}
      {table("Called by", callers, (edge) => edge.source)}
      {table("Calls", called, (edge) => edge.target)}
    </div>
  );
}

export default function ServiceMap() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { auth } = useAuth();
  const { selectedClusterId } = useConnection();
  const { model, sources: traceSources, error: sourcesError } = useOtelSources(selectedClusterId, "traces");
  const themeKey = useThemeKey();
  const mapBodyRef = useRef(null);
  const fullScreen = useFullScreen(mapBodyRef);
  const [refreshKey, setRefreshKey] = useState(0);
  const [result, setResult] = useState({ data: null, error: null, loading: false });
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState(null);

  const sources = useMemo(() => traceSources?.filter((source) => !isSpanLogSource(source)), [traceSources]);
  const query = useMemo(() => readTraceQuery(searchParams), [searchParams]);
  const source = pickSource(sources, query.sourceId);
  const isAdmin = auth?.role === "admin" || auth?.role === "superadmin";
  const rangeKey = JSON.stringify(query.range);

  useEffect(() => {
    if (!source) return undefined;
    let cancelled = false;
    setResult((previous) => ({ ...previous, loading: true, error: null }));
    setSelected(null);
    apiFetch("/api/otel/traces/service-map", { method: "POST", body: JSON.stringify({ sourceId: source.id, range: rangeForRequest(query.range) }) })
      .then((data) => !cancelled && setResult({ data, error: null, loading: false }))
      .catch((error) => !cancelled && setResult({ data: null, error: error.message, loading: false }));
    return () => {
      cancelled = true;
    };
  }, [source?.id, rangeKey, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps -- The range object changes on each render; its text does not.

  const graph = useMemo(() => {
    if (!result.data) return null;
    if (showAll) return { nodes: result.data.nodes, edges: result.data.edges, otherCount: 0 };
    return groupTopServices(result.data.nodes, result.data.edges, DEFAULT_SERVICE_LIMIT);
  }, [result.data, showAll]);

  // The layout runs only when the graph changes, not on zoom, pan or a click.
  const layout = useMemo(() => {
    if (!graph) return null;
    const started = performance.now();
    const result = layoutServiceGraph(graph.nodes, graph.edges);
    return { graph, ...result, milliseconds: Math.round(performance.now() - started) };
  }, [graph]);

  if (sourcesError) {
    return (
      <div className="page-content">
        <Notice tone="danger">{sourcesError}</Notice>
      </div>
    );
  }
  if (!sources || !model) {
    return (
      <div className="page-content">
        <div className="loading-spinner" />
      </div>
    );
  }

  const data = result.data;
  const windowSeconds = (data?.window?.minutes || 60) * 60;
  const ready = Boolean(layout);
  const unit = rateUnit((data?.nodes || []).map((node) => node.spans / windowSeconds));

  return (
    <div className="page-content">
      <div className="section-header">
        <h2 className="section-title"><Icon className="ti ti-topology-ring-3" /> Service Map</h2>
        {source && (
          <OtelToolbar
            sources={sources}
            sourceId={source.id}
            onSourceChange={(id) => {
              rememberSource(id);
              setSearchParams(writeTraceQuery({ sourceId: id, range: query.range }));
            }}
            range={query.range}
            onRangeChange={(range) => setSearchParams(writeTraceQuery({ sourceId: source.id, range }))}
            maxRangeMinutes={model.limits.maxRangeMinutes}
            defaultMinutes={model.limits.defaultRangeMinutes}
            onRefresh={() => setRefreshKey((value) => value + 1)}
          />
        )}
      </div>

      {!source && <NoSourceYet isAdmin={isAdmin} what="traces from services" />}
      {result.error && <Notice tone="danger">{result.error}</Notice>}

      {source && data && (
        <>
          <div className="otel-map-bar">
            <span className="otel-muted otel-small">
              {data.nodes.length.toLocaleString()} services, {data.edges.length.toLocaleString()} links
              {data.window.shortened && !data.window.movedToNewestSpan && `, in the last ${data.window.minutes} minutes of the range (the longest service map window)`}
              {data.window.movedToNewestSpan &&
                `, in the ${data.window.minutes} minutes up to the newest span (${formatLocalTime(data.window.to)}). The end of the range has no spans.`}
            </span>
            {data.sampleRatio && (
              <Badge tone="warning" title="The window has many spans, so CHOps read a sample of the traces and scaled the counts.">
                Estimate from {formatPercent(data.sampleRatio, 1)} of traces
              </Badge>
            )}
            <span className="otel-mapping-actions">
              {graph?.otherCount > 0 && (
                <Button variant="secondary" size="sm" onClick={() => setShowAll(true)}>Show all {data.nodes.length.toLocaleString()} services</Button>
              )}
              {showAll && data.nodes.length > DEFAULT_SERVICE_LIMIT && (
                <Button variant="secondary" size="sm" onClick={() => setShowAll(false)}>Show the top {DEFAULT_SERVICE_LIMIT}</Button>
              )}
              <SqlButton sql={data.sql?.edges} label="Open the links query in the SQL editor" />
            </span>
          </div>
          {data.nodes.length === 0 ? (
            <div className="empty-state" style={{ padding: 40 }}>
              <p>No spans in this time range.</p>
              {data.window.newestSpan && (
                <>
                  <p className="otel-muted otel-small">The newest span is from {formatLocalTime(data.window.newestSpan)}.</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const to = new Date(Date.parse(data.window.newestSpan) + 1000);
                      const from = new Date(to.getTime() - data.window.minutes * 60000);
                      setSearchParams(writeTraceQuery({ sourceId: source.id, range: { from: from.toISOString(), to: to.toISOString() } }));
                    }}
                  >
                    Show the {data.window.minutes} minutes up to it
                  </Button>
                </>
              )}
            </div>
          ) : (
            <div ref={mapBodyRef} className={`otel-map-body ${selected ? "has-panel" : ""}`}>
              <div className="card otel-map-canvas" data-node-count={graph?.nodes.length} data-layout-ms={layout?.milliseconds}>
                {ready ? (
                  <ReactFlowProvider>
                    <MapCanvas graph={layout.graph} positions={layout.positions} edgePoints={layout.edgePoints} selected={selected} onSelect={setSelected} windowSeconds={windowSeconds} unit={unit} themeKey={themeKey} fullScreen={fullScreen} />
                  </ReactFlowProvider>
                ) : (
                  <div className="loading-spinner" />
                )}
              </div>
              {selected && ready && (
                <ServicePanel service={selected} graph={layout.graph} windowSeconds={windowSeconds} unit={unit} sourceId={source.id} onClose={() => setSelected(null)} />
              )}
            </div>
          )}
        </>
      )}
      {source && !data && !result.error && <div className="loading-spinner" />}
    </div>
  );
}
