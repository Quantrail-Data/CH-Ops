// SPDX-License-Identifier: Apache-2.0
// logHelpers.js - helpers of the Logs page: the filters in the URL, the
// severity colors, the histogram option, and the merge of live tail lines.
// No React here, so the rules are easy to test.

import { RANGE_PRESETS, TIME_AXIS_LABELS, formatSpanTime } from "./traceHelpers.js";
import { LOG_MEASURES, readChartQuery, writeChartQuery } from "./signalChartHelpers.js";

// From the most to the least severe. "unset" is a line with no severity.
export const SEVERITIES = ["fatal", "error", "warn", "info", "debug", "trace", "unset"];

// The keys of the color tokens of each severity, with a color to use when the
// theme has no such token.
const SEVERITY_COLORS = {
  fatal: ["--color-danger-strong", "#a1121a"],
  error: ["--color-danger", "#e5484d"],
  warn: ["--color-warning", "#f5a524"],
  info: ["--color-info", "#3e8bf5"],
  debug: ["--text-muted", "#8a8f98"],
  trace: ["--border-strong", "#b4b8bf"],
  unset: ["--border-default", "#cfd2d6"],
};

export function severityColors(readToken) {
  return Object.fromEntries(SEVERITIES.map((severity) => [severity, readToken(...SEVERITY_COLORS[severity])]));
}

// The most lines the page keeps. Older lines drop off the end.
export const MAX_KEPT_LINES = 5000;
export const LIVE_INTERVALS_SECONDS = [5, 10, 30, 60];
// Live tail stops after this long without a click, a key or a scroll.
export const LIVE_IDLE_STOP_MS = 15 * 60 * 1000;
// The live tail stops only after this many failed refreshes in a row. One slow
// or lost refresh does not stop it.
export const LIVE_MAX_FAILURES_IN_ROW = 3;

// What the live tail does after a failed refresh: "ignore" (a refresh that came
// a little early), "retry" (try again at the next interval) or "stop".
// "failuresInRow" counts this failure too.
export function liveTailErrorAction(error, failuresInRow) {
  if (error?.data?.reason === "live-tail-too-often") return "ignore";
  // The request itself is wrong, or the limit of live tails is reached: a retry gives the same answer.
  if (error?.status >= 400 && error?.status < 500) return "stop";
  return failuresInRow >= LIVE_MAX_FAILURES_IN_ROW ? "stop" : "retry";
}

// --- Filters in the URL -----------------------------------------------------------

function attributeFromText(text, resource) {
  const index = text.indexOf("=");
  if (index <= 0) return null;
  return { key: text.slice(0, index), value: text.slice(index + 1), resource };
}

export function readLogQuery(searchParams) {
  const number = Number(searchParams.get("source"));
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const preset = RANGE_PRESETS.find((item) => item.id === searchParams.get("range"));
  return {
    sourceId: Number.isInteger(number) && number > 0 ? number : null,
    range: from && to ? { from, to } : preset ? { preset: preset.id } : {},
    filters: {
      service: searchParams.get("service") || "",
      severities: (searchParams.get("severity") || "").split(",").filter((item) => SEVERITIES.includes(item)),
      text: searchParams.get("q") || "",
      traceId: searchParams.get("trace") || "",
      spanId: searchParams.get("span") || "",
      attributes: [
        ...searchParams.getAll("sa").map((text) => attributeFromText(text, false)),
        ...searchParams.getAll("ra").map((text) => attributeFromText(text, true)),
      ].filter(Boolean),
    },
    chart: readChartQuery(searchParams, LOG_MEASURES),
  };
}

