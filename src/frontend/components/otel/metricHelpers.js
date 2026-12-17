// SPDX-License-Identifier: Apache-2.0
// metricHelpers.js - helpers of the Metrics page: the choices in the URL,
// numbers with their units, the chart option, and the chart for a dashboard.
// No React here, so the rules are easy to test.

import { RANGE_PRESETS, TIME_AXIS_LABELS, hasLonePoints } from "./traceHelpers.js";

export const METRIC_TYPES = ["gauge", "sum", "histogram", "exponential_histogram", "summary"];

// Short names for the type badges.
export const TYPE_LABELS = { exponential_histogram: "exp histogram" };

export const AGGREGATION_LABELS = {
  avg: "Average",
  min: "Minimum",
  max: "Maximum",
  sum: "Sum of the series",
  last: "Last value",
  rate: "Rate per second",
  increase: "Increase in each step",
  p50: "p50",
  p90: "p90",
  p95: "p95",
  p99: "p99",
};

// A histogram has its own words for two of them.
export function aggregationLabel(aggregation, type) {
  const histogram = type === "histogram" || type === "exponential_histogram" || type === "summary";
  if (histogram && aggregation === "avg") return "Average of the values";
  if (histogram && aggregation === "rate") return "Count per second";
  // The application made the quantiles. They cannot be added up across series.
  if (type === "summary" && /^p\d+$/.test(aggregation)) return `${aggregation}, average of the series`;
  return AGGREGATION_LABELS[aggregation] || aggregation;
}

// The aggregations of a metric, as the server has them (metrics.js). A sum
// that is not monotonic (for example open connections) is shown like a gauge.
export function aggregationsFor(metric) {
  if (metric.type === "histogram" || metric.type === "exponential_histogram" || metric.type === "summary") return ["p50", "p90", "p95", "p99", "avg", "rate"];
  if (metric.type === "sum" && metric.monotonic !== false) return ["rate", "increase"];
  return ["avg", "min", "max", "sum", "last"];
}

export const SCOPE_LABELS = { service: "service", attribute: "attribute", resource: "resource", label: "label" };

export function keyLabel({ key, scope }) {
  return scope === "attribute" || scope === "label" || scope === "service" ? key : `${key} (${SCOPE_LABELS[scope]})`;
}

// --- Choices in the URL -----------------------------------------------------------

// A filter is "scope:key=value" and a group key is "scope:key".
function readKey(text) {
  const index = text.indexOf(":");
  if (index <= 0) return null;
  const scope = text.slice(0, index);
  if (!SCOPE_LABELS[scope]) return null;
  return { scope, key: text.slice(index + 1) };
}

function readFilter(text) {
  const equals = text.indexOf("=");
  if (equals <= 0) return null;
  const key = readKey(text.slice(0, equals));
  return key && key.key ? { ...key, value: text.slice(equals + 1) } : null;
}

export function readMetricQuery(searchParams) {
  const number = Number(searchParams.get("source"));
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const preset = RANGE_PRESETS.find((item) => item.id === searchParams.get("range"));
  const type = searchParams.get("type");
  const name = searchParams.get("metric");
  return {
    sourceId: Number.isInteger(number) && number > 0 ? number : null,
    range: from && to ? { from, to } : preset ? { preset: preset.id } : {},
    metric: name && METRIC_TYPES.includes(type) ? { name, type } : null,
    aggregation: searchParams.get("agg") || "",
    filters: searchParams.getAll("f").map(readFilter).filter(Boolean),
    groupBy: searchParams.getAll("g").map(readKey).filter((item) => item?.key).slice(0, 2),
  };
}

export function writeMetricQuery({ sourceId, range = {}, metric, aggregation, filters = [], groupBy = [] }) {
  const params = new URLSearchParams();
  if (sourceId) params.set("source", String(sourceId));
  if (range.from && range.to) {
    params.set("from", range.from);
    params.set("to", range.to);
  } else if (range.preset) {
    params.set("range", range.preset);
  }
  if (metric) {
    params.set("metric", metric.name);
    params.set("type", metric.type);
  }
  if (aggregation) params.set("agg", aggregation);
  for (const filter of filters) params.append("f", `${filter.scope}:${filter.key}=${filter.value ?? ""}`);
  for (const group of groupBy) params.append("g", `${group.scope}:${group.key}`);
  return params;
}

