// SPDX-License-Identifier: Apache-2.0
// OtelExceptions.jsx - the Exceptions page: the exception events of spans,
// grouped by service, type and message, with a small trend for each group.
// A click on a group shows its stack trace and its last occurrences.

import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import { Badge, Button, Input, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { useAuth, useConnection } from "../../App.jsx";
import OtelToolbar from "./OtelToolbar.jsx";
import { NoSourceYet } from "./OtelTraces.jsx";
import { SqlButton } from "./TraceExplorer.jsx";
import { pickSource, rememberSource, useOtelSources } from "./otelHooks.js";
import { RANGE_PRESETS, formatSpanTime, rangeForRequest, spanStartIso } from "./traceHelpers.js";
import "./otel.css";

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

// A small line of the counts over time, as SVG: light for 200 rows.
export function Sparkline({ values, width = 90, height = 24 }) {
  const max = Math.max(1, ...values);
  const step = values.length > 1 ? width / (values.length - 1) : width;
  const points = values.map((value, index) => `${(index * step).toFixed(1)},${(height - 2 - (value / max) * (height - 4)).toFixed(1)}`).join(" ");
  return (
    <svg className="otel-sparkline" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function readQuery(searchParams) {
  const number = Number(searchParams.get("source"));
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const preset = RANGE_PRESETS.find((item) => item.id === searchParams.get("range"));
  return {
    sourceId: Number.isInteger(number) && number > 0 ? number : null,
    range: from && to ? { from, to } : preset ? { preset: preset.id } : {},
    service: searchParams.get("service") || "",
    group: searchParams.get("group") || "",
  };
}

function writeQuery({ sourceId, range = {}, service, group }) {
  const params = new URLSearchParams();
  if (sourceId) params.set("source", String(sourceId));
  if (range.from && range.to) {
    params.set("from", range.from);
    params.set("to", range.to);
  } else if (range.preset) {
    params.set("range", range.preset);
  }
  if (service) params.set("service", service);
  if (group) params.set("group", group);
  return params;
}

function GroupDetails({ source, range, service, group, onClose }) {
  const navigate = useNavigate();
  const details = usePost("/api/otel/exceptions/group", { sourceId: source.id, range, filters: { service }, group: group.group }, true, 0);
  const data = details.data;
  return (
    <div className="card otel-section otel-exception-details">
      <div className="otel-section-title">
        <span className="otel-ellipsis" title={group.type}>{group.type}</span>
        <span className="otel-mapping-actions">
          <SqlButton sql={data?.sql} />
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close the details">
            <Icon className="ti ti-x" />
          </Button>
        </span>
      </div>
      <div className="otel-muted otel-small" style={{ marginBottom: 8 }}>{group.service}: {group.message}</div>
      {details.error && <Notice tone="danger">{details.error}</Notice>}
      {!data && !details.error && <div className="loading-spinner" />}
      {data && (
        <>
          <div className="otel-detail-title">Stack trace of the newest exception</div>
          {data.stack ? <pre className="otel-stack">{data.stack}</pre> : <div className="otel-muted otel-small">The exceptions of this group have no stack trace.</div>}
          <div className="otel-detail-title" style={{ marginTop: 12 }}>Newest occurrences <span className="otel-muted">({data.occurrences.length})</span></div>
          <div className="otel-occurrences">
            {data.occurrences.map((item) => (
              <div key={`${item.traceId}-${item.spanId}-${item.timeNs}`} className="otel-occurrence">
                <div className="otel-occurrence-head">
                  <span className="otel-nowrap">{formatSpanTime(item.timeNs)}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => navigate(`/otel/traces/${item.traceId}?source=${source.id}&span=${item.spanId}&around=${encodeURIComponent(spanStartIso(item.timeNs))}`)}
                  >
                    Open trace
                  </Button>
                </div>
                <div className="otel-muted otel-small otel-exception-message">{item.message}</div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ExceptionsExplorer({ source, query, onQueryChange, refreshKey }) {
  const range = useMemo(() => rangeForRequest(query.range), [query.range, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps -- A refresh moves a preset range to now.
  const [text, setText] = useState("");
  const facets = usePost("/api/otel/traces/facets", { sourceId: source.id, range }, true, refreshKey);
  const list = usePost("/api/otel/exceptions", { sourceId: source.id, range, filters: { service: query.service } }, true, refreshKey);
  const groups = useMemo(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    return (list.data?.groups || []).filter((group) => words.every((word) => `${group.type} ${group.pattern} ${group.message} ${group.service}`.toLowerCase().includes(word)));
  }, [list.data, text]);
  const selected = list.data?.groups.find((group) => group.group === query.group) || null;
  const services = facets.data?.services || [];

  return (
    <>
      <div className="card otel-filters">
        <div className="otel-filter-row">
          <Input aria-label="Search exceptions" placeholder="Search type or message" value={text} onChange={(event) => setText(event.target.value)} style={{ width: 280 }} />
          <Select aria-label="Service" value={query.service} onChange={(event) => onQueryChange({ ...query, service: event.target.value, group: "" })} style={{ width: 220 }}>
            <option value="">All services</option>
            {query.service && !services.some((item) => item.service === query.service) && <option value={query.service}>{query.service}</option>}
            {services.map((item) => <option key={item.service} value={item.service}>{item.service}</option>)}
          </Select>
        </div>
      </div>
      {list.error && <Notice tone="danger" style={{ marginBottom: 12 }}>{list.error}</Notice>}
      <div className={`otel-exceptions-grid ${selected ? "has-panel" : ""}`}>
        <div className="card otel-section">
          <div className="otel-section-title">
            <span>
              {list.data ? `${list.data.total.toLocaleString()} exceptions in ${list.data.groups.length.toLocaleString()} groups` : "Exceptions"}
            </span>
            <span className="otel-mapping-actions">
              {list.loading && <span className="otel-muted otel-small">Loading...</span>}
              <SqlButton sql={list.data?.sql} />
            </span>
          </div>
          {list.data?.truncated && <div className="otel-muted otel-small">The list shows the 200 groups with the most exceptions.</div>}
          {list.data && !list.data.groups.length && <div className="otel-muted otel-small">No exceptions in this time range.</div>}
          {list.data && query.group && !selected && (
            <Notice tone="warning" style={{ marginBottom: 8 }}>
              The address names an exception group that is not in this list. The id is wrong, or the group has no exceptions in this time range. Choose a group from the list.
            </Notice>
          )}
          {groups.length > 0 && (
            <div className="otel-table-scroll otel-table-tall">
              <table className="data-table otel-compact-table otel-exceptions-table">
                <thead>
                  <tr>
                    <th>Exception</th>
                    <th>Service</th>
                    <th className="otel-right">Count</th>
                    <th>Trend</th>
                    <th>Last seen</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map((group) => (
                    <tr
                      key={group.group}
                      className={`otel-clickable ${group.group === query.group ? "is-selected" : ""}`}
                      onClick={() => onQueryChange({ ...query, group: group.group })}
                    >
                      <td className="otel-exception-cell">
                        <Badge tone="danger">{group.type}</Badge>
                        <span className="otel-exception-message" title={group.message}>{group.pattern}</span>
                      </td>
                      <td>{group.service}</td>
                      <td className="otel-right">{group.count.toLocaleString()}</td>
                      <td className="otel-sparkline-cell"><Sparkline values={group.trend} /></td>
                      <td className="otel-nowrap">{formatSpanTime(group.lastNs)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {selected && <GroupDetails key={selected.group} source={source} range={range} service={query.service} group={selected} onClose={() => onQueryChange({ ...query, group: "" })} />}
      </div>
    </>
  );
}

export default function OtelExceptions() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { auth } = useAuth();
  const { selectedClusterId } = useConnection();
  const { model, sources, error } = useOtelSources(selectedClusterId, "traces");
  const [refreshKey, setRefreshKey] = useState(0);
  const query = useMemo(() => readQuery(searchParams), [searchParams]);
  const source = pickSource(sources, query.sourceId);
  const isAdmin = auth?.role === "admin" || auth?.role === "superadmin";

  function changeQuery(next) {
    setSearchParams(writeQuery({ ...next, sourceId: next.sourceId ?? source?.id }));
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
        <h2 className="section-title"><Icon className="ti ti-bug" /> Exceptions</h2>
        {source && (
          <OtelToolbar
            sources={sources}
            sourceId={source.id}
            onSourceChange={(id) => {
              rememberSource(id);
              changeQuery({ sourceId: id, range: query.range });
            }}
            range={query.range}
            onRangeChange={(range) => changeQuery({ ...query, range, group: "" })}
            maxRangeMinutes={model.limits.maxRangeMinutes}
            defaultMinutes={model.limits.defaultRangeMinutes}
            onRefresh={() => setRefreshKey((value) => value + 1)}
          />
        )}
      </div>
      {!source && <NoSourceYet isAdmin={isAdmin} what="traces" />}
      {source && <ExceptionsExplorer key={source.id} source={source} query={query} onQueryChange={changeQuery} refreshKey={refreshKey} />}
    </div>
  );
}
