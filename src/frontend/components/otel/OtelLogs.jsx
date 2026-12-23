// SPDX-License-Identifier: Apache-2.0
// OtelLogs.jsx - the Logs page: filters, a histogram by severity, the lines
// newest first, the details of one line, and the live tail.
//
// The live tail asks the server every few seconds for the lines after the
// newest line it has. The server counts the live tails of each cluster and
// refuses a new one above the limit of App Config.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import { Badge, Button, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { useAuth, useConnection } from "../../App.jsx";
import OtelToolbar from "./OtelToolbar.jsx";
import LogHistogram from "./LogHistogram.jsx";
import { NoSourceYet } from "./OtelTraces.jsx";
import { AttributeFilters, CommitInput, SqlButton } from "./TraceExplorer.jsx";
import { pickSource, rememberSource, useOtelSources, useThemeKey } from "./otelHooks.js";
import { rangeForRequest, spanStartIso } from "./traceHelpers.js";
import {
  LIVE_IDLE_STOP_MS,
  LIVE_INTERVALS_SECONDS,
  MAX_KEPT_LINES,
  SEVERITIES,
  lineId,
  rowKeys,
  liveTailErrorAction,
  logTimeText,
  mergeTailLines,
  readLogQuery,
  tailCursor,
  traceSourceFor,
  writeLogQuery,
} from "./logHelpers.js";
import SignalChart from "./SignalChart.jsx";
import { LOG_GROUPS, LOG_MEASURES } from "./signalChartHelpers.js";
import "./otel.css";

// The smallest row height. Each row is measured, because the text grows on wide screens.
const ROW_HEIGHT = 28;

// The badge shows the severity group, the same group that the filter and the
// histogram use. The text that the line stores can differ, for example
// "Information", so it is in the tooltip and in the line details.
function SeverityBadge({ severity, text }) {
  const tooltip = text && text.toLowerCase() !== severity ? `Severity text of the line: ${text}` : undefined;
  return <span className={`otel-severity otel-severity-${severity}`} title={tooltip}>{severity}</span>;
}