// The metrics that match the search text, in name, unit or description.
export function searchMetrics(metrics, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return metrics;
  return metrics.filter((metric) => {
    const haystack = `${metric.name} ${metric.type} ${metric.unit} ${metric.description}`.toLowerCase();
    return words.every((word) => haystack.includes(word));
  });
}

// --- Numbers with units ---------------------------------------------------------------

const SI = [
  [1e12, "T"],
  [1e9, "G"],
  [1e6, "M"],
  [1e3, "k"],
];
const BYTES = [
  [1024 ** 4, "TiB"],
  [1024 ** 3, "GiB"],
  [1024 ** 2, "MiB"],
  [1024, "KiB"],
];
const SECONDS_IN = { ns: 1e-9, us: 1e-6, ms: 1e-3, s: 1 };

function short(value) {
  const size = Math.abs(value);
  if (size !== 0 && size < 0.001) return value.toExponential(2);
  return String(Number(value.toPrecision(3)));
}

function scaled(value, steps, baseUnit) {
  for (const [size, name] of steps) {
    if (Math.abs(value) >= size) return `${short(value / size)} ${name}`;
  }
  return baseUnit ? `${short(value)} ${baseUnit}` : short(value);
}

function duration(seconds) {
  const size = Math.abs(seconds);
  if (size === 0) return "0";
  if (size < 1e-6) return `${short(seconds * 1e9)} ns`;
  if (size < 1e-3) return `${short(seconds * 1e6)} µs`;
  if (size < 1) return `${short(seconds * 1e3)} ms`;
  if (size < 120) return `${short(seconds)} s`;
  if (size < 7200) return `${short(seconds / 60)} min`;
  return `${short(seconds / 3600)} h`;
}

// The unit of the chart values: a rate is "per second" and has no unit of
// its own, except bytes and time.
export function valueUnit(unit, aggregation, type) {
  const perSecond = aggregation === "rate";
  if ((type === "histogram" || type === "exponential_histogram" || type === "summary") && perSecond) return { unit: "", perSecond: true };
  return { unit: unit || "", perSecond };
}

// A value as text, with its unit. Units are the UCUM codes of OpenTelemetry:
// "By" bytes, "s" and "ms" time, "1" no unit, "{request}" a count of requests.
export function formatMetricValue(value, unit = "", perSecond = false) {
  if (value === null || value === undefined || Number.isNaN(value)) return "-";
  const suffix = perSecond ? "/s" : "";
  if (unit === "By") return `${scaled(value, BYTES, "B")}${suffix}`;
  if (unit === "bit" || unit === "bits") return `${scaled(value, SI, "bit")}${suffix}`;
  if (SECONDS_IN[unit]) return `${duration(value * SECONDS_IN[unit])}${suffix}`;
  if (unit === "%") return `${short(value)}%${suffix}`;
  if (unit === "1" || unit === "") return `${scaled(value, SI, "")}${suffix}`;
  const word = unit.replace(/^\{(.*)\}$/, "$1");
  return `${scaled(value, SI, "")} ${word}${suffix}`;
}

// --- The chart --------------------------------------------------------------------------

export function lineName(line, groupBy, metricName) {
  const parts = line.groups.slice(0, groupBy.length).map((value) => value || "(empty)");
  return parts.length ? parts.join(" / ") : metricName;
}

// Most lines a tooltip lists, the highest values first.
const TOOLTIP_LINES = 12;

