// SPDX-License-Identifier: Apache-2.0
// SignalChart.jsx - the "Chart" part of the Traces and Logs pages: spans or
// log lines over time, with the filters of the page and an optional group by.
//
// The server answer has the same shape as a metric chart, so the chart option,
// "SQL" and "Add to dashboard" are the same as on the Metrics page.

import { useEffect, useMemo, useState } from "react";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import ChartCard from "../layout/ChartCard.jsx";
import { Button, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { chartPalette, themeColor } from "../../utils/echarts.js";
import { useAuth } from "../../App.jsx";
import AddToDashboard from "./AddToDashboard.jsx";
import CreateAlert from "./CreateAlert.jsx";
import { SqlButton } from "./TraceExplorer.jsx";
import { metricChartOption } from "./metricHelpers.js";
import { groupChoice, groupFromChoice } from "./signalChartHelpers.js";

function stepText(seconds) {
  if (seconds >= 3600) return `${seconds / 3600} h`;
  if (seconds >= 60) return `${seconds / 60} min`;
  return `${seconds} s`;
}

// "chart" is { open, measure, groupBy } from the URL. "measures" and "groups"
// are lists of [id, label]. "facets" gives the attribute keys to group by.
export default function SignalChart({ endpoint, signal, sourceId, range, filters, chart, onChartChange, measures, groups, facets, refreshKey, themeKey, what }) {
  const { auth } = useAuth();
  const [state, setState] = useState({ data: null, error: null, loading: false });
  const [adding, setAdding] = useState(false);
  const [alerting, setAlerting] = useState(false);
  const canAddToDashboard = ["editor", "admin", "superadmin"].includes(auth?.role);
  // Only admins can save alert rules.
  const canCreateAlert = ["admin", "superadmin"].includes(auth?.role);
  const body = JSON.stringify({ sourceId, range, filters, measure: chart.measure, groupBy: chart.groupBy });

  useEffect(() => {
    if (!chart.open) return undefined;
    let cancelled = false;
    setState((previous) => ({ ...previous, loading: true, error: null }));
    apiFetch(endpoint, { method: "POST", body })
      .then((data) => !cancelled && setState({ data, error: null, loading: false }))
      .catch((error) => !cancelled && setState({ data: null, error: error.message, loading: false }));
    return () => {
      cancelled = true;
    };
  }, [endpoint, body, chart.open, refreshKey]);

  const result = state.data;
  const option = useMemo(
    () => (result ? metricChartOption(result, chartPalette(), themeColor("--text-secondary", "#8a8f98")) : null),
    [result, themeKey], // eslint-disable-line react-hooks/exhaustive-deps -- New colors when the theme changes.
  );
  const measureLabel = measures.find(([id]) => id === chart.measure)?.[1] ?? chart.measure;
  const chartName = `${measureLabel}${chart.groupBy ? ` by ${chart.groupBy.key || chart.groupBy.scope}` : ""}`;
  const set = (part) => onChartChange({ ...chart, ...part });

  if (!chart.open) {
    return (
      <div className="otel-section-title otel-chart-closed">
        <span>Chart</span>
        <Button variant="secondary" size="sm" onClick={() => set({ open: true })}>
          <Icon className="ti ti-chart-line" /> Chart these {what}
        </Button>
      </div>
    );
  }

  const keyed = (scope, keys) => (keys || []).map((key) => [`${scope}:${key}`, `${key}${scope === "resource" ? " (resource)" : ""}`]);
  const groupOptions = [...groups, ...keyed("attribute", facets?.attributeKeys), ...keyed("resource", facets?.resourceKeys)];
  const current = groupChoice(chart.groupBy);
  if (current && !groupOptions.some(([id]) => id === current)) groupOptions.push([current, current.replace(/^(attribute|resource):/, "")]);

  return (
    <div className="card otel-section otel-signal-chart">
      <div className="otel-section-title">
        <span>
          Chart of the {what}
          {result && <span className="otel-muted otel-small"> {measureLabel}, each point is {stepText(result.stepSeconds)}</span>}
        </span>
        <span className="otel-mapping-actions">
          {state.loading && <span className="otel-muted otel-small">Loading...</span>}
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
          <Button variant="ghost" size="sm" onClick={() => set({ open: false })} aria-label="Close the chart">
            <Icon className="ti ti-x" />
          </Button>
        </span>
      </div>
      <div className="otel-filter-row">
        <Select aria-label="Chart measure" value={chart.measure} onChange={(event) => set({ measure: event.target.value })} style={{ width: 200 }}>
          {measures.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </Select>
        <span className="otel-muted otel-small">Group by</span>
        <Select aria-label="Chart group by" value={current} onChange={(event) => set({ groupBy: groupFromChoice(event.target.value) })} style={{ width: 220 }}>
          <option value="">No group</option>
          {groupOptions.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </Select>
      </div>
      {state.error && <Notice tone="danger" style={{ marginTop: 8 }}>{state.error}</Notice>}
      {result && !result.lines.length ? (
        <div className="otel-muted otel-small">No {what} match the filters in this time range.</div>
      ) : (
        <ChartCard key={`signal-${themeKey}`} option={option} height={300} loading={!option && !state.error} />
      )}
      {result?.moreLines && <div className="otel-muted otel-small">The chart shows the {result.maxLines} groups with the most {what}. Add a filter to see others.</div>}
      {adding && result && (
        <AddToDashboard result={result} range={range} defaultName={chartName} onClose={() => setAdding(false)} />
      )}
      {alerting && (
        <CreateAlert
          request={{ signal, sourceId, range, filters, measure: chart.measure, groupBy: chart.groupBy }}
          defaultName={`OTel ${signal === "logs" ? "log lines" : "spans"}: ${chart.measure === "count" ? "count" : measureLabel}${chart.groupBy ? ` by ${chart.groupBy.key || chart.groupBy.scope}` : ""}`}
          onClose={() => setAlerting(false)}
        />
      )}
    </div>
  );
}
