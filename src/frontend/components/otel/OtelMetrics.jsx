// SPDX-License-Identifier: Apache-2.0
// OtelMetrics.jsx - the Metrics page: a list of the metrics of a source, and a
// time chart of one metric with an aggregation, filters and a group by.
//
// All choices are in the URL (metricHelpers.js), so a link shows the same chart.

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import ChartCard from "../layout/ChartCard.jsx";
import { Badge, Button, Input, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { chartPalette, themeColor } from "../../utils/echarts.js";
import { useAuth, useConnection } from "../../App.jsx";
import OtelToolbar from "./OtelToolbar.jsx";
import { NoSourceYet } from "./OtelTraces.jsx";
import { CommitInput, SqlButton } from "./TraceExplorer.jsx";
import { pickSource, rememberSource, useOtelSources, useThemeKey } from "./otelHooks.js";
import { rangeForRequest } from "./traceHelpers.js";
import {
  aggregationLabel,
  aggregationsFor,
  keyLabel,
  metricChartOption,
  readMetricQuery,
  searchMetrics,
  TYPE_LABELS,
  writeMetricQuery,
} from "./metricHelpers.js";
import AddToDashboard from "./AddToDashboard.jsx";
import CreateAlert from "./CreateAlert.jsx";
import "./otel.css";

// A first guess of the row height. Each row is measured, because the height
// depends on the font size of the browser.
const ROW_HEIGHT_GUESS = 52;
const TYPE_TONES = { gauge: "info", sum: "success", histogram: "warning", exponential_histogram: "warning", summary: "accent" };

function usePost(path, body, enabled, refreshKey) {
  const [state, setState] = useState({ data: null, error: null, loading: false });
  const key = JSON.stringify(body);
  useEffect(() => {
    if (!enabled) {
      setState({ data: null, error: null, loading: false });
      return undefined;
    }
    let cancelled = false;
    setState((previous) => ({ ...previous, loading: true, error: null }));
    apiFetch(path, { method: "POST", body: key })
      .then((data) => !cancelled && setState({ data, error: null, loading: false }))
      .catch((error) => !cancelled && setState({ data: null, error: error.message, loading: false }));
    return () => {
      cancelled = true;
    };
  }, [path, key, enabled, refreshKey]);
  return state;
}

function stepText(seconds) {
  if (seconds >= 3600) return `${seconds / 3600} h`;
  if (seconds >= 60) return `${seconds / 60} min`;
  return `${seconds} s`;
}

// --- The metric list --------------------------------------------------------------------

function MetricList({ list, selected, onSelect }) {
  const [text, setText] = useState("");
  const parentRef = useRef(null);
  const metrics = useMemo(() => searchMetrics(list.data?.metrics || [], text), [list.data, text]);
  const virtualizer = useVirtualizer({ count: metrics.length, getScrollElement: () => parentRef.current, estimateSize: () => ROW_HEIGHT_GUESS, overscan: 12 });
  const isSelected = (metric) => selected && metric.name === selected.name && metric.type === selected.type;

  return (
    <div className="card otel-section otel-metric-list">
      <Input aria-label="Search metrics" placeholder="Search metrics" value={text} onChange={(event) => setText(event.target.value)} />
      <div className="otel-muted otel-small otel-metric-count">
        {list.loading && !list.data ? "Loading..." : `${metrics.length.toLocaleString()} of ${(list.data?.metrics.length || 0).toLocaleString()} metrics`}
      </div>
      <div ref={parentRef} className="otel-metric-scroll" role="listbox" aria-label="Metrics">
        <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {virtualizer.getVirtualItems().map((item) => {
            const metric = metrics[item.index];
            return (
              <button
                key={`${metric.type}:${metric.name}`}
                type="button"
                role="option"
                aria-selected={isSelected(metric)}
                className={`otel-metric-row ${isSelected(metric) ? "is-selected" : ""}`}
                ref={virtualizer.measureElement}
                data-index={item.index}
                style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${item.start}px)` }}
                title={metric.description || metric.name}
                onClick={() => onSelect(metric)}
              >
                <span className="otel-metric-name">{metric.name}</span>
                <span className="otel-metric-meta">
                  <Badge tone={TYPE_TONES[metric.type]}>{TYPE_LABELS[metric.type] ?? metric.type}</Badge>
                  {metric.unit && metric.unit !== "1" && <span className="otel-muted">{metric.unit}</span>}
                  {metric.description && <span className="otel-muted otel-metric-description">{metric.description}</span>}
                </span>
              </button>
            );
          })}
        </div>
      </div>
      {list.data?.truncated && <div className="otel-muted otel-small">The list shows the first metrics only. Search to find others.</div>}
      {list.data?.unsupported > 0 && (
        <div className="otel-muted otel-small">{list.data.unsupported} metrics have a type that CHOps cannot show from this source (an exponential histogram, which SigNoz keeps without buckets).</div>
      )}
    </div>
  );
}

// --- Filters and group by -------------------------------------------------------------------

function keyId(item) {
  return `${item.scope}:${item.key}`;
}

function KeySelect({ keys, value, onChange, label, emptyText, style }) {
  const id = value ? keyId(value) : "";
  return (
    <Select aria-label={label} value={id} onChange={(event) => onChange(keys.find((item) => keyId(item) === event.target.value) || null)} style={style}>
      <option value="">{emptyText}</option>
      {value && !keys.some((item) => keyId(item) === id) && <option value={id}>{keyLabel(value)}</option>}
      {keys.map((item) => <option key={keyId(item)} value={keyId(item)}>{keyLabel(item)}</option>)}
    </Select>
  );
}

function ChartControls({ metric, query, keys, onChange }) {
  const [draftKey, setDraftKey] = useState(null);
  const aggregations = aggregationsFor(metric);
  const set = (part) => onChange({ ...query, ...part });

  return (
    <div className="card otel-filters">
      <div className="otel-filter-row">
        <Select aria-label="Aggregation" value={aggregations.includes(query.aggregation) ? query.aggregation : aggregations[0]} onChange={(event) => set({ aggregation: event.target.value })} style={{ width: 200 }}>
          {aggregations.map((aggregation) => <option key={aggregation} value={aggregation}>{aggregationLabel(aggregation, metric.type)}</option>)}
        </Select>
        <span className="otel-muted otel-small">Group by</span>
        <KeySelect
          keys={keys}
          label="Group by"
          emptyText="No group"
          value={query.groupBy[0] || null}
          style={{ width: 200 }}
          onChange={(item) => set({ groupBy: item ? [item, ...query.groupBy.slice(1)] : [] })}
        />
        {query.groupBy[0] && (
          <KeySelect
            keys={keys}
            label="Second group by"
            emptyText="No second group"
            value={query.groupBy[1] || null}
            style={{ width: 200 }}
            onChange={(item) => set({ groupBy: item ? [query.groupBy[0], item] : [query.groupBy[0]] })}
          />
        )}
      </div>
      <div className="otel-filter-row otel-filter-row-second">
        {query.filters.map((filter, index) => (
          <Badge key={`${keyId(filter)}-${index}`} tone="accent">
            {keyLabel(filter)} = {filter.value || '""'}
            <button type="button" className="otel-chip-remove" aria-label={`Remove the filter on ${filter.key}`} onClick={() => set({ filters: query.filters.filter((_, other) => other !== index) })}>
              <Icon className="ti ti-x" />
            </button>
          </Badge>
        ))}
        {query.filters.length < 5 && (
          <div className="otel-attribute-new">
            <KeySelect keys={keys} label="Filter key" emptyText="Filter on..." value={draftKey} onChange={setDraftKey} style={{ width: 220 }} />
            {draftKey && (
              <CommitInput
                aria-label="Filter value"
                placeholder="value, then Enter"
                value=""
                maxLength={200}
                autoFocus
                onCommit={(value) => {
                  set({ filters: [...query.filters, { ...draftKey, value }] });
                  setDraftKey(null);
                }}
                style={{ width: 200 }}
              />
            )}
          </div>
        )}
        {query.filters.length >= 5 && <span className="otel-muted otel-small">At most 5 filters. Remove one to add another.</span>}
      </div>
    </div>
  );
}

// --- The page ------------------------------------------------------------------------------------

function MetricsExplorer({ source, query, onQueryChange, refreshKey, themeKey, canAddToDashboard, canCreateAlert }) {
  const range = useMemo(() => rangeForRequest(query.range), [query.range, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps -- A refresh moves a preset range to now.
  const [adding, setAdding] = useState(false);
  const [alerting, setAlerting] = useState(false);
  const list = usePost("/api/otel/metrics/list", { sourceId: source.id, range }, true, refreshKey);
  const metrics = list.data?.metrics;
  // The metric of the URL, with the details of the list (unit, monotonic).
  const metric = query.metric ? metrics?.find((item) => item.name === query.metric.name && item.type === query.metric.type) || query.metric : null;

  const keys = usePost("/api/otel/metrics/keys", { sourceId: source.id, range, metric: query.metric }, Boolean(query.metric), refreshKey);
  const aggregations = metric ? aggregationsFor(metric) : [];
  const aggregation = aggregations.includes(query.aggregation) ? query.aggregation : aggregations[0];
  const chartBody = { sourceId: source.id, range, metric: query.metric, aggregation, filters: query.filters, groupBy: query.groupBy };
  const chart = usePost("/api/otel/metrics/query", chartBody, Boolean(query.metric), refreshKey);
  const result = chart.data;

  const option = useMemo(
    () => (result ? metricChartOption(result, chartPalette(), themeColor("--text-secondary", "#8a8f98")) : null),
    [result, themeKey], // eslint-disable-line react-hooks/exhaustive-deps -- New colors when the theme changes.
  );

  // The first metric is chosen when the URL has none.
  useEffect(() => {
    if (!query.metric && metrics?.length) onQueryChange({ ...query, metric: { name: metrics[0].name, type: metrics[0].type } });
  }, [metrics]); // eslint-disable-line react-hooks/exhaustive-deps -- Only when the list arrives.

  const chooseMetric = (item) => onQueryChange({ ...query, metric: { name: item.name, type: item.type }, aggregation: "", filters: [], groupBy: [] });

  return (
    <div className="otel-metrics-grid">
      <MetricList list={list} selected={query.metric} onSelect={chooseMetric} />
      <div className="otel-metrics-main">
        {list.error && <Notice tone="danger" style={{ marginBottom: 12 }}>{list.error}</Notice>}
        {list.data && !metrics.length && <Notice tone="info">This source has no metrics in this time range.</Notice>}
        {metric && (
          <>
            <ChartControls metric={metric} query={{ ...query, aggregation }} keys={keys.data?.keys || []} onChange={onQueryChange} />
            {chart.error && <Notice tone="danger" style={{ marginBottom: 12 }}>{chart.error}</Notice>}
            <div className="card otel-section">
              <div className="otel-section-title">
                <span>
                  {metric.name}
                  <span className="otel-muted otel-small">
                    {" "}
                    {aggregationLabel(aggregation, metric.type)}
                    {result && `, each point is ${stepText(result.stepSeconds)}`}
                    {result?.metric.temporality === "delta" && ", delta temporality"}
                  </span>
                </span>
                <span className="otel-mapping-actions">
                  {chart.loading && <span className="otel-muted otel-small">Loading...</span>}
                  <SqlButton sql={result?.sql} />
                  {canAddToDashboard && (
                    <Button variant="ghost" size="sm" disabled={!result} onClick={() => setAdding(true)}>
                      <Icon className="ti ti-layout-dashboard" /> Add to dashboard
                    </Button>
                  )}
                  {canCreateAlert && (
                    <Button variant="ghost" size="sm" disabled={!result} onClick={() => setAlerting(true)}>
                      <Icon className="ti ti-bell-plus" /> Create alert
                    </Button>
                  )}
                </span>
              </div>
              {metric.description && <div className="otel-muted otel-small" style={{ marginBottom: 8 }}>{metric.description}</div>}
              {result && !result.lines.length ? (
                <div className="otel-muted otel-small">No data matches the filters in this time range.</div>
              ) : (
                <ChartCard key={`metric-${themeKey}`} option={option} height={380} loading={!option && !chart.error} />
              )}
              {result?.moreLines && (
                <div className="otel-muted otel-small">The chart shows the {result.maxLines} groups with the highest values. Add a filter to see others.</div>
              )}
              {metric.type === "summary" && /^p\d+$/.test(aggregation) && (
                <div className="otel-muted otel-small">
                  The application made the quantiles of each series. A quantile of many series cannot be computed from them, so
                  this is the average of the {aggregation} of the series, not the {aggregation} of all values.
                </div>
              )}
              {/^p\d+$/.test(aggregation) && result?.lines.some((line) => line.above.length) && (
                <div className="otel-muted otel-small">
                  Some values are above the last bucket bound of the histogram. The chart shows the last bound for them, and the tooltip says &quot;above&quot;.
                </div>
              )}
            </div>
          </>
        )}
      </div>
      {adding && result && (
        <AddToDashboard result={result} range={query.range} defaultName={`${metric.name} ${aggregationLabel(aggregation, metric.type)}`} onClose={() => setAdding(false)} />
      )}
      {alerting && result && (
        <CreateAlert
          request={{ ...chartBody, signal: "metrics" }}
          defaultName={`OTel metric: ${metric.name} ${aggregationLabel(aggregation, metric.type)}`}
          onClose={() => setAlerting(false)}
        />
      )}
    </div>
  );
}

export default function OtelMetrics() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { auth } = useAuth();
  const { selectedClusterId } = useConnection();
  const { model, sources, error } = useOtelSources(selectedClusterId, "metrics");
  const themeKey = useThemeKey();
  const [refreshKey, setRefreshKey] = useState(0);
  const query = useMemo(() => readMetricQuery(searchParams), [searchParams]);
  const source = pickSource(sources, query.sourceId);
  const isAdmin = auth?.role === "admin" || auth?.role === "superadmin";
  const canAddToDashboard = isAdmin || auth?.role === "editor";

  function changeQuery(next) {
    setSearchParams(writeMetricQuery({ ...next, sourceId: next.sourceId ?? source?.id }), { replace: !query.metric });
  }

  if (error) {
    return (
      <div className="page-content">
        <Notice tone="danger">{error}</Notice>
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

  return (
    <div className="page-content">
      <div className="section-header">
        <h2 className="section-title"><Icon className="ti ti-chart-line" /> Metrics</h2>
        {source && (
          <OtelToolbar
            viewsPage="metrics"
            sources={sources}
            sourceId={source.id}
            onSourceChange={(id) => {
              rememberSource(id);
              changeQuery({ sourceId: id, range: query.range });
            }}
            range={query.range}
            onRangeChange={(range) => changeQuery({ ...query, range })}
            maxRangeMinutes={model.limits.maxRangeMinutes}
            defaultMinutes={model.limits.defaultRangeMinutes}
            onRefresh={() => setRefreshKey((value) => value + 1)}
          />
        )}
      </div>
      {!source && <NoSourceYet isAdmin={isAdmin} what="metrics" />}
      {source && (
        <MetricsExplorer
          key={source.id}
          source={source}
          query={query}
          onQueryChange={changeQuery}
          refreshKey={refreshKey}
          themeKey={themeKey}
          canAddToDashboard={canAddToDashboard}
          canCreateAlert={isAdmin}
        />
      )}
    </div>
  );
}
