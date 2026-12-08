// SPDX-License-Identifier: Apache-2.0
// signalCharts.js - charts of spans and log lines over time, with the filters
// of the Traces and Logs pages and an optional group by.
//
// The answer has the same shape as a metric chart (metrics.js), so the page
// uses the same chart code, "Open in SQL editor" and "Add to dashboard".

import { attributeValue, text } from "./filterParts.js";
import { quoteIdentifier } from "./expressions.js";
import { LimitError, timeRangeParams } from "./limits.js";
import { runOtelQuery } from "./clickhouse.js";
import { partContext } from "./sourceContext.js";
import { inlineParams } from "./sqlText.js";
import { chartLines, dashboardSql, metricStepSeconds } from "./metrics.js";
import { spanFilters } from "./traces.js";
import { logFilters, severityExpression } from "./logs.js";

// Spans and lines of many groups make a noisy chart, so it shows the 20
// groups with the most rows.
const MAX_LINES = 20;
// A dashboard chart shows every time label, so it gets fewer points.
const MAX_DASHBOARD_POINTS = 30;

// What a chart of spans can show. The duration is in nanoseconds in the
// tables, and in milliseconds on the chart.
export const SPAN_MEASURES = {
  count: { label: "Spans in each step", unit: "{span}", sql: () => "count()" },
  rate: { label: "Spans per second", unit: "{span}", sql: (_, step) => `count() / ${step}` },
  error_rate: { label: "Error rate", unit: "%", sql: (status) => `countIf(${status} = 'error') * 100 / count()` },
  avg: { label: "Average duration", unit: "ms", sql: (_, __, duration) => `avg(${duration}) / 1e6` },
  p50: { label: "p50 duration", unit: "ms", sql: (_, __, duration) => `quantile(0.5)(${duration}) / 1e6` },
  p90: { label: "p90 duration", unit: "ms", sql: (_, __, duration) => `quantile(0.9)(${duration}) / 1e6` },
  p95: { label: "p95 duration", unit: "ms", sql: (_, __, duration) => `quantile(0.95)(${duration}) / 1e6` },
  p99: { label: "p99 duration", unit: "ms", sql: (_, __, duration) => `quantile(0.99)(${duration}) / 1e6` },
};

export const LOG_MEASURES = {
  count: { label: "Lines in each step", unit: "{line}", sql: () => "count()" },
  rate: { label: "Lines per second", unit: "{line}", sql: (step) => `count() / ${step}` },
};

// The keys to group by. "attribute" and "resource" also need a key name.
export const SPAN_GROUPS = ["service", "name", "status", "kind", "attribute", "resource"];
export const LOG_GROUPS = ["service", "severity", "attribute", "resource"];

function checkGroup(groupBy, allowed) {
  if (!groupBy || !groupBy.scope) return null;
  if (!allowed.includes(groupBy.scope)) throw new LimitError(`Group by one of ${allowed.join(", ")}.`);
  const key = groupBy.scope === "attribute" || groupBy.scope === "resource" ? text(groupBy.key, "group key") : "";
  if ((groupBy.scope === "attribute" || groupBy.scope === "resource") && !key) throw new LimitError("Choose the attribute to group by.");
  return { scope: groupBy.scope, key };
}

// The SQL of the group value. Gives { sql, params }.
function groupSql(context, group, extra = {}) {
  if (!group) return { sql: "''", params: {} };
  if (group.scope === "attribute" || group.scope === "resource") {
    const field = group.scope === "resource" ? "resource" : "attributes";
    if (!context.has(field)) throw new LimitError(`This source has no ${group.scope} attributes.`);
    return attributeValue(context, field, group.key, "c_group_key");
  }
  const sql = extra[group.scope] ?? (context.has(group.scope) ? `toString(${context.expr(group.scope)})` : null);
  if (!sql) throw new LimitError(`This source has no ${group.scope}.`);
  return { sql, params: {} };
}

// One row for each time step and group. With a group by, only the MAX_LINES
// + 1 groups with the most rows stay. The group filter is outside the
// subqueries, so ClickHouse allows it on Distributed tables too.
function chartSql({ context, timeExpression, where, group, value, step }) {
  const bucket = `toUnixTimestamp(toStartOfInterval(${timeExpression}, INTERVAL ${step} SECOND))`;
  const inner = `SELECT ${bucket} AS c_time, ${group.sql} AS c_group, ${value} AS c_value, count() AS c_rows
  FROM ${context.from}
  WHERE ${where}
  GROUP BY c_time, c_group`;
  const groupFilter = group.sql === "''"
    ? ""
    : `\nWHERE c_group IN (SELECT c_group FROM (SELECT ${group.sql} AS c_group, count() AS c_rows FROM ${context.from} WHERE ${where} GROUP BY c_group ORDER BY c_rows DESC, c_group LIMIT ${MAX_LINES + 1}))`;
  return `SELECT c_time AS ${quoteIdentifier("m.time")}, c_group AS ${quoteIdentifier("m.g0")}, '' AS ${quoteIdentifier("m.g1")},
  c_value AS ${quoteIdentifier("m.value")}, 0 AS ${quoteIdentifier("m.above")}
FROM (
  ${inner}
)${groupFilter}
ORDER BY ${quoteIdentifier("m.time")}`;
}

function rangeMs(params) {
  const toMs = (value) => Date.parse(`${value.slice(0, 23).replace(" ", "T")}Z`);
  return { fromMs: toMs(params.otel_from), toMs: toMs(params.otel_to) };
}