export function writeLogQuery({ sourceId, range = {}, filters = {}, chart }) {
  const params = new URLSearchParams();
  if (sourceId) params.set("source", String(sourceId));
  if (range.from && range.to) {
    params.set("from", range.from);
    params.set("to", range.to);
  } else if (range.preset) {
    params.set("range", range.preset);
  }
  if (filters.service) params.set("service", filters.service);
  if (filters.severities?.length) params.set("severity", filters.severities.join(","));
  if (filters.text) params.set("q", filters.text);
  if (filters.traceId) params.set("trace", filters.traceId);
  if (filters.spanId) params.set("span", filters.spanId);
  for (const attribute of filters.attributes || []) {
    if (attribute.key) params.append(attribute.resource ? "ra" : "sa", `${attribute.key}=${attribute.value ?? ""}`);
  }
  return writeChartQuery(params, chart);
}

// --- Lines ------------------------------------------------------------------------

// "key" is a hash of the text, so two services can log the same text at the
// same time. The service is part of the id for that reason.
export function lineId(line) {
  return `${line.timeNs}:${line.service ?? ""}:${line.key}`;
}

// A React key for each line of the list. A table can hold the same line more
// than once, so a repeated id gets a number: "id", "id#2", "id#3".
export function rowKeys(lines) {
  const timesSeen = new Map();
  return lines.map((line) => {
    const id = lineId(line);
    const count = (timesSeen.get(id) || 0) + 1;
    timesSeen.set(id, count);
    return count === 1 ? id : `${id}#${count}`;
  });
}

// Puts the new lines of a live tail on top of the list, newest first. A line
// that the list has already is not added again. Keeps at most "max" lines.
export function mergeTailLines(lines, newLines, max = MAX_KEPT_LINES) {
  const known = new Set(lines.map(lineId));
  const added = newLines.filter((line) => !known.has(lineId(line)));
  return [...added, ...lines].slice(0, max);
}

// Where the next live tail refresh starts: the time of the newest line, and
// the keys of the lines at that time, which the browser has already.
export function tailCursor(lines) {
  if (!lines.length) return { afterNs: null, afterKeys: [] };
  const afterNs = lines[0].timeNs;
  return { afterNs, afterKeys: lines.filter((line) => line.timeNs === afterNs).map((line) => line.key) };
}

// The source to open a trace in: this source when it has traces, else the
// first source of the cluster that has traces.
export function traceSourceFor(source, sources) {
  const hasTraces = (item) => item?.mappings.some((mapping) => mapping.part === "traces");
  if (hasTraces(source)) return source;
  return sources.find(hasTraces) || null;
}

export function logTimeText(timeNs) {
  return formatSpanTime(timeNs);
}

// --- Histogram ----------------------------------------------------------------------

export function histogramOption(bars, stepSeconds, colors) {
  const present = SEVERITIES.filter((severity) => bars.some((bar) => bar.counts[severity]));
  const stepMs = stepSeconds * 1000;
  return {
    animation: false,
    grid: { left: 8, right: 16, top: 28, bottom: 8, containLabel: true },
    legend: { top: 0, right: 0, itemWidth: 10, itemHeight: 8, textStyle: { fontSize: 11 } },
    tooltip: { trigger: "axis", confine: true, axisPointer: { type: "shadow" } },
    // A drag on the chart selects a time range (see LogHistogram.jsx).
    brush: { xAxisIndex: 0, brushType: "lineX", brushMode: "single", throttleType: "debounce", throttleDelay: 100, transformable: false },
    toolbox: { show: false },
    xAxis: { type: "time", min: bars[0]?.time, max: bars.length ? bars.at(-1).time + stepMs : undefined, axisLabel: { hideOverlap: true, formatter: TIME_AXIS_LABELS } },
    yAxis: { type: "value", minInterval: 1, splitLine: { lineStyle: { opacity: 0.35 } } },
    series: present.map((severity) => ({
      name: severity,
      type: "bar",
      stack: "lines",
      barMaxWidth: 14,
      barCategoryGap: "10%",
      itemStyle: { color: colors[severity] },
      // The middle of the bucket, so a bar sits over its own time.
      data: bars.map((bar) => [bar.time + stepMs / 2, bar.counts[severity] || 0]),
    })),
  };
}
