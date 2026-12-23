// SPDX-License-Identifier: Apache-2.0
// TraceExplorer.jsx - the Traces page: filters, RED charts (rate, errors,
// duration), a table for each service, and the newest spans.

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import ChartCard from "../layout/ChartCard.jsx";
import { Badge, Button, Input, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { chartPalette, themeColor } from "../../utils/echarts.js";
import { useToast } from "../layout/Toast.jsx";
import { addSqlEditorTab, SQL_EDITOR_ROUTE } from "./openInSqlEditor.js";
import {
  formatDurationNs,
  formatPercent,
  formatRate,
  formatSpanTime,
  rateUnit,
  rangeForRequest,
  redOptions,
  spanStartIso,
} from "./traceHelpers.js";
import SignalChart from "./SignalChart.jsx";
import EventDeltas from "./EventDeltas.jsx";
import { SPAN_GROUPS, SPAN_MEASURES } from "./signalChartHelpers.js";

const KINDS = ["server", "client", "internal", "producer", "consumer"];
const STATUSES = ["error", "ok", "unset"];

// Sends one POST to the trace API. Gives null when a newer request replaced it.
function useTraceRequest(path, body, enabled, refreshKey) {
  const [state, setState] = useState({ data: null, error: null, loading: false });
  const key = JSON.stringify(body);
  useEffect(() => {
    if (!enabled) return undefined;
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

export function SqlButton({ sql, label = "Open in SQL editor" }) {
  const navigate = useNavigate();
  const toast = useToast();
  if (!sql) return null;
  return (
    <Button
      variant="secondary"
      size="sm"
      title={label}
      onClick={() => {
        if (addSqlEditorTab(sql)) navigate(SQL_EDITOR_ROUTE);
        else toast.error("The SQL editor has no room for a new tab. Close a tab there first.");
      }}
    >
      <Icon className="ti ti-code" /> SQL
    </Button>
  );
}

// A text field that changes the filter only on Enter or when it loses focus,
// so each key press does not start a query.
export function CommitInput({ value, onCommit, ...rest }) {
  const [text, setText] = useState(value ?? "");
  useEffect(() => setText(value ?? ""), [value]);
  const commit = () => {
    if (String(text) !== String(value ?? "")) onCommit(text);
  };
  return (
    <Input
      {...rest}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => event.key === "Enter" && commit()}
    />
  );
}

export function AttributeFilters({ filters, facets, onChange }) {
  const [draft, setDraft] = useState({ key: "", value: "", resource: false });
  const keys = draft.resource ? facets?.resourceKeys : facets?.attributeKeys;
  const attributes = filters.attributes || [];

  function add() {
    if (!draft.key) return;
    onChange([...attributes, draft]);
    setDraft({ key: "", value: "", resource: draft.resource });
  }

  return (
    <div className="otel-attribute-filters">
      {attributes.map((attribute, index) => (
        <Badge key={`${attribute.key}-${index}`} tone="accent">
          {attribute.resource ? "resource." : ""}
          {attribute.key} = {attribute.value || '""'}
          <button
            type="button"
            className="otel-chip-remove"
            aria-label={`Remove the filter on ${attribute.key}`}
            onClick={() => onChange(attributes.filter((_, other) => other !== index))}
          >
            <Icon className="ti ti-x" />
          </button>
        </Badge>
      ))}
      {attributes.length < 5 && (
        <div className="otel-attribute-new">
          <Select
            aria-label="Attribute scope"
            value={draft.resource ? "resource" : "span"}
            onChange={(event) => setDraft({ ...draft, resource: event.target.value === "resource" })}
            style={{ width: 110 }}
          >
            <option value="span">Span</option>
            <option value="resource">Resource</option>
          </Select>
          <Input
            aria-label="Attribute key"
            placeholder="key"
            list="otel-attribute-keys"
            value={draft.key}
            maxLength={200}
            onChange={(event) => setDraft({ ...draft, key: event.target.value })}
            style={{ width: 180 }}
          />
          <datalist id="otel-attribute-keys">
            {(keys || []).map((key) => <option key={key} value={key} />)}
          </datalist>
          <Input
            aria-label="Attribute value"
            placeholder="value"
            value={draft.value}
            maxLength={200}
            onChange={(event) => setDraft({ ...draft, value: event.target.value })}
            onKeyDown={(event) => event.key === "Enter" && add()}
            style={{ width: 160 }}
          />
          <Button variant="secondary" size="sm" onClick={add} disabled={!draft.key}>Add</Button>
        </div>
      )}
      {attributes.length >= 5 && <span className="otel-muted otel-small">At most 5 attribute filters. Remove one to add another.</span>}
    </div>
  );
}

function Filters({ filters, facets, onChange }) {
  const set = (name, value) => onChange({ ...filters, [name]: value });
  const services = facets?.services || [];
  const hasSelectedService = !filters.service || services.some((item) => item.service === filters.service);
  return (
    <div className="card otel-filters">
      <div className="otel-filter-row">
        <Select aria-label="Service" value={filters.service} onChange={(event) => onChange({ ...filters, service: event.target.value, name: "" })} style={{ width: 200 }}>
          <option value="">All services</option>
          {!hasSelectedService && <option value={filters.service}>{filters.service}</option>}
          {services.map((item) => <option key={item.service} value={item.service}>{item.service}</option>)}
        </Select>
        <Select aria-label="Span name" value={filters.name} onChange={(event) => set("name", event.target.value)} disabled={!filters.service} style={{ width: 200 }} title={filters.service ? "" : "Choose a service first"}>
          <option value="">All span names</option>
          {filters.name && !(facets?.names || []).includes(filters.name) && <option value={filters.name}>{filters.name}</option>}
          {(facets?.names || []).map((name) => <option key={name} value={name}>{name}</option>)}
        </Select>
        {facets?.hasKind !== false && (
          <Select aria-label="Span kind" value={filters.kind} onChange={(event) => set("kind", event.target.value)} style={{ width: 130 }}>
            <option value="">All kinds</option>
            {KINDS.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
          </Select>
        )}
        <Select aria-label="Status" value={filters.status} onChange={(event) => set("status", event.target.value)} style={{ width: 130 }}>
          <option value="">All statuses</option>
          {STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
        </Select>
        <CommitInput aria-label="Minimum duration in ms" placeholder="Min ms" type="number" min="0" value={filters.minDurationMs ?? ""} onCommit={(value) => set("minDurationMs", value === "" ? null : Number(value))} style={{ width: 90 }} />
        <CommitInput aria-label="Maximum duration in ms" placeholder="Max ms" type="number" min="0" value={filters.maxDurationMs ?? ""} onCommit={(value) => set("maxDurationMs", value === "" ? null : Number(value))} style={{ width: 90 }} />
        <label className="otel-check">
          <input type="checkbox" checked={filters.rootOnly} onChange={(event) => set("rootOnly", event.target.checked)} /> Root spans only
        </label>
      </div>
      <AttributeFilters filters={filters} facets={facets} onChange={(attributes) => set("attributes", attributes)} />
    </div>
  );
}

function ServicesTable({ red, onPick }) {
  const services = red?.services || [];
  if (!services.length) return null;
  const unit = rateUnit(services.map((row) => row.perSecond));
  return (
    <div className="card otel-section">
      <div className="otel-section-title">
        <span>Services</span>
        <SqlButton sql={red.sql?.services} />
      </div>
      <div className="otel-table-scroll otel-table-tall">
        <table className="data-table otel-compact-table">
          <thead>
            <tr>
              <th>Service</th>
              <th className="otel-number">Rate</th>
              <th className="otel-number">Errors</th>
              <th className="otel-number">p50</th>
              <th className="otel-number">p90</th>
              <th className="otel-number">p99</th>
            </tr>
          </thead>
          <tbody>
            {services.map((row) => (
              <tr key={row.service} className="otel-clickable" onClick={() => onPick(row.service)} title="Filter on this service">
                <td>{row.service}</td>
                <td className="otel-number">{formatRate(row.perSecond, unit)}</td>
                <td className={`otel-number ${row.errors ? "otel-error-text" : ""}`}>{formatPercent(row.errors, row.requests)}</td>
                <td className="otel-number">{formatDurationNs(row.p50)}</td>
                <td className="otel-number">{formatDurationNs(row.p90)}</td>
                <td className="otel-number">{formatDurationNs(row.p99)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {red.servicesTruncated && <div className="otel-muted otel-small">Only the {services.length} busiest services are shown.</div>}
    </div>
  );
}

function SpanLogHelp() {
  return (
    <Notice tone="info" style={{ marginTop: 8 }}>
      ClickHouse writes a query to the span log only when tracing is on for that query. In the
      SQL editor, add <code>SETTINGS opentelemetry_start_trace_probability = 1</code> to the query. For native clients,
      you can set it in a settings profile (for example 0.01 traces one query in 100). Other HTTP clients must send a{" "}
      <code>traceparent</code> header. A high value adds load to the server.
    </Notice>
  );
}

function SpansTable({ result, failed, onOpen, isSpanLog }) {
  const spans = result?.spans || [];
  return (
    <div className="card otel-section">
      <div className="otel-section-title">
        <span>Spans, newest first</span>
        <SqlButton sql={result?.sql} />
      </div>
      {failed ? (
        <div className="otel-muted otel-small">CHOps could not read the spans. See the message at the top of the page.</div>
      ) : spans.length === 0 ? (
        <>
          <div className="otel-muted otel-small">No spans match the filters in this time range.</div>
          {isSpanLog && <SpanLogHelp />}
        </>
      ) : (
        <div className="otel-table-scroll otel-table-tall">
          <table className="data-table otel-compact-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Service</th>
                <th>Span name</th>
                <th className="otel-number">Duration</th>
                <th>Status</th>
                <th>Trace id</th>
              </tr>
            </thead>
            <tbody>
              {spans.map((span) => (
                <tr key={`${span.traceId}-${span.spanId}`} className="otel-clickable" onClick={() => onOpen(span)} title="Open the trace">
                  <td className="otel-nowrap">{formatSpanTime(span.startNs)}</td>
                  <td>{span.service}</td>
                  <td className="otel-ellipsis" title={span.name}>{span.name}</td>
                  <td className="otel-number">{formatDurationNs(span.durationNs)}</td>
                  <td>{span.status === "error" ? <Badge tone="danger">error</Badge> : <span className="otel-muted">{span.status}</span>}</td>
                  <td><code className="otel-small">{span.traceId.slice(0, 16)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {result?.truncated && (
        <div className="otel-muted otel-small">Showing the newest {result.rowLimit} spans. Add a filter or choose a shorter time range to see others.</div>
      )}
    </div>
  );
}

export default function TraceExplorer({ source, isSpanLog, query, onQueryChange, refreshKey, themeKey }) {
  const navigate = useNavigate();
  const range = useMemo(() => rangeForRequest(query.range), [query.range, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps -- A refresh moves a preset range to now.
  const { filters } = query;
  const body = { sourceId: source.id, range, filters };
  const facets = useTraceRequest("/api/otel/traces/facets", { sourceId: source.id, range, service: filters.service }, true, refreshKey);
  const red = useTraceRequest("/api/otel/traces/red", body, true, refreshKey);
  const spans = useTraceRequest("/api/otel/traces/spans", body, true, refreshKey);

  const options = useMemo(() => {
    if (!red.data) return null;
    return redOptions(red.data.points, red.data.stepSeconds, chartPalette(), themeColor("--color-danger", "#e5484d"));
  }, [red.data, themeKey]); // eslint-disable-line react-hooks/exhaustive-deps -- New colors when the theme changes.

  const setFilters = (next) => onQueryChange({ ...query, filters: next });
  const error = facets.error || red.error || spans.error;
  const stepText = red.data ? (red.data.stepSeconds >= 3600 ? `${red.data.stepSeconds / 3600} h` : `${red.data.stepSeconds / 60} min`) : "";

  return (
    <>
      <Filters filters={filters} facets={facets.data} onChange={setFilters} />
      {error && <Notice tone="danger" style={{ marginBottom: 12 }}>{error}</Notice>}

      <div className="otel-section-title otel-charts-title">
        <span>Rate, errors and duration{stepText && <span className="otel-muted otel-small"> (each point is {stepText})</span>}</span>
        <span className="otel-mapping-actions">
          {red.loading && <span className="otel-muted otel-small">Loading...</span>}
          <SqlButton sql={red.data?.sql?.chart} />
        </span>
      </div>
      <div className="otel-red-charts">
        <ChartCard key={`requests-${themeKey}`} title="Requests" option={options?.requests} height={190} loading={!options && !red.error} />
        <ChartCard key={`errors-${themeKey}`} title="Error rate" option={options?.errors} height={190} loading={!options && !red.error} />
        <ChartCard key={`durations-${themeKey}`} title="Duration" option={options?.durations} height={190} loading={!options && !red.error} />
      </div>

      <SignalChart
        endpoint="/api/otel/traces/chart"
        signal="traces"
        sourceId={source.id}
        range={range}
        filters={filters}
        chart={query.chart}
        onChartChange={(chart) => onQueryChange({ ...query, chart })}
        measures={SPAN_MEASURES}
        groups={SPAN_GROUPS}
        facets={facets.data}
        refreshKey={refreshKey}
        themeKey={themeKey}
        what="spans"
      />
      <EventDeltas sourceId={source.id} range={range} filters={filters} onFiltersChange={setFilters} refreshKey={refreshKey} />

      <ServicesTable red={red.data} onPick={(service) => setFilters({ ...filters, service, name: "" })} />
      {spans.loading && !spans.data ? (
        <div className="loading-spinner" />
      ) : (
        <SpansTable
          result={spans.data}
          failed={Boolean(spans.error)}
          isSpanLog={isSpanLog}
          onOpen={(span) =>
            navigate(`/otel/traces/${span.traceId}?source=${source.id}&around=${encodeURIComponent(spanStartIso(span.startNs))}`, {
              state: { explorerSearch: window.location.search },
            })
          }
        />
      )}
    </>
  );
}
