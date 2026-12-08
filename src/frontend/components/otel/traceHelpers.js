// SPDX-License-Identifier: Apache-2.0
// traceHelpers.js - helpers of the Traces pages: the filters in the URL, the
// time range, durations as text, the waterfall rows, and the chart options.
// No React here, so the rules are easy to test.

import { SPAN_MEASURES, readChartQuery, writeChartQuery } from "./signalChartHelpers.js";

export const RANGE_PRESETS = [
  { id: "15m", minutes: 15, label: "Last 15 minutes" },
  { id: "1h", minutes: 60, label: "Last 1 hour" },
  { id: "6h", minutes: 360, label: "Last 6 hours" },
  { id: "24h", minutes: 1440, label: "Last 24 hours" },
  { id: "7d", minutes: 10080, label: "Last 7 days" },
];

// --- Filters in the URL ----------------------------------------------------------
// Filters live in the URL, so a user can share a link to the same view.

function attributeFromText(text, resource) {
  const index = text.indexOf("=");
  if (index <= 0) return null;
  return { key: text.slice(0, index), value: text.slice(index + 1), resource };
}

export function readTraceQuery(searchParams) {
  const number = (name) => {
    const value = searchParams.get(name);
    return value === null || value === "" || Number.isNaN(Number(value)) ? null : Number(value);
  };
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const preset = RANGE_PRESETS.find((item) => item.id === searchParams.get("range"));
  return {
    sourceId: number("source"),
    range: from && to ? { from, to } : preset ? { preset: preset.id } : {},
    filters: {
      service: searchParams.get("service") || "",
      name: searchParams.get("name") || "",
      kind: searchParams.get("kind") || "",
      status: searchParams.get("status") || "",
      minDurationMs: number("min"),
      maxDurationMs: number("max"),
      rootOnly: searchParams.get("root") === "1",
      attributes: [
        ...searchParams.getAll("sa").map((text) => attributeFromText(text, false)),
        ...searchParams.getAll("ra").map((text) => attributeFromText(text, true)),
      ].filter(Boolean),
    },
    chart: readChartQuery(searchParams, SPAN_MEASURES),
  };
}

export function writeTraceQuery({ sourceId, range = {}, filters = {}, chart }) {
  const params = new URLSearchParams();
  if (sourceId) params.set("source", String(sourceId));
  if (range.from && range.to) {
    params.set("from", range.from);
    params.set("to", range.to);
  } else if (range.preset) {
    params.set("range", range.preset);
  }
  const set = (name, value) => {
    if (value !== null && value !== undefined && value !== "") params.set(name, String(value));
  };
  set("service", filters.service);
  set("name", filters.name);
  set("kind", filters.kind);
  set("status", filters.status);
  set("min", filters.minDurationMs);
  set("max", filters.maxDurationMs);
  if (filters.rootOnly) params.set("root", "1");
  for (const attribute of filters.attributes || []) {
    if (attribute.key) params.append(attribute.resource ? "ra" : "sa", `${attribute.key}=${attribute.value ?? ""}`);
  }
  return writeChartQuery(params, chart);
}

// The range to send to the server. A preset ends now, so it moves on with
// each refresh. No range gives the default range of App Config.
export function rangeForRequest(range, now = new Date()) {
  if (range?.from && range?.to) return { from: range.from, to: range.to };
  const preset = RANGE_PRESETS.find((item) => item.id === range?.preset);
  if (!preset) return {};
  return { from: new Date(now.getTime() - preset.minutes * 60000).toISOString(), to: now.toISOString() };
}

export function rangeLabel(range, defaultMinutes) {
  if (range?.from && range?.to) return "Custom range";
  const preset = RANGE_PRESETS.find((item) => item.id === range?.preset);
  if (preset) return preset.label;
  const match = RANGE_PRESETS.find((item) => item.minutes === defaultMinutes);
  return match ? match.label : `Last ${defaultMinutes} minutes`;
}

// --- Numbers as text ---------------------------------------------------------------