function useRequest(path, body, enabled, refreshKey) {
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

function newTailId() {
  return globalThis.crypto?.randomUUID?.() ?? `tail-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

// --- Filters ------------------------------------------------------------------------

function Filters({ filters, facets, onChange }) {
  const set = (name, value) => onChange({ ...filters, [name]: value });
  const toggleSeverity = (severity) =>
    set("severities", filters.severities.includes(severity) ? filters.severities.filter((item) => item !== severity) : [...filters.severities, severity]);
  const services = facets?.services || [];
  return (
    <div className="card otel-filters">
      <div className="otel-filter-row">
        <CommitInput aria-label="Text in the body" placeholder="Search the text of the lines" value={filters.text} onCommit={(value) => set("text", value.trim())} style={{ width: 320 }} />
        {facets?.has?.service !== false && (
          <Select aria-label="Service" value={filters.service} onChange={(event) => set("service", event.target.value)} style={{ width: 200 }}>
            <option value="">All services</option>
            {filters.service && !services.some((item) => item.service === filters.service) && <option value={filters.service}>{filters.service}</option>}
            {services.map((item) => <option key={item.service} value={item.service}>{item.service}</option>)}
          </Select>
        )}
        {facets?.has?.severity !== false && (
          <div className="otel-severity-toggles" role="group" aria-label="Severity">
            {SEVERITIES.map((severity) => (
              <button
                key={severity}
                type="button"
                className={`otel-severity-toggle otel-severity-${severity} ${filters.severities.includes(severity) ? "is-on" : ""}`}
                aria-pressed={filters.severities.includes(severity)}
                onClick={() => toggleSeverity(severity)}
              >
                {severity}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="otel-filter-row otel-filter-row-second">
        {filters.traceId && (
          <Badge tone="accent">
            trace {filters.traceId.slice(0, 16)}
            <button type="button" className="otel-chip-remove" aria-label="Remove the trace filter" onClick={() => onChange({ ...filters, traceId: "", spanId: "" })}>
              <Icon className="ti ti-x" />
            </button>
          </Badge>
        )}
        <AttributeFilters filters={filters} facets={facets} onChange={(attributes) => set("attributes", attributes)} />
      </div>
    </div>
  );
}

// --- One line ------------------------------------------------------------------------

function KeyValues({ title, values }) {
  const entries = Object.entries(values || {}).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div className="otel-detail-block">
      <div className="otel-detail-title">{title} <span className="otel-muted">({entries.length})</span></div>
      {entries.length === 0 ? (
        <div className="otel-muted otel-small">None</div>
      ) : (
        <table className="otel-kv-table">
          <tbody>
            {entries.map(([key, value]) => (
              <tr key={key}>
                <td className="otel-kv-key">{key}</td>
                <td className="otel-kv-value">{typeof value === "string" ? value : JSON.stringify(value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function LineDetails({ source, sources, line, onClose }) {
  const navigate = useNavigate();
  const [state, setState] = useState({ data: null, error: null });
  useEffect(() => {
    let cancelled = false;
    setState({ data: null, error: null });
    apiFetch("/api/otel/logs/line", { method: "POST", body: JSON.stringify({ sourceId: source.id, timeNs: line.timeNs, key: line.key }) })
      .then((data) => !cancelled && setState({ data, error: null }))
      .catch((error) => !cancelled && setState({ data: null, error: error.message }));
    return () => {
      cancelled = true;
    };
  }, [source.id, line.timeNs, line.key]);

  const traceSource = traceSourceFor(source, sources);
  const details = state.data;
  return (
    <div className="card otel-span-details p-3" style={{padding:"10px"}}>
      <div className="otel-section-title">
        <span>Log line</span>
        <span className="otel-mapping-actions">
          <SqlButton sql={details?.sql} />
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close"><Icon className="ti ti-x" /></Button>
        </span>
      </div>
      <div className="otel-span-facts" style={{ gridTemplateColumns: "110px minmax(0, 1fr)", alignItems: "start", rowGap: 6, columnGap: 12 }}>
        <span className="otel-muted" style={{ whiteSpace: "nowrap" }}>Time</span><span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{logTimeText(line.timeNs)}</span>
        <span className="otel-muted" style={{ whiteSpace: "nowrap" }}>Severity</span>
        <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
          <SeverityBadge severity={line.severity} text={line.severityText} />
          {line.severityText && <span className="otel-muted otel-small"> text: {line.severityText}</span>}
        </span>
        {line.service && <><span className="otel-muted" style={{ whiteSpace: "nowrap" }}>Service</span><span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{line.service}</span></>}
        {line.traceId && <><span className="otel-muted" style={{ whiteSpace: "nowrap" }}>Trace id</span><code style={{ display: "inline-block", minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" }}>{line.traceId}</code></>}
        {line.spanId && <><span className="otel-muted" style={{ whiteSpace: "nowrap" }}>Span id</span><code style={{ display: "inline-block", minWidth: 0, maxWidth: "100%", overflowWrap: "anywhere" }}>{line.spanId}</code></>}
      </div>
      {line.traceId && traceSource && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => navigate(`/otel/traces/${line.traceId}?source=${traceSource.id}&around=${encodeURIComponent(spanStartIso(line.timeNs))}`)}
        >
          <Icon className="ti ti-list-tree" /> Show trace
        </Button>
      )}
      <div className="otel-detail-block">
        <div className="otel-detail-title">Body</div>
        <pre className="otel-log-body">{details?.body ?? line.body}</pre>
      </div>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {!details && !state.error && <div className="loading-spinner" />}
      {details && (
        <>
          <KeyValues title="Log attributes" values={details.attributes} />
          <KeyValues title="Resource attributes" values={details.resource} />
        </>
      )}
    </div>
  );
}

// --- The list -------------------------------------------------------------------------

function LineList({ lines, selectedId, onSelect }) {
  const scrollRef = useRef(null);
  const keys = useMemo(() => rowKeys(lines), [lines]);
  // getItemKey keeps the measured size with its line when the live tail adds lines on top.
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => keys[index],
    overscan: 20,
  });
  return (
    <div ref={scrollRef} className="otel-log-list" role="list">
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {virtualizer.getVirtualItems().map((item) => {
          const line = lines[item.index];
          const id = lineId(line);
          return (
            <div
              key={item.key}
              role="listitem"
              className={`otel-log-row ${id === selectedId ? "is-selected" : ""}`}
              ref={virtualizer.measureElement}
              data-index={item.index}
              style={{ transform: `translateY(${item.start}px)`, minHeight: ROW_HEIGHT }}
              onClick={() => onSelect(line)}
            >
              <span className="otel-log-time">{logTimeText(line.timeNs)}</span>
              <SeverityBadge severity={line.severity} text={line.severityText} />
              <span className="otel-log-service" title={line.service}>{line.service}</span>
              <span className="otel-log-text" title={line.body}>{line.body}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// --- Live tail -------------------------------------------------------------------------

// Runs the live tail while "enabled". It pauses while the browser tab is
// hidden, and stops after LIVE_IDLE_STOP_MS without a click, a key or a scroll.
function useLiveTail({ source, filters, enabled, intervalSeconds, linesRef, onLines, onStop }) {
  const tailIdRef = useRef(null);
  const lastActionRef = useRef(Date.now());
  const callbacksRef = useRef({ onLines, onStop });
  callbacksRef.current = { onLines, onStop };
  const filtersKey = JSON.stringify(filters);

  useEffect(() => {
    if (!enabled) return undefined;
    const tailId = newTailId();
    tailIdRef.current = tailId;
    lastActionRef.current = Date.now();
    let busy = false;
    let stopped = false;
    let failuresInRow = 0;
    const markAction = () => {
      lastActionRef.current = Date.now();
    };
    const events = ["mousedown", "keydown", "wheel", "touchstart"];
    events.forEach((name) => window.addEventListener(name, markAction, { passive: true }));

    async function refresh() {
      if (busy || stopped || document.hidden) return;
      if (Date.now() - lastActionRef.current > LIVE_IDLE_STOP_MS) {
        callbacksRef.current.onStop("Live tail stopped after 15 minutes without use. Start it again to go on.");
        return;
      }
      busy = true;
      try {
        const cursor = tailCursor(linesRef.current);
        const result = await apiFetch("/api/otel/logs/tail", {
          method: "POST",
          body: JSON.stringify({ sourceId: source.id, tailId, filters: JSON.parse(filtersKey), ...cursor }),
        });
        failuresInRow = 0;
        if (!stopped) callbacksRef.current.onLines(result);
      } catch (error) {
        if (stopped) return;
        const action = liveTailErrorAction(error, failuresInRow + 1);
        if (action === "ignore") return;
        failuresInRow += 1;
        if (action === "stop") {
          const lastFailures = failuresInRow > 1 ? `The last ${failuresInRow} refreshes failed. ` : "";
          callbacksRef.current.onStop(`Live tail stopped. ${lastFailures}${error.message}`);
        }
      } finally {
        busy = false;
      }
    }

    refresh();
    const timer = setInterval(refresh, intervalSeconds * 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
      events.forEach((name) => window.removeEventListener(name, markAction));
      // Frees the place of this live tail at once; without it, it ends after 30 s.
      apiFetch(`/api/otel/logs/tail/${tailId}?sourceId=${source.id}`, { method: "DELETE" }).catch(() => {});
    };
  }, [enabled, intervalSeconds, source.id, filtersKey, linesRef]);
}

// --- The page -------------------------------------------------------------------------------

function LogsExplorer({ source, sources, model, query, onQueryChange, refreshKey, themeKey }) {
  const { filters } = query;
  const range = useMemo(() => rangeForRequest(query.range), [query.range, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps -- A refresh moves a preset range to now.
  const body = { sourceId: source.id, range, filters };
  const [live, setLive] = useState(false);
  const [intervalSeconds, setIntervalSeconds] = useState(Math.max(LIVE_INTERVALS_SECONDS[0], model.limits.liveTailMinIntervalSeconds));
  const [liveLines, setLiveLines] = useState(null);
  const [liveNotice, setLiveNotice] = useState(null);
  const [selected, setSelected] = useState(null);

  const facets = useRequest("/api/otel/logs/facets", { sourceId: source.id, range }, true, refreshKey);
  const histogram = useRequest("/api/otel/logs/histogram", body, !live, refreshKey);
  const search = useRequest("/api/otel/logs/search", body, !live, refreshKey);

  const lines = live ? liveLines || [] : search.data?.lines || [];
  const linesRef = useRef(lines);
  linesRef.current = lines;

  // Live goes on from the lines on screen when the range ends now. After a
  // range in the past it starts with an empty list, from one minute ago.
  const startLive = () => {
    const rangeEndsNow = !(query.range?.from && query.range?.to);
    setLiveLines(rangeEndsNow ? search.data?.lines || [] : []);
    setLiveNotice(null);
    setLive(true);
  };
  const stopLive = useCallback((message) => {
    setLive(false);
    if (message) setLiveNotice({ tone: "warning", text: message });
  }, []);

  useLiveTail({
    source,
    filters,
    enabled: live,
    intervalSeconds,
    linesRef,
    onLines: (result) => {
      if (result.lines.length) setLiveLines((current) => mergeTailLines(current || [], result.lines, MAX_KEPT_LINES));
      if (result.tooMany) setLiveNotice({ tone: "warning", text: "More lines arrived than one refresh can show, so some were left out. Add a filter." });
      else if (result.skipped) setLiveNotice({ tone: "info", text: "The live tail was paused for a long time. It goes on from one hour ago." });
    },
    onStop: stopLive,
  });

  // A refresh loads the lines again, so an old live tail message is gone.
  useEffect(() => setLiveNotice(null), [refreshKey]);

  // New filters stop the live tail: the lines on screen would not match them.
  const setFilters = (next) => {
    if (live) stopLive(null);
    setLiveNotice(null);
    onQueryChange({ ...query, filters: next });
  };
  const error = facets.error || histogram.error || search.error;
  const textUsesIndex = search.data?.textUsesIndex ?? histogram.data?.textUsesIndex;
  const intervals = LIVE_INTERVALS_SECONDS.filter((seconds) => seconds >= model.limits.liveTailMinIntervalSeconds);

  return (
    <>
      <Filters filters={filters} facets={facets.data} onChange={setFilters} />
      {error && <Notice tone="danger" style={{ marginBottom: 12 }}>{error}</Notice>}
      {filters.text && textUsesIndex === false && (
        <Notice tone="info" style={{ marginBottom: 12 }}>
          This search does not use a text index on the body, so it reads every line in the time range. A shorter time range is faster.
        </Notice>
      )}

      {!live && (
        <div className="card otel-section">
          <div className="otel-section-title">
            <span>
              {histogram.data ? `${histogram.data.total.toLocaleString()} lines` : "Lines"}
              <span className="otel-muted otel-small"> (drag on the chart to choose a time range)</span>
            </span>
            <span className="otel-mapping-actions">
              {histogram.loading && <span className="otel-muted otel-small">Loading...</span>}
              <SqlButton sql={histogram.data?.sql} />
            </span>
          </div>
          {histogram.data && (
            <LogHistogram
              key={themeKey}
              bars={histogram.data.bars}
              stepSeconds={histogram.data.stepSeconds}
              themeKey={themeKey}
              onSelectRange={(selectedRange) => onQueryChange({ ...query, range: selectedRange })}
            />
          )}
        </div>
      )}

      {!live && (
        <SignalChart
          endpoint="/api/otel/logs/chart"
          signal="logs"
          sourceId={source.id}
          range={range}
          filters={filters}
          chart={query.chart}
          onChartChange={(chart) => onQueryChange({ ...query, chart })}
          measures={LOG_MEASURES}
          groups={LOG_GROUPS}
          facets={facets.data}
          refreshKey={refreshKey}
          themeKey={themeKey}
          what="lines"
        />
      )}

      <div className={`otel-log-body-grid ${selected ? "has-panel" : ""}`}>
        <div className="card otel-section otel-log-card">
          <div className="otel-section-title">
            <span>
              {live ? (
                <>
                  <span className="otel-live-dot" /> Live: {lines.length.toLocaleString()} lines
                  <span className="otel-muted otel-small"> (keeps the newest {MAX_KEPT_LINES.toLocaleString()})</span>
                </>
              ) : (
                <>Newest lines first</>
              )}
            </span>
            <span className="otel-mapping-actions">
              {!live && <SqlButton sql={search.data?.sql} />}
              <Select aria-label="Live tail interval" value={String(intervalSeconds)} onChange={(event) => setIntervalSeconds(Number(event.target.value))} style={{ width: 120 }}>
                {intervals.map((seconds) => <option key={seconds} value={String(seconds)}>Every {seconds} s</option>)}
              </Select>
              {live ? (
                <Button variant="secondary" size="sm" onClick={() => stopLive(null)}><Icon className="ti ti-player-pause" /> Stop live</Button>
              ) : (
                <Button variant="primary" size="sm" onClick={startLive} disabled={!search.data}><Icon className="ti ti-player-play" /> Live</Button>
              )}
            </span>
          </div>
          {liveNotice && <Notice tone={liveNotice.tone} style={{ marginBottom: 8 }}>{liveNotice.text}</Notice>}
          {!live && search.loading && !search.data && <div className="loading-spinner" />}
          {lines.length === 0 && !(search.loading && !live) ? (
            <div className="otel-muted otel-small">
              {live ? "Waiting for new lines..." : search.error ? "CHOps could not read the lines. See the message at the top of the page." : "No lines match the filters in this time range."}
            </div>
          ) : (
            <LineList lines={lines} selectedId={selected ? lineId(selected) : null} onSelect={setSelected} />
          )}
          {!live && search.data?.truncated && (
            <div className="otel-muted otel-small">Showing the newest {search.data.rowLimit.toLocaleString()} lines. Add a filter or choose a shorter time range to see others.</div>
          )}
        </div>
        {selected && <LineDetails source={source} sources={sources} line={selected} onClose={() => setSelected(null)} />}
      </div>
    </>
  );
}

export default function OtelLogs() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { auth } = useAuth();
  const { selectedClusterId } = useConnection();
  const { model, sources, allSources, error } = useOtelSources(selectedClusterId, "logs");
  const themeKey = useThemeKey();
  const [refreshKey, setRefreshKey] = useState(0);
  const query = useMemo(() => readLogQuery(searchParams), [searchParams]);
  const source = pickSource(sources, query.sourceId);
  const isAdmin = auth?.role === "admin" || auth?.role === "superadmin";

  function changeQuery(next) {
    setSearchParams(writeLogQuery({ ...next, sourceId: next.sourceId ?? source?.id }));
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
        <h2 className="section-title"><Icon className="ti ti-file-text" /> Logs</h2>
        {source && (
          <OtelToolbar
            viewsPage="logs"
            sources={sources}
            sourceId={source.id}
            onSourceChange={(id) => {
              rememberSource(id);
              changeQuery({ sourceId: id, range: query.range, filters: {} });
            }}
            range={query.range}
            onRangeChange={(range) => changeQuery({ ...query, range })}
            maxRangeMinutes={model.limits.maxRangeMinutes}
            defaultMinutes={model.limits.defaultRangeMinutes}
            onRefresh={() => setRefreshKey((value) => value + 1)}
          />
        )}
      </div>
      {!source && <NoSourceYet isAdmin={isAdmin} what="logs" />}
      {source && (
        <LogsExplorer
          key={source.id}
          source={source}
          sources={allSources || sources}
          model={model}
          query={query}
          onQueryChange={changeQuery}
          refreshKey={refreshKey}
          themeKey={themeKey}
        />
      )}
    </div>
  );
}
