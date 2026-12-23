// SPDX-License-Identifier: Apache-2.0
// TraceView.jsx - one trace: a summary, the waterfall of its spans, and the
// details of the selected span.

import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import Icon from "../common/Icon.jsx";
import { Button, KpiCard, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { chartPalette } from "../../utils/echarts.js";
import SpanDetails from "./SpanDetails.jsx";
import WaterfallChart from "./WaterfallChart.jsx";
import { SqlButton } from "./TraceExplorer.jsx";
import { ancestorIds, criticalPath, errorSpanIds, formatDurationMs, serviceColors, traceSummary, visibleRows, waterfallRows } from "./traceHelpers.js";
import { writeLogQuery } from "./logHelpers.js";

// The source to read the logs of a trace from: this source when it has logs,
// else the first source of the cluster that has logs.
export function logSourceFor(source, sources) {
  const hasLogs = (item) => item?.mappings.some((mapping) => mapping.part === "logs");
  if (hasLogs(source)) return source;
  return sources.find(hasLogs) || null;
}

const LOG_MARGIN_MS = 5 * 60 * 1000;

export default function TraceView({ source, allSources = [], traceId, around, refreshKey, themeKey }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [state, setState] = useState({ data: null, error: null });
  // "span" in the URL selects a span, for example after "Open" on a link.
  const [selectedId, setSelectedId] = useState(() => new URLSearchParams(location.search).get("span"));

  useEffect(() => {
    let cancelled = false;
    setState({ data: null, error: null });
    const query = new URLSearchParams({ sourceId: String(source.id) });
    if (around) query.set("around", around);
    apiFetch(`/api/otel/traces/${encodeURIComponent(traceId)}?${query}`)
      .then((data) => !cancelled && setState({ data, error: null }))
      .catch((error) => !cancelled && setState({ data: null, error: error.message }));
    return () => {
      cancelled = true;
    };
  }, [source.id, traceId, around, refreshKey]);

  const allRows = useMemo(() => waterfallRows(state.data?.spans || []), [state.data]);
  const summary = useMemo(() => traceSummary(allRows), [allRows]);
  const [collapsed, setCollapsed] = useState(() => new Set());
  const [scrollKey, setScrollKey] = useState(0);
  const rows = useMemo(() => visibleRows(allRows, collapsed), [allRows, collapsed]);
  const errorIds = useMemo(() => errorSpanIds(allRows), [allRows]);
  const [showCritical, setShowCritical] = useState(false);
  const criticalIds = useMemo(() => (showCritical ? criticalPath(allRows) : null), [allRows, showCritical]);
  const colors = useMemo(() => serviceColors(allRows.map((row) => row.span.service), chartPalette()), [allRows, themeKey]); // eslint-disable-line react-hooks/exhaustive-deps -- New colors when the theme changes.
  const selected = rows.find((row) => row.span.spanId === selectedId) || rows[0];
  const errorIndex = errorIds.indexOf(selected?.span.spanId);

  // Selects a span, opens its collapsed parents, and scrolls it into view.
  function showSpan(spanId) {
    const parents = ancestorIds(allRows, spanId);
    if (parents.some((id) => collapsed.has(id))) {
      setCollapsed((previous) => new Set([...previous].filter((id) => !parents.includes(id))));
    }
    setSelectedId(spanId);
    setScrollKey((value) => value + 1);
  }

  function stepError(direction) {
    if (!errorIds.length) return;
    const next = errorIndex < 0 ? (direction > 0 ? 0 : errorIds.length - 1) : (errorIndex + direction + errorIds.length) % errorIds.length;
    showSpan(errorIds[next]);
  }

  function toggleChildren(row) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(row.span.spanId)) next.delete(row.span.spanId);
      else next.add(row.span.spanId);
      return next;
    });
  }
  const logSource = logSourceFor(source, allSources);

  function back() {
    const search = location.state?.explorerSearch;
    if (search) navigate(`/otel/traces${search}`);
    else navigate(`/otel/traces?source=${source.id}`);
  }

  return (
    <>
      <div className="otel-trace-header">
        <Button variant="secondary" size="sm" onClick={back}>
          <Icon className="ti ti-chevron-left" /> Traces
        </Button>
        <div className="otel-trace-id">
          <span className="otel-muted otel-small">Trace</span> <code>{traceId}</code>
        </div>
        {logSource && state.data?.found && (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              const from = new Date(Date.parse(state.data.range.from) - LOG_MARGIN_MS).toISOString();
              const to = new Date(Date.parse(state.data.range.to) + LOG_MARGIN_MS).toISOString();
              navigate(`/otel/logs?${writeLogQuery({ sourceId: logSource.id, range: { from, to }, filters: { traceId } })}`);
            }}
          >
            <Icon className="ti ti-file-text" /> Logs of this trace
          </Button>
        )}
        <SqlButton sql={state.data?.sql} />
      </div>

      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {!state.data && !state.error && <div className="loading-spinner" />}
      {state.data && !state.data.found && (
        <Notice tone="warning">
          No spans of this trace were found in {source.name}. The trace can be older than the longest time range of App
          Config, or it can be in another source.
        </Notice>
      )}

      {allRows.length > 0 && (
        <>
          <div className="otel-kpis">
            <KpiCard compact label="Duration" value={formatDurationMs(summary.durationMs)} />
            <KpiCard compact label="Spans" value={summary.spans.toLocaleString()} />
            <KpiCard compact label="Services" value={summary.services} />
            <KpiCard compact label="Errors" value={summary.errors} valueStyle={summary.errors ? { color: "var(--color-danger)" } : undefined} />
          </div>
          {state.data.truncated && (
            <Notice tone="warning" style={{ marginBottom: 12 }}>
              This trace has more than {allRows.length.toLocaleString()} spans. The waterfall shows the first {allRows.length.toLocaleString()}.
            </Notice>
          )}
          <div className="otel-service-legend">
            {[...colors.entries()].map(([service, color]) => (
              <span key={service} className="otel-legend-item">
                <span className="otel-legend-swatch" style={{ background: color }} /> {service}
              </span>
            ))}
          </div>
          <div className="otel-trace-tools">
            {errorIds.length > 0 && (
              <span className="otel-trace-tool-group">
                <Button variant="ghost" size="sm" onClick={() => stepError(-1)} aria-label="Previous error span">
                  <Icon className="ti ti-chevron-up" />
                </Button>
                <span className="otel-small">
                  Error {errorIndex >= 0 ? `${errorIndex + 1} of ${errorIds.length}` : `spans: ${errorIds.length}`}
                </span>
                <Button variant="ghost" size="sm" onClick={() => stepError(1)} aria-label="Next error span">
                  <Icon className="ti ti-chevron-down" />
                </Button>
              </span>
            )}
            <span className="otel-trace-tool-group">
              <Button variant={showCritical ? "secondary" : "ghost"} size="sm" aria-pressed={showCritical} onClick={() => setShowCritical((value) => !value)}>
                <Icon className="ti ti-route" /> Critical path{criticalIds ? `: ${criticalIds.size} spans` : ""}
              </Button>
            </span>
            <span className="otel-trace-tool-group">
              <Button variant="ghost" size="sm" onClick={() => setCollapsed(new Set(allRows.filter((row) => row.childCount > 0).map((row) => row.span.spanId)))}>
                <Icon className="ti ti-fold" /> Collapse all
              </Button>
              <Button variant="ghost" size="sm" disabled={!collapsed.size} onClick={() => setCollapsed(new Set())}>
                <Icon className="ti ti-fold-down" /> Expand all
              </Button>
              {selected && (selected.collapsed || selected.childCount > 0) && (
                <Button variant="ghost" size="sm" onClick={() => toggleChildren(selected)}>
                  {selected.collapsed ? `Show the ${selected.hiddenCount} spans under the selected span` : "Hide the spans under the selected span"}
                </Button>
              )}
            </span>
          </div>
          <div className="otel-trace-body">
            <div className="card otel-waterfall">
              <WaterfallChart rows={rows} selectedSpanId={selected?.span.spanId} onSelect={(span) => setSelectedId(span.spanId)} themeKey={themeKey} scrollKey={scrollKey} colors={colors} criticalIds={criticalIds} />
            </div>
            {selected && (
              <SpanDetails
                sourceId={source.id}
                traceId={traceId}
                span={selected.span}
                offsetMs={selected.offsetMs}
                onOpenLink={(link) => {
                  if (link.traceId === traceId) setSelectedId(link.spanId);
                  else navigate(`/otel/traces/${link.traceId}?source=${source.id}${link.spanId ? `&span=${link.spanId}` : ""}`, { state: location.state });
                }}
              />
            )}
          </div>
        </>
      )}
    </>
  );
}