export function formatDurationMs(ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return "-";
  if (ms === 0) return "0";
  if (ms < 1) return `${Math.round(ms * 1000)} µs`;
  if (ms < 1000) return `${Number(ms.toPrecision(3))} ms`;
  if (ms < 60000) return `${Number((ms / 1000).toPrecision(3))} s`;
  return `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
}

export function formatDurationNs(ns) {
  return formatDurationMs(Number(ns) / 1e6);
}

export function formatPercent(part, whole) {
  if (!whole) return "-";
  const value = (part / whole) * 100;
  if (value === 0) return "0%";
  return value < 0.1 ? "<0.1%" : `${Number(value.toPrecision(2))}%`;
}

// A rate is shown per second, or per minute when all rates are below one per
// second. One unit for all values of a table or chart makes them easy to compare.
export function rateUnit(perSecondValues) {
  return Math.max(0, ...perSecondValues) >= 1 ? "s" : "min";
}

export function formatRate(perSecond, unit = "s") {
  const value = unit === "min" ? perSecond * 60 : perSecond;
  if (!value) return `0/${unit}`;
  if (value < 0.01) return `<0.01/${unit}`;
  return `${Number(value.toPrecision(3))}/${unit}`;
}

function padTwo(number) {
  return String(number).padStart(2, "0");
}

// A span start time as local "YYYY-MM-DD HH:MM:SS.mmm".
export function formatSpanTime(startNs) {
  const date = new Date(Number(BigInt(startNs) / 1000000n));
  const day = `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())}`;
  const time = `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}:${padTwo(date.getSeconds())}`;
  return `${day} ${time}.${String(date.getMilliseconds()).padStart(3, "0")}`;
}

export function spanStartIso(startNs) {
  return new Date(Number(BigInt(startNs) / 1000000n)).toISOString();
}

// --- Waterfall -----------------------------------------------------------------------

// The spans of a trace in waterfall order: each span under its parent, children
// in start order. A span whose parent is not in the trace is shown as a root.
// The walk uses a stack, so a very deep trace cannot overflow the call stack.
export function waterfallRows(spans) {
  if (!spans.length) return [];
  const byId = new Map(spans.map((span) => [span.spanId, span]));
  const children = new Map();
  const roots = [];
  for (const span of spans) {
    const parent = span.parentSpanId;
    if (parent && parent !== span.spanId && byId.has(parent)) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(span);
    } else {
      roots.push(span);
    }
  }

  const traceStart = spans.reduce((min, span) => (BigInt(span.startNs) < min ? BigInt(span.startNs) : min), BigInt(spans[0].startNs));
  const rows = [];
  const visited = new Set();
  const walk = (start) => {
    const stack = [[start, 0]];
    while (stack.length) {
      const [span, depth] = stack.pop();
      if (visited.has(span.spanId)) continue;
      visited.add(span.spanId);
      const childList = children.get(span.spanId) || [];
      rows.push({
        span,
        depth,
        offsetMs: Number(BigInt(span.startNs) - traceStart) / 1e6,
        durationMs: span.durationNs / 1e6,
        childCount: childList.length,
      });
      for (let index = childList.length - 1; index >= 0; index -= 1) stack.push([childList[index], depth + 1]);
    }
  };
  roots.forEach(walk);
  // Spans in a parent loop are not under any root. Show them at the end.
  for (const span of spans) if (!visited.has(span.spanId)) walk(span);
  return rows;
}

// The rows without the children of collapsed spans. "rows" come from
// waterfallRows(), so all children of a span follow it, with a larger depth.
// A collapsed row gets "collapsed: true" and "hiddenCount".
export function visibleRows(rows, collapsed) {
  if (!collapsed?.size) return rows;
  const shown = [];
  let index = 0;
  while (index < rows.length) {
    const row = rows[index];
    let next = index + 1;
    while (next < rows.length && rows[next].depth > row.depth) next += 1;
    if (collapsed.has(row.span.spanId) && next > index + 1) {
      shown.push({ ...row, collapsed: true, hiddenCount: next - index - 1 });
      index = next;
    } else {
      shown.push(row);
      index += 1;
    }
  }
  return shown;
}

// The span ids of the parents of a span, up to the root.
export function ancestorIds(rows, spanId) {
  const parentOf = new Map(rows.map((row) => [row.span.spanId, row.span.parentSpanId]));
  const ids = [];
  const seen = new Set();
  let current = parentOf.get(spanId);
  while (current && parentOf.has(current) && !seen.has(current)) {
    ids.push(current);
    seen.add(current);
    current = parentOf.get(current);
  }
  return ids;
}

// The span ids of the error spans, in the order of the waterfall.
export function errorSpanIds(rows) {
  return rows.filter((row) => row.span.status === "error").map((row) => row.span.spanId);
}

// The critical path: the spans that set the duration of the trace. From the
// end of the root span it goes back in time. At each step it takes the child
// that ends last before the current time; the time that no child covers
// belongs to the parent. A child that ends after its parent counts only up to
// the end of the parent. Gives a Set of span ids.
export function criticalPath(rows) {
  const onPath = new Set();
  if (!rows.length) return onPath;
  const children = new Map();
  const byId = new Map(rows.map((row) => [row.span.spanId, row]));
  for (const row of rows) {
    const parent = row.span.parentSpanId;
    if (parent && byId.has(parent) && parent !== row.span.spanId) {
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(row);
    }
  }
  const end = (row) => row.offsetMs + row.durationMs;
  // The root that ends last is where the trace ends.
  const roots = rows.filter((row) => !byId.has(row.span.parentSpanId) || row.span.parentSpanId === row.span.spanId);
  const root = (roots.length ? roots : rows).reduce((last, row) => (end(row) > end(last) ? row : last));
  const work = [[root, end(root)]];
  while (work.length) {
    const [row, limit] = work.pop();
    if (onPath.has(row.span.spanId)) continue;
    onPath.add(row.span.spanId);
    let cursor = Math.min(end(row), limit);
    let candidates = children.get(row.span.spanId) || [];
    while (true) {
      candidates = candidates.filter((child) => child.offsetMs < cursor && !onPath.has(child.span.spanId));
      if (!candidates.length) break;
      const next = candidates.reduce((best, child) => (Math.min(end(child), cursor) > Math.min(end(best), cursor) ? child : best));
      work.push([next, cursor]);
      cursor = next.offsetMs;
    }
  }
  return onPath;
}

export function traceSummary(rows) {
  const end = rows.reduce((max, row) => Math.max(max, row.offsetMs + row.durationMs), 0);
  return {
    spans: rows.length,
    durationMs: end,
    services: new Set(rows.map((row) => row.span.service)).size,
    errors: rows.filter((row) => row.span.status === "error").length,
  };
}

// The same color for a service in every chart of the trace.
export function serviceColors(services, palette) {
  const sorted = [...new Set(services)].sort();
  return new Map(sorted.map((service, index) => [service, palette[index % palette.length]]));
}

// Rows the waterfall shows at a time. More rows get a scroll bar.
export const WATERFALL_VISIBLE_ROWS = 30;
export const WATERFALL_ROW_HEIGHT = 22;

export function waterfallHeight(rowCount) {
  return Math.min(Math.max(rowCount, 3), WATERFALL_VISIBLE_ROWS) * WATERFALL_ROW_HEIGHT + 48;
}

// "serviceColorMap" keeps the colors of the whole trace when some rows are
// collapsed. Without it, the colors come from the rows.
// "criticalIds" (a Set) dims the bars that are not on the critical path.
export function waterfallOption(rows, { palette, errorColor, selectedSpanId, textColor, mutedColor, serviceColorMap, criticalIds }) {
  const colors = serviceColorMap || serviceColors(rows.map((row) => row.span.service), palette);
  const total = Math.max(traceSummary(rows).durationMs, 0.001);
  const scroll = rows.length > WATERFALL_VISIBLE_ROWS;
  const indent = (depth) => " ".repeat(Math.min(depth, 20));

  return {
    animation: false,
    // Room on the right for the duration text of the longest bars.
    grid: { left: 8, right: scroll ? 76 : 60, top: 28, bottom: 8, containLabel: true },
    tooltip: {
      confine: true,
      formatter: (point) => {
        const row = rows[point.dataIndex];
        const status = row.span.status === "error" ? `<br/>Error${row.span.statusMessage ? `: ${row.span.statusMessage}` : ""}` : "";
        return `${row.span.service}<br/><b>${row.span.name}</b><br/>${formatDurationMs(row.durationMs)}, starts at ${formatDurationMs(row.offsetMs)}${status}`;
      },
    },
    xAxis: {
      type: "value",
      position: "top",
      min: 0,
      max: total,
      axisLabel: { formatter: (value) => formatDurationMs(value), hideOverlap: true },
      splitLine: { lineStyle: { opacity: 0.35 } },
    },
    yAxis: {
      type: "category",
      inverse: true,
      data: rows.map((row) => `${indent(row.depth)}${row.collapsed ? "▸ " : ""}${row.span.service}: ${row.span.name}${row.collapsed ? ` (+${row.hiddenCount})` : ""}`),
      axisTick: { show: false },
      axisLabel: { width: 300, overflow: "truncate", color: textColor, fontSize: 11 },
    },
    dataZoom: scroll
      ? [
          {
            type: "slider",
            yAxisIndex: 0,
            right: 4,
            width: 14,
            startValue: 0,
            endValue: WATERFALL_VISIBLE_ROWS - 1,
            showDetail: false,
            brushSelect: false,
            zoomLock: true,
          },
          { type: "inside", yAxisIndex: 0, zoomOnMouseWheel: false, moveOnMouseWheel: true, zoomLock: true },
        ]
      : [],
    series: [
      {
        type: "custom",
        // No clip, or the duration text after the longest bars is cut. The
        // scroll bar already leaves out the rows that are not in view.
        clip: false,
        encode: { x: [1, 2], y: 0 },
        data: rows.map((row, index) => [index, row.offsetMs, row.offsetMs + row.durationMs]),
        renderItem: (params, api) => {
          const row = rows[params.dataIndex];
          const start = api.coord([api.value(1), api.value(0)]);
          const end = api.coord([api.value(2), api.value(0)]);
          const height = api.size([0, 1])[1] * 0.62;
          const width = Math.max(end[0] - start[0], 2);
          const selected = row.span.spanId === selectedSpanId;
          const isError = row.span.status === "error";
          return {
            type: "group",
            children: [
              {
                type: "rect",
                shape: { x: start[0], y: start[1] - height / 2, width, height, r: 2 },
                style: {
                  fill: colors.get(row.span.service),
                  opacity: criticalIds && !criticalIds.has(row.span.spanId) ? 0.25 : 1,
                  stroke: isError ? errorColor : selected ? textColor : null,
                  lineWidth: isError || selected ? 2 : 0,
                },
              },
              {
                type: "text",
                style: {
                  x: start[0] + width + 4,
                  y: start[1],
                  text: formatDurationMs(row.durationMs),
                  fill: isError ? errorColor : mutedColor,
                  fontSize: 10,
                  verticalAlign: "middle",
                },
              },
            ],
          };
        },
      },
    ],
  };
}

// --- RED charts ----------------------------------------------------------------------

// Labels of a time axis: the time of day, and the date at the start of a day.
// Without this, ECharts writes only the day number ("2") at midnight.
export const TIME_AXIS_LABELS = {
  year: "{yyyy}",
  month: "{MMM} {d}",
  day: "{MMM} {d}",
  hour: "{HH}:{mm}",
  minute: "{HH}:{mm}",
  second: "{HH}:{mm}:{ss}",
};

function timeAxis() {
  return { type: "time", axisLabel: { hideOverlap: true, formatter: TIME_AXIS_LABELS }, splitLine: { show: false } };
}

// True when a point has no value on both sides. A line cannot show such a
// point, so the series then shows a dot for each point.
export function hasLonePoints(values) {
  return values.some((value, index) => value !== null && values[index - 1] == null && values[index + 1] == null);
}

function lineSeries(name, data, color) {
  const dots = hasLonePoints(data.map((point) => point[1]));
  return {
    name,
    type: "line",
    data,
    showSymbol: dots,
    symbol: "circle",
    symbolSize: 4,
    connectNulls: false,
    lineStyle: { width: 1.5, color },
    itemStyle: { color },
  };
}

export function redOptions(points, stepSeconds, palette, errorColor) {
  const unit = rateUnit(points.map((point) => point.requests / stepSeconds));
  const grid = { left: 8, right: 16, top: 16, bottom: 8, containLabel: true };
  const base = { animation: false, grid, xAxis: timeAxis(), tooltip: { trigger: "axis", confine: true } };
  return {
    requests: {
      ...base,
      tooltip: { ...base.tooltip, valueFormatter: (value) => formatRate(value, unit) },
      yAxis: { type: "value", axisLabel: { formatter: (value) => formatRate(value, unit) }, splitLine: { lineStyle: { opacity: 0.35 } } },
      series: [
        {
          name: "Requests",
          type: "bar",
          data: points.map((point) => [point.time, point.requests / stepSeconds]),
          itemStyle: { color: palette[0] },
          barMaxWidth: 12,
        },
      ],
    },
    errors: {
      ...base,
      tooltip: { ...base.tooltip, valueFormatter: (value) => (value === null || value === undefined ? "-" : `${Number(value.toPrecision(3))}%`) },
      yAxis: { type: "value", min: 0, axisLabel: { formatter: "{value}%" }, splitLine: { lineStyle: { opacity: 0.35 } } },
      series: [lineSeries("Error rate", points.map((point) => [point.time, point.requests ? (point.errors / point.requests) * 100 : null]), errorColor)],
    },
    durations: {
      ...base,
      legend: { top: 0, right: 0, itemWidth: 12, itemHeight: 8, textStyle: { fontSize: 11 } },
      grid: { ...grid, top: 28 },
      tooltip: { ...base.tooltip, valueFormatter: (value) => formatDurationNs(value) },
      yAxis: { type: "value", axisLabel: { formatter: (value) => formatDurationNs(value) }, splitLine: { lineStyle: { opacity: 0.35 } } },
      series: [
        lineSeries("p50", points.map((point) => [point.time, point.p50]), palette[1]),
        lineSeries("p90", points.map((point) => [point.time, point.p90]), palette[2]),
        lineSeries("p99", points.map((point) => [point.time, point.p99]), palette[3]),
      ],
    },
  };
}