export function metricChartOption(result, palette, textColor) {
  const { unit, perSecond } = valueUnit(result.metric.unit, result.aggregation, result.metric.type);
  const format = (value) => formatMetricValue(value, unit, perSecond);
  const manyLines = result.lines.length > 1;
  const percentile = /^p\d+$/.test(result.aggregation);
  const aboveSets = result.lines.map((line) => new Set(line.above));
  return {
    animation: false,
    color: palette,
    grid: { left: 8, right: 16, top: 16, bottom: manyLines ? 40 : 8, containLabel: true },
    legend: manyLines ? { type: "scroll", bottom: 0, itemWidth: 12, itemHeight: 8, textStyle: { fontSize: 11, color: textColor } } : { show: false },
    tooltip: {
      trigger: "axis",
      confine: true,
      formatter: (items) => {
        const list = (Array.isArray(items) ? items : [items]).filter((item) => item.value?.[1] !== null && item.value?.[1] !== undefined);
        if (!list.length) return "";
        const time = timeText(list[0].value[0]);
        const sorted = [...list].sort((a, b) => b.value[1] - a.value[1]);
        const rows = sorted.slice(0, TOOLTIP_LINES).map((item) => {
          const above = percentile && aboveSets[item.seriesIndex]?.has(item.value[0]);
          const text = above ? `above ${format(item.value[1])}` : format(item.value[1]);
          return `${item.marker}${escapeHtml(item.seriesName)}: <b>${escapeHtml(text)}</b>`;
        });
        if (sorted.length > TOOLTIP_LINES) rows.push(`and ${sorted.length - TOOLTIP_LINES} more`);
        return [escapeHtml(time), ...rows].join("<br/>");
      },
    },
    xAxis: { type: "time", min: Date.parse(result.range.from), max: Date.parse(result.range.to), axisLabel: { hideOverlap: true, formatter: TIME_AXIS_LABELS }, splitLine: { show: false } },
    yAxis: { type: "value", scale: !percentile && result.aggregation !== "rate" && result.aggregation !== "increase", axisLabel: { formatter: format }, splitLine: { lineStyle: { opacity: 0.35 } } },
    series: result.lines.map((line) => ({
      name: lineName(line, result.groupBy, result.metric.name),
      type: "line",
      data: line.points,
      showSymbol: hasLonePoints(line.points.map((point) => point[1])),
      symbol: "circle",
      symbolSize: 4,
      // Data can arrive less often than one point for each step.
      connectNulls: true,
      // Thinner lines when there are many, so they stay apart.
      lineStyle: { width: result.lines.length > 10 ? 1 : 1.5 },
      emphasis: { focus: "series" },
    })),
  };
}

// A local time as "YYYY-MM-DD HH:MM:SS", like the other OTel pages.
function timeText(ms) {
  const date = new Date(ms);
  const two = (number) => String(number).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

// --- Add to dashboard -----------------------------------------------------------------------

export function rangeMinutes(range) {
  if (range?.from && range?.to) return Math.max(1, Math.round((Date.parse(range.to) - Date.parse(range.from)) / 60000));
  return RANGE_PRESETS.find((item) => item.id === range?.preset)?.minutes ?? null;
}

// The chart that "Add to dashboard" saves: a multi line chart of the SQL,
// for the last {minutes} minutes, with the time range of the page as default.
export function dashboardChart({ result, name, dashboardId, minutes, position }) {
  return {
    name,
    dashboardId,
    gridRow: position.row,
    gridCol: position.col,
    sqlQuery: result.dashboardSql,
    chartType: "line",
    chartSubtype: "multi_line",
    config: {
      time: "time",
      series: "series",
      value: "value",
      xLabel: "",
      yLabel: result.metric.unit || "",
      showLegend: true,
      paramDefaults: { minutes: String(minutes) },
    },
  };
}

export const TIME_WINDOW_LABEL = "Time window (minutes)";

// The filter settings of a dashboard with a clear label on the "minutes"
// filter of a metric chart. null when nothing needs to change: the dashboard
// already has a label for it, which may be the user's own.
export function filtersWithTimeWindowLabel(filters) {
  const current = filters && typeof filters === "object" ? filters : {};
  if (current.minutes?.label) return null;
  return { ...current, minutes: { ...current.minutes, label: TIME_WINDOW_LABEL } };
}

// The first free place on the grid of a dashboard.
export function freeGridPosition(charts, columns = 2) {
  const used = new Set(charts.map((chart) => `${chart.gridRow}-${chart.gridCol}`));
  for (let row = 0; ; row++) {
    for (let col = 0; col < columns; col++) {
      if (!used.has(`${row}-${col}`)) return { row, col };
    }
  }
}