function average(values) {
  const numbers = values.filter((value) => value !== null);
  return numbers.length ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : null;
}

async function runChart({ source, timeParams, build, name, type, measure, measureInfo, group }) {
  const { fromMs, toMs } = rangeMs(timeParams);
  const step = metricStepSeconds(fromMs, toMs);
  const dashboardStep = metricStepSeconds(fromMs, toMs, MAX_DASHBOARD_POINTS);
  const page = build(step);
  const dashboard = build(dashboardStep);
  const params = { ...timeParams, ...page.params };
  const rows = await runOtelQuery(source.clusterId, page.sql, params);
  let lines = chartLines(rows, fromMs, toMs, step);
  const moreLines = lines.length > MAX_LINES;
  lines = lines
    .map((line) => ({ ...line, mean: average(line.points.map((point) => point[1])) }))
    .sort((a, b) => (b.mean ?? -Infinity) - (a.mean ?? -Infinity))
    .slice(0, MAX_LINES);
  return {
    metric: { name, type, unit: measureInfo.unit, label: measureInfo.label },
    aggregation: measure,
    stepSeconds: step,
    groupBy: group ? [group] : [],
    lines,
    moreLines,
    maxLines: MAX_LINES,
    range: { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() },
    sql: inlineParams(page.sql, params),
    dashboardSql: dashboardSql(dashboard.sql, { ...timeParams, ...dashboard.params }, dashboardStep),
    dashboardStepSeconds: dashboardStep,
  };
}

export async function readSpanChart(source, { range, filters, measure = "count", groupBy } = {}, now = new Date()) {
  const measureInfo = SPAN_MEASURES[measure];
  if (!measureInfo) throw new LimitError(`The measure must be one of ${Object.keys(SPAN_MEASURES).join(", ")}.`);
  const context = await partContext(source, "traces");
  const timeParams = timeRangeParams(range, now);
  const group = checkGroup(groupBy, SPAN_GROUPS);
  const status = context.has("statusCode") ? context.expr("statusCode") : "'unset'";
  const groupPart = groupSql(context, group, { status });
  const filter = spanFilters(context, filters);
  const build = (step) => ({
    sql: chartSql({
      context,
      timeExpression: context.expr("startTime"),
      where: filter.where,
      group: groupPart,
      value: measureInfo.sql(status, step, context.expr("duration")),
      step,
    }),
    params: { ...filter.params, ...groupPart.params },
  });
  return runChart({ source, timeParams, build, name: "spans", type: "span", measure, measureInfo, group });
}

export async function readLogChart(source, { range, filters, measure = "count", groupBy } = {}, now = new Date()) {
  const measureInfo = LOG_MEASURES[measure];
  if (!measureInfo) throw new LimitError(`The measure must be one of ${Object.keys(LOG_MEASURES).join(", ")}.`);
  const context = await partContext(source, "logs");
  const timeParams = timeRangeParams(range, now);
  const group = checkGroup(groupBy, LOG_GROUPS);
  const groupPart = groupSql(context, group, { severity: severityExpression(context) });
  const filter = await logFilters(context, filters);
  const build = (step) => ({
    sql: chartSql({ context, timeExpression: context.expr("time"), where: filter.where, group: groupPart, value: measureInfo.sql(step), step }),
    params: { ...filter.params, ...groupPart.params },
  });
  return runChart({ source, timeParams, build, name: "log lines", type: "log", measure, measureInfo, group });
}

// --- One number for an alert rule (alertSql.js) ----------------------------------------

// The value of the measure over the whole time range: with a group by, the
// highest value of the groups. "seconds" (the length of the range) is for a
// rate.
function singleValueSql({ context, where, group, value }) {
  return `SELECT ifNotFinite(max(c_value), 0) AS value
FROM (
  SELECT ${group.sql} AS c_group, ${value} AS c_value
  FROM ${context.from}
  WHERE ${where}
  GROUP BY c_group
)`;
}

export async function spanAlertQuery(source, { filters, measure = "count", groupBy } = {}, seconds) {
  const measureInfo = SPAN_MEASURES[measure];
  if (!measureInfo) throw new LimitError(`The measure must be one of ${Object.keys(SPAN_MEASURES).join(", ")}.`);
  const context = await partContext(source, "traces");
  const group = checkGroup(groupBy, SPAN_GROUPS);
  const status = context.has("statusCode") ? context.expr("statusCode") : "'unset'";
  const groupPart = groupSql(context, group, { status });
  const filter = spanFilters(context, filters);
  return {
    sql: singleValueSql({ context, where: filter.where, group: groupPart, value: measureInfo.sql(status, seconds, context.expr("duration")) }),
    params: { ...filter.params, ...groupPart.params },
    label: measureInfo.label,
    unit: measureInfo.unit,
    group,
  };
}

export async function logAlertQuery(source, { filters, measure = "count", groupBy } = {}, seconds) {
  const measureInfo = LOG_MEASURES[measure];
  if (!measureInfo) throw new LimitError(`The measure must be one of ${Object.keys(LOG_MEASURES).join(", ")}.`);
  const context = await partContext(source, "logs");
  const group = checkGroup(groupBy, LOG_GROUPS);
  const groupPart = groupSql(context, group, { severity: severityExpression(context) });
  const filter = await logFilters(context, filters);
  return {
    sql: singleValueSql({ context, where: filter.where, group: groupPart, value: measureInfo.sql(seconds) }),
    params: { ...filter.params, ...groupPart.params },
    label: measureInfo.label,
    unit: measureInfo.unit,
    group,
  };
}
