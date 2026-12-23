// SPDX-License-Identifier: Apache-2.0
// signalChartHelpers.js - the chart of spans or log lines on the Traces and
// Logs pages: its choices, and how they are kept in the URL.

export const SPAN_MEASURES = [
  ["count", "Spans in each step"],
  ["rate", "Spans per second"],
  ["error_rate", "Error rate"],
  ["avg", "Average duration"],
  ["p50", "p50 duration"],
  ["p90", "p90 duration"],
  ["p95", "p95 duration"],
  ["p99", "p99 duration"],
];

export const LOG_MEASURES = [
  ["count", "Lines in each step"],
  ["rate", "Lines per second"],
];

export const SPAN_GROUPS = [
  ["service", "Service"],
  ["name", "Span name"],
  ["status", "Status"],
  ["kind", "Kind"],
];

export const LOG_GROUPS = [
  ["service", "Service"],
  ["severity", "Severity"],
];

const KEYED_SCOPES = ["attribute", "resource"];

// URL: "chart=1" when the chart is open, "cm" the measure, "cg" the group:
// "service", or "attribute:http.route" for an attribute.
export function readChartQuery(searchParams, measures) {
  const measure = searchParams.get("cm");
  const groupText = searchParams.get("cg") || "";
  const index = groupText.indexOf(":");
  const scope = index > 0 ? groupText.slice(0, index) : groupText;
  const key = index > 0 ? groupText.slice(index + 1) : "";
  const groupBy = !scope ? null : KEYED_SCOPES.includes(scope) ? (key ? { scope, key } : null) : { scope, key: "" };
  return {
    open: searchParams.get("chart") === "1",
    measure: measures.some(([id]) => id === measure) ? measure : measures[0][0],
    groupBy,
  };
}

export function writeChartQuery(params, chart) {
  if (!chart?.open) return params;
  params.set("chart", "1");
  if (chart.measure) params.set("cm", chart.measure);
  if (chart.groupBy?.scope) params.set("cg", KEYED_SCOPES.includes(chart.groupBy.scope) ? `${chart.groupBy.scope}:${chart.groupBy.key}` : chart.groupBy.scope);
  return params;
}

// The value of the group select: "service" or "attribute:http.route".
export function groupChoice(groupBy) {
  if (!groupBy) return "";
  return KEYED_SCOPES.includes(groupBy.scope) ? `${groupBy.scope}:${groupBy.key}` : groupBy.scope;
}

export function groupFromChoice(value) {
  if (!value) return null;
  const index = value.indexOf(":");
  if (index > 0) return { scope: value.slice(0, index), key: value.slice(index + 1) };
  return { scope: value, key: "" };
}
