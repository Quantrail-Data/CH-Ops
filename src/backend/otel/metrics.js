// SPDX-License-Identifier: Apache-2.0
// metrics.js - the queries of the Metrics page: the metric list, the keys to
// filter and group by, and the chart of one metric.
//
// Two storage designs are supported:
//
// - The OpenTelemetry Collector exporter has one table for each metric type
//   (gauge, sum, histogram). A row is one point of one series. A histogram row
//   has all its buckets in two arrays.
// - SigNoz has one table of samples and one table of series. The series table
//   has the name, the type and the labels (JSON text) of each series. They are
//   joined by a fingerprint. A histogram is three metrics: "<name>_bucket"
//   (one series for each bound, in the "le" label), "<name>_count" and
//   "<name>_sum".
//
// Each query is one SQL statement. It works in steps:
//   1. raw rows: the time bucket, the group values and the series of each point,
//   2. one row for each series and time bucket,
//   3. for counters: the increase from the bucket before (a window function),
//   4. one row for each time bucket and group: the value of the chart.
// So "Open in SQL editor" and "Add to dashboard" give the same numbers as the page.

import { attributeValue, text } from "./filterParts.js";
import { quoteIdentifier, quoteString, timeFilter } from "./expressions.js";
import { LimitError, timeRangeParams, toClickHouseTime } from "./limits.js";
import { runOtelQuery, tableReference } from "./clickhouse.js";
import { OtelRequestError, cachedColumns, partContext } from "./sourceContext.js";
import { PERCENTILES, percentileSql } from "./histogram.js";
import { inlineParams } from "./sqlText.js";

export const METRIC_TYPES = ["gauge", "sum", "histogram", "exponential_histogram", "summary"];
const EXPORTER_PARTS = {
  gauge: "metrics.gauge",
  sum: "metrics.sum",
  histogram: "metrics.histogram",
  exponential_histogram: "metrics.exponential_histogram",
  summary: "metrics.summary",
};

// The aggregations of each kind of metric. A sum that is not monotonic (for
// example the number of open connections) is shown like a gauge.
export const AGGREGATIONS = {
  gauge: ["avg", "min", "max", "sum", "last"],
  counter: ["rate", "increase"],
  histogram: ["p50", "p90", "p95", "p99", "avg", "rate"],
  exp_histogram: ["p50", "p90", "p95", "p99", "avg", "rate"],
  // The quantiles of a summary are made by the application. CHOps shows the
  // average of the quantile of the series.
  summary: ["p50", "p90", "p95", "p99", "avg", "rate"],
};

const MAX_POINTS = 500;
// A dashboard chart shows every time label, so it gets fewer points.
const MAX_DASHBOARD_POINTS = 30;
const STEPS_SECONDS = [10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];
const MAX_LINES = 50;
const MAX_FILTERS = 5;
const MAX_GROUP_KEYS = 2;
const METRIC_LIST_LIMIT = 5000;
const KEY_SAMPLE_ROWS = 2000;
const KEY_LIMIT = 300;
// Labels of SigNoz that are not attributes of the data.
const HIDDEN_LABEL = /^__|^le$|^quantile$/;
const SIGNOZ_HISTOGRAM_PART = /^(.+?)[._](bucket|count|sum|min|max)$/;
const SIGNOZ_SUMMARY_PART = /^(.+?)[._]quantile$/;
// The key of the bucket for zero and the negative values of an exponential
// histogram. It is below every real bucket key.
const ZERO_BUCKET_KEY = -2147483648;

// --- Time steps -------------------------------------------------------------------

// The time between two points of the chart: the smallest step that gives at
// most "maxPoints" points. 10 s for 15 minutes, 30 minutes for 7 days.
export function metricStepSeconds(fromMs, toMs, maxPoints = MAX_POINTS) {
  const seconds = (toMs - fromMs) / 1000 / maxPoints;
  return STEPS_SECONDS.find((step) => step >= seconds) ?? STEPS_SECONDS.at(-1);
}

function rangeMs(params) {
  const toMs = (value) => Date.parse(`${value.slice(0, 23).replace(" ", "T")}Z`);
  return { fromMs: toMs(params.otel_from), toMs: toMs(params.otel_to) };
}

// --- Temporality ---------------------------------------------------------------------

// The exporter writes 1 for delta and 2 for cumulative. SigNoz writes the words.
export function isDeltaTemporality(value) {
  return ["1", "delta", "aggregation_temporality_delta"].includes(String(value ?? "").toLowerCase());
}

// The kind of chart for a metric: "gauge", "counter", "histogram",
// "exp_histogram" or "summary".
export function chartKind(metric) {
  if (metric.type === "histogram") return "histogram";
  if (metric.type === "exponential_histogram") return "exp_histogram";
  if (metric.type === "summary") return "summary";
  if (metric.type === "sum" && metric.monotonic !== false) return "counter";
  return "gauge";
}

// --- Sources ---------------------------------------------------------------------------

function metricParts(source) {
  const parts = new Set(source.mappings.map((mapping) => mapping.part));
  if (parts.has("metrics.samples")) return { signoz: true };
  const exporter = METRIC_TYPES.filter((type) => parts.has(EXPORTER_PARTS[type]));
  if (!exporter.length) throw new OtelRequestError(`The source "${source.name}" has no metrics tables.`);
  return { signoz: false, types: exporter };
}

// The SigNoz series table is in the database of the samples table:
// distributed_samples_v4 goes with distributed_time_series_v4.
export function seriesTableName(samplesTable, builtInSeriesTable) {
  if (/samples_v4$/.test(samplesTable)) return samplesTable.replace(/samples_v4$/, "time_series_v4");
  return String(builtInSeriesTable || "distributed_time_series_v4").split(".").pop();
}

async function signozContext(source) {
  const context = withTimeFilter(await partContext(source, "metrics.samples"));
  const table = seriesTableName(context.mapping.table, context.builtIn?.seriesTable);
  const columns = await cachedColumns(source.clusterId, context.mapping.database, table);
  for (const column of ["metric_name", "fingerprint", "unix_milli", "labels"]) {
    if (!columns.has(column)) {
      throw new OtelRequestError(`CHOps cannot read the SigNoz series table ${context.mapping.database}.${table}: it has no column ${column}.`, 404);
    }
  }
  return {
    ...context,
    series: {
      from: tableReference(source, { database: context.mapping.database, table }),
      columns,
      optional: (column, fallback = "''") => (columns.has(column) ? quoteIdentifier(column) : fallback),
    },
  };
}

// The series of SigNoz are written once for each hour, at the start of the hour.
const SIGNOZ_SERIES_TIME =
  "unix_milli >= toInt64(toUnixTimestamp(toStartOfHour({otel_from:DateTime64(9, 'UTC')}))) * 1000 AND unix_milli < toUnixTimestamp64Milli({otel_to:DateTime64(9, 'UTC')})";

// --- Metric list -------------------------------------------------------------------------

function exporterListSql(context, type) {
  const optional = (field, fallback = "''") => (context.has(field) ? context.expr(field) : fallback);
  const extra = type === "sum" ? `,\n  any(${optional("temporality")}) AS temporality,\n  any(${optional("isMonotonic", "1")}) AS monotonic` : "";
  return `SELECT ${context.expr("metricName")} AS ${quoteIdentifier("m.name")},
  any(${optional("unit")}) AS unit,
  any(${optional("description")}) AS description${extra}
FROM ${context.from}
WHERE ${context.timeFilterSql}
GROUP BY ${quoteIdentifier("m.name")}
ORDER BY ${quoteIdentifier("m.name")}
LIMIT ${METRIC_LIST_LIMIT}`;
}

// Puts the SigNoz series rows together into metrics. A histogram is one
// metric with the name before "_bucket".
export function signozMetricList(rows) {
  const metrics = new Map();
  let unsupported = 0;
  for (const row of rows) {
    const type = String(row.type || "").toLowerCase();
    const name = row.name;
    if (type === "histogram") {
      const match = name.match(SIGNOZ_HISTOGRAM_PART);
      if (!match || match[2] !== "bucket") continue;
      metrics.set(match[1], { name: match[1], type: "histogram", unit: row.unit || "", description: row.description || "", temporality: row.temporality || "" });
    } else if (type === "summary") {
      const match = name.match(SIGNOZ_SUMMARY_PART);
      const base = match ? match[1] : name;
      metrics.set(`summary:${base}`, { name: base, type: "summary", unit: row.unit || "", description: row.description || "", temporality: "" });
    } else if (type === "gauge" || type === "sum") {
      metrics.set(name, { name, type, unit: row.unit || "", description: row.description || "", temporality: row.temporality || "", monotonic: type === "sum" ? Boolean(Number(row.monotonic)) : undefined });
    } else {
      unsupported++;
    }
  }
  return { metrics: [...metrics.values()].sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type)), unsupported };
}

function signozListSql(context) {
  const { optional } = context.series;
  return `SELECT metric_name AS ${quoteIdentifier("m.name")},
  any(${optional("type")}) AS type,
  any(${optional("unit")}) AS unit,
  any(${optional("description")}) AS description,
  any(${optional("temporality")}) AS temporality,
  any(${optional("is_monotonic", "1")}) AS monotonic
FROM ${context.series.from}
WHERE ${SIGNOZ_SERIES_TIME}
GROUP BY ${quoteIdentifier("m.name")}
ORDER BY ${quoteIdentifier("m.name")}
LIMIT ${METRIC_LIST_LIMIT}`;
}

// The time filter on the time column as it is stored, so ClickHouse can use
// the partitions and the sort key of the table.
function withTimeFilter(context) {
  return { ...context, timeFilterSql: timeFilter(context.fields.time, context.columns, context.timeBucket) };
}

async function exporterContext(source, type) {
  return withTimeFilter(await partContext(source, EXPORTER_PARTS[type]));
}

export async function listMetrics(source, { range } = {}, now = new Date()) {
  const timeParams = timeRangeParams(range, now);
  const parts = metricParts(source);
  if (parts.signoz) {
    const context = await signozContext(source);
    const rows = await runOtelQuery(source.clusterId, signozListSql(context), timeParams);
    const list = signozMetricList(rows.map((row) => ({ ...row, name: row["m.name"] })));
    return { ...list, truncated: rows.length >= METRIC_LIST_LIMIT };
  }
  const metrics = [];
  let truncated = false;
  for (const type of parts.types) {
    const context = await exporterContext(source, type);
    const rows = await runOtelQuery(source.clusterId, exporterListSql(context, type), timeParams);
    truncated ||= rows.length >= METRIC_LIST_LIMIT;
    for (const row of rows) {
      metrics.push({
        name: row["m.name"],
        type,
        unit: row.unit || "",
        description: row.description || "",
        temporality: row.temporality ?? "",
        monotonic: type === "sum" ? Boolean(Number(row.monotonic)) : undefined,
      });
    }
  }
  metrics.sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type));
  return { metrics, unsupported: 0, truncated };
}

// --- Keys to filter and group by -----------------------------------------------------------

// A key is { key, scope }. The exporter has three scopes: "service" (the
// service name column), "attribute" and "resource". SigNoz has one: "label".
function checkMetric(metric) {
  const name = text(metric?.name, "metric name");
  if (!name) throw new LimitError("Choose a metric.");
  if (!METRIC_TYPES.includes(metric.type)) throw new LimitError(`The metric type must be one of ${METRIC_TYPES.join(", ")}.`);
  return { name, type: metric.type };
}

export async function readMetricKeys(source, { range, metric } = {}, now = new Date()) {
  const timeParams = timeRangeParams(range, now);
  const chosen = checkMetric(metric);
  const parts = metricParts(source);
  if (parts.signoz) {
    const context = await signozContext(source);
    const names = signozNames(chosen);
    const sql = `SELECT arrayJoin(JSONExtractKeys(labels)) AS ${quoteIdentifier("m.key")}, count() AS uses
FROM (SELECT labels FROM ${context.series.from} WHERE metric_name IN {m_names:Array(String)} AND ${SIGNOZ_SERIES_TIME} LIMIT ${KEY_SAMPLE_ROWS})
GROUP BY ${quoteIdentifier("m.key")}
ORDER BY uses DESC
LIMIT ${KEY_LIMIT}`;
    const rows = await runOtelQuery(source.clusterId, sql, { ...timeParams, m_names: arrayParam(names) });
    return { keys: rows.map((row) => row["m.key"]).filter((key) => !HIDDEN_LABEL.test(key)).map((key) => ({ key, scope: "label" })) };
  }
  if (!parts.types.includes(chosen.type)) throw new OtelRequestError(`This source has no ${chosen.type} metrics table.`);
  const context = await exporterContext(source, chosen.type);
  const keys = [];
  if (context.has("service")) keys.push({ key: "service.name", scope: "service" });
  for (const [field, scope] of [["attributes", "attribute"], ["resource", "resource"]]) {
    if (!context.has(field)) continue;
    const sql = `SELECT arrayJoin(mapKeys(sample_value)) AS ${quoteIdentifier("m.key")}, count() AS uses
FROM (SELECT ${context.expr(field)} AS sample_value FROM ${context.from}
  WHERE ${context.timeFilterSql} AND ${context.expr("metricName")} = {m_name:String} LIMIT ${KEY_SAMPLE_ROWS})
GROUP BY ${quoteIdentifier("m.key")}
ORDER BY uses DESC
LIMIT ${KEY_LIMIT}`;
    const rows = await runOtelQuery(source.clusterId, sql, { ...timeParams, m_name: chosen.name });
    for (const row of rows) {
      // The service name is also a resource attribute. The service column is enough.
      if (scope === "resource" && row["m.key"] === "service.name" && context.has("service")) continue;
      keys.push({ key: row["m.key"], scope });
    }
  }
  return { keys };
}

// --- The chart -------------------------------------------------------------------------------

function arrayParam(values) {
  return `[${values.map(quoteString).join(",")}]`;
}

// The SigNoz metric names that a chart reads.
function signozNames(metric) {
  if (metric.type === "histogram") return ["_bucket", "_count", "_sum", ".bucket", ".count", ".sum"].map((suffix) => `${metric.name}${suffix}`);
  if (metric.type === "summary") return ["", "_quantile", "_count", "_sum", ".quantile", ".count", ".sum"].map((suffix) => `${metric.name}${suffix}`);
  return [metric.name];
}

function checkFilters(filters, scopes) {
  const list = Array.isArray(filters) ? filters : [];
  if (list.length > MAX_FILTERS) throw new LimitError(`Use at most ${MAX_FILTERS} filters.`);
  return list.map((filter) => {
    const key = text(filter?.key, "filter key");
    if (!key) throw new LimitError("A filter needs a key.");
    if (!scopes.includes(filter.scope)) throw new LimitError(`The scope of a filter must be one of ${scopes.join(", ")}.`);
    return { key, scope: filter.scope, value: text(filter.value, "filter value") };
  });
}

function checkGroupBy(groupBy, scopes) {
  const list = Array.isArray(groupBy) ? groupBy : [];
  if (list.length > MAX_GROUP_KEYS) throw new LimitError(`Group by at most ${MAX_GROUP_KEYS} keys.`);
  return list.map((item) => {
    const key = text(item?.key, "group key");
    if (!key || !scopes.includes(item.scope)) throw new LimitError("A group key needs a key and a scope.");
    return { key, scope: item.scope };
  });
}

function checkAggregation(kind, aggregation) {
  const choices = AGGREGATIONS[kind];
  const chosen = aggregation || choices[0];
  if (!choices.includes(chosen)) throw new LimitError(`For this metric, the aggregation must be one of ${choices.join(", ")}.`);
  return chosen;
}

// The value of a key in the exporter tables, as SQL.
function exporterKeySql(context, { key, scope }, paramName, params) {
  if (scope === "service") {
    if (!context.has("service")) throw new LimitError("This source has no service.");
    return context.expr("service");
  }
  const field = scope === "resource" ? "resource" : "attributes";
  if (!context.has(field)) throw new LimitError(`This source has no ${scope} attributes.`);
  const value = attributeValue(context, field, key, paramName);
  Object.assign(params, value.params);
  return value.sql;
}

// Step 1 for the exporter: one row for each point.
function exporterRawSql(context, { metric, aggregation, filters, groupBy, step, params }) {
  params.m_name = metric.name;
  const conditions = [context.timeFilterSql, `${context.expr("metricName")} = {m_name:String}`];
  filters.forEach((filter, index) => {
    const value = exporterKeySql(context, filter, `m_filter_key_${index}`, params);
    params[`m_filter_value_${index}`] = filter.value;
    conditions.push(`${value} = {m_filter_value_${index}:String}`);
  });
  const groups = [0, 1].map((index) => (groupBy[index] ? exporterKeySql(context, groupBy[index], `m_group_key_${index}`, params) : "''"));
  const seriesParts = ["service", "attributes", "resource"].filter((field) => context.has(field)).map((field) => `toString(${context.expr(field)})`);
  const columns = [
    `toStartOfInterval(${context.expr("time")}, INTERVAL ${step} SECOND) AS m_bucket`,
    `${groups[0]} AS m_g0`,
    `${groups[1]} AS m_g1`,
    `${seriesParts.length ? `cityHash64(${seriesParts.join(", ")})` : "0"} AS m_series`,
    "'' AS m_name",
    "'' AS m_le",
    `toUnixTimestamp64Milli(${context.expr("time")}) AS m_ms`,
  ];
  const from = `\n  FROM ${context.from}\n  WHERE ${conditions.join("\n    AND ")}`;
  if (metric.type === "histogram") {
    columns.push(
      `arrayMap(count -> toFloat64(count), ${context.expr("bucketCounts")}) AS m_counts`,
      `arrayMap(bound -> toFloat64(bound), ${context.expr("bounds")}) AS m_bounds`,
      `toFloat64(${context.expr("count")}) AS m_count`,
      `toFloat64(${context.expr("sum")}) AS m_sum`,
    );
  } else if (metric.type === "exponential_histogram") {
    return expHistogramRawSql(context, columns, from);
  } else if (metric.type === "summary") {
    return summaryRawSql(context, columns, from, aggregation, params);
  } else {
    columns.push(`toFloat64(${context.expr("value")}) AS m_value`);
  }
  return `SELECT ${columns.join(",\n    ")}${from}`;
}

// The raw rows of an exponential histogram. To add up series with different
// scales, every bucket goes to the smallest scale of the rows (m_scale): there
// a bucket key is floor(key / 2^(scale - m_scale)). Each row gives its bucket
// keys and counts in two arrays. Zero and the negative values go to one bucket
// with the key ZERO_BUCKET_KEY.
function expHistogramRawSql(context, columns, from) {
  const scale = context.expr("scale");
  const offset = context.expr("positiveOffset");
  const counts = context.expr("positiveBucketCounts");
  const negative = context.has("negativeBucketCounts") ? `arraySum(${context.expr("negativeBucketCounts")})` : "0";
  return `WITH (SELECT min(${scale})${from}) AS m_scale
  SELECT ${columns.join(",\n    ")},
    m_scale,
    arrayConcat([toInt64(${ZERO_BUCKET_KEY})], arrayMap(position -> toInt64(floor((${offset} + position) / exp2(${scale} - m_scale))), range(length(${counts})))) AS m_keys,
    arrayConcat([toFloat64(${context.expr("zeroCount")} + ${negative})], arrayMap(count -> toFloat64(count), ${counts})) AS m_values,
    toFloat64(${context.expr("count")}) AS m_count,
    toFloat64(${context.expr("sum")}) AS m_sum${from}`;
}

// The raw rows of a summary. For a percentile: the value of that quantile.
// For the average and the rate: two rows for each point, "count" and "sum",
// as two series.
function summaryRawSql(context, columns, from, aggregation, params) {
  const quantile = PERCENTILES[aggregation];
  if (quantile !== undefined) {
    params.m_quantile = quantile;
    const quantiles = context.expr("quantiles");
    return `SELECT ${columns.join(",\n    ")},
    toFloat64(${context.expr("quantileValues")}[indexOf(${quantiles}, {m_quantile:Float64})]) AS m_value${from}
    AND has(${quantiles}, {m_quantile:Float64})`;
  }
  // The same columns, with the name in m_name and in the series.
  const part = (name, field) => {
    const named = columns.map((column) => {
      if (column.endsWith(" AS m_series")) return `cityHash64(${column.slice(0, -" AS m_series".length)}, '${name}') AS m_series`;
      if (column.endsWith(" AS m_name")) return `'${name}' AS m_name`;
      return column;
    });
    return `SELECT ${named.join(",\n    ")},\n    toFloat64(${context.expr(field)}) AS m_value${from}`;
  };
  return `${part("count", "count")}\n  UNION ALL\n  ${part("sum", "sum")}`;
}

// Step 1 for SigNoz: the samples, joined to their series for the labels.
function signozRawSql(context, { names, quantile, filters, groupBy, step, params }) {
  params.m_names = arrayParam(names);
  const label = (key, paramName) => {
    params[paramName] = key;
    return `JSONExtractString(labels, {${paramName}:String})`;
  };
  const seriesConditions = ["metric_name IN {m_names:Array(String)}", SIGNOZ_SERIES_TIME];
  // A summary has one series for each quantile, in the label "quantile".
  if (quantile !== undefined) {
    params.m_quantile = String(quantile);
    seriesConditions.push("JSONExtractString(labels, 'quantile') = {m_quantile:String}");
  }
  filters.forEach((filter, index) => {
    params[`m_filter_value_${index}`] = filter.value;
    seriesConditions.push(`${label(filter.key, `m_filter_key_${index}`)} = {m_filter_value_${index}:String}`);
  });
  const groups = [0, 1].map((index) => (groupBy[index] ? label(groupBy[index].key, `m_group_key_${index}`) : "''"));
  const seriesSql = `SELECT fingerprint AS s_fingerprint, any(metric_name) AS s_name, any(${groups[0]}) AS s_g0, any(${groups[1]}) AS s_g1, any(JSONExtractString(labels, 'le')) AS s_le
    FROM ${context.series.from}
    WHERE ${seriesConditions.join(" AND ")}
    GROUP BY fingerprint`;
  // The join is between two subqueries. A JOIN of a Distributed table with a
  // subquery on another Distributed table is refused by ClickHouse
  // (distributed_product_mode = deny), and SigNoz uses Distributed tables.
  const samplesSql = `SELECT ${quoteIdentifier(context.fields.seriesId.column)} AS r_fingerprint,
      toStartOfInterval(${context.expr("time")}, INTERVAL ${step} SECOND) AS r_bucket,
      toUnixTimestamp64Milli(${context.expr("time")}) AS r_ms,
      toFloat64(${context.expr("value")}) AS r_value
    FROM ${context.from}
    WHERE ${context.timeFilterSql}
      AND ${context.expr("metricName")} IN {m_names:Array(String)}`;
  return `SELECT r_bucket AS m_bucket,
    s_g0 AS m_g0,
    s_g1 AS m_g1,
    s_fingerprint AS m_series,
    s_name AS m_name,
    s_le AS m_le,
    r_ms AS m_ms,
    r_value AS m_value
  FROM (${samplesSql}) AS samples
  INNER JOIN (${seriesSql}) AS series ON samples.r_fingerprint = series.s_fingerprint`;
}

// Steps 2 and 3 for one number for each point (gauge, sum, SigNoz histogram
// parts). For a counter, "m_increase" is the increase since the bucket before
// and "m_rate" the increase for each second. A counter that goes down was
// reset: its new value is the increase.
function seriesSql(rawSql, { counter, delta, step }) {
  const keys = "m_bucket, m_g0, m_g1, m_series, m_name, m_le";
  const perBucket = `SELECT ${keys},
    sum(m_value) AS s_sum, count() AS s_count, min(m_value) AS s_min, max(m_value) AS s_max,
    argMax(m_value, m_ms) AS s_last, max(m_ms) AS s_ms
  FROM (\n  ${rawSql}\n  )
  GROUP BY ${keys}`;
  if (!counter) return perBucket;
  if (delta) {
    return `SELECT *, s_sum AS m_increase, s_sum / ${step} AS m_rate, 1 AS m_has_before FROM (\n  ${perBucket}\n  )`;
  }
  return `SELECT *,
    if(s_last >= p_last, s_last - p_last, s_last) AS m_increase,
    m_increase / greatest(0.001, (s_ms - p_ms) / 1000) AS m_rate,
    p_ms > 0 AS m_has_before
  FROM (
    SELECT *,
      lagInFrame(s_last) OVER before AS p_last,
      lagInFrame(s_ms) OVER before AS p_ms
    FROM (\n  ${perBucket}\n  )
    WINDOW before AS (PARTITION BY m_series ORDER BY m_bucket ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
  )`;
}

// Steps 2 and 3 for an exporter histogram row: bucket counts in arrays.
function exporterHistogramSeriesSql(rawSql, { delta, step }) {
  const keys = "m_bucket, m_g0, m_g1, m_series";
  if (delta) {
    return `SELECT ${keys}, sumForEach(m_counts) AS m_counts, any(m_bounds) AS m_bounds,
    sum(m_count) AS m_count, sum(m_sum) AS m_sum, m_count / ${step} AS m_rate, 1 AS m_has_before
  FROM (\n  ${rawSql}\n  )
  GROUP BY ${keys}`;
  }
  return `SELECT ${keys}, m_bounds,
    if(s_count >= p_count AND length(s_counts) = length(p_counts), arrayMap((now, before) -> now - before, s_counts, p_counts), s_counts) AS m_counts,
    if(s_count >= p_count, s_count - p_count, s_count) AS m_count,
    if(s_count >= p_count, s_sum - p_sum, s_sum) AS m_sum,
    m_count / greatest(0.001, (s_ms - p_ms) / 1000) AS m_rate,
    p_ms > 0 AS m_has_before
  FROM (
    SELECT *,
      lagInFrame(s_counts) OVER before AS p_counts,
      lagInFrame(s_count) OVER before AS p_count,
      lagInFrame(s_sum) OVER before AS p_sum,
      lagInFrame(s_ms) OVER before AS p_ms
    FROM (
      SELECT ${keys}, argMax(m_counts, m_ms) AS s_counts, argMax(m_bounds, m_ms) AS m_bounds,
        argMax(m_count, m_ms) AS s_count, argMax(m_sum, m_ms) AS s_sum, max(m_ms) AS s_ms
      FROM (\n  ${rawSql}\n  )
      GROUP BY ${keys}
    )
    WINDOW before AS (PARTITION BY m_series ORDER BY m_bucket ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
  )`;
}

// Steps 2 and 3 for an exponential histogram: the buckets of each series and
// time bucket in m_map, a tuple of two arrays (bucket keys, counts) that
// sumMap() adds up. For a cumulative histogram, the increase is the counts
// now minus the counts of the time bucket before.
function expHistogramSeriesSql(rawSql, { delta, step }) {
  const keys = "m_bucket, m_g0, m_g1, m_series";
  if (delta) {
    return `SELECT ${keys}, any(m_scale) AS m_scale, sumMap(m_keys, m_values) AS m_map,
    sum(m_count) AS m_count, sum(m_sum) AS m_sum, m_count / ${step} AS m_rate, 1 AS m_has_before
  FROM (\n  ${rawSql}\n  )
  GROUP BY ${keys}`;
  }
  return `SELECT ${keys}, m_scale,
    if(s_count >= p_count,
      arrayReduce('sumMap', [arrayConcat(s_map.1, p_map.1)], [arrayConcat(s_map.2, arrayMap(count -> -count, p_map.2))]),
      s_map) AS m_map,
    if(s_count >= p_count, s_count - p_count, s_count) AS m_count,
    if(s_count >= p_count, s_sum - p_sum, s_sum) AS m_sum,
    m_count / greatest(0.001, (s_ms - p_ms) / 1000) AS m_rate,
    p_ms > 0 AS m_has_before
  FROM (
    SELECT *,
      lagInFrame(s_map) OVER before AS p_map,
      lagInFrame(s_count) OVER before AS p_count,
      lagInFrame(s_sum) OVER before AS p_sum,
      lagInFrame(s_ms) OVER before AS p_ms
    FROM (
      SELECT ${keys}, any(m_scale) AS m_scale, argMax((m_keys, m_values), m_ms) AS s_map,
        argMax(m_count, m_ms) AS s_count, argMax(m_sum, m_ms) AS s_sum, max(m_ms) AS s_ms
      FROM (\n  ${rawSql}\n  )
      GROUP BY ${keys}
    )
    WINDOW before AS (PARTITION BY m_series ORDER BY m_bucket ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
  )`;
}

// The bounds and counts of an exponential histogram (h_map, h_scale), in the
// form of percentileSql(): bucket key k holds the values from base^k to
// base^(k+1). Each bucket gets a bucket with no values below it, so the gaps
// between buckets stay empty. The first bucket, up to 0, has zero and the
// negative values.
export function expHistogramBucketsSql(map, scale) {
  const isZero = `key = ${ZERO_BUCKET_KEY}`;
  const keys = `arrayFilter(key -> NOT ${isZero}, ${map}.1)`;
  const counts = `arrayMap(count -> greatest(0, count), arrayFilter((count, key) -> NOT ${isZero}, ${map}.2, ${map}.1))`;
  const zero = `greatest(0, arraySum(arrayFilter((count, key) -> ${isZero}, ${map}.2, ${map}.1)))`;
  return {
    bounds: `arrayConcat([0.], arrayFlatten(arrayMap(key -> [exp2(key * exp2(-${scale})), exp2((key + 1) * exp2(-${scale}))], ${keys})))`,
    counts: `arrayConcat([${zero}], arrayFlatten(arrayMap(count -> [0., count], ${counts})), [0.])`,
  };
}

// Step 4: the value of each time bucket and group.
function valueSql(kind, aggregation, { signoz, names }) {
  const name = (part) => quoteString(names[part]);
  if (kind === "gauge") {
    return {
      avg: "sum(s_sum) / sum(s_count)",
      min: "min(s_min)",
      max: "max(s_max)",
      // The total of the series: for example the memory of all pods.
      sum: "sum(s_sum / s_count)",
      last: "sum(s_last)",
    }[aggregation];
  }
  if (kind === "counter") return aggregation === "rate" ? "sum(m_rate)" : "sum(m_increase)";
  // The average of the quantile of the series in the group.
  if (kind === "summary" && PERCENTILES[aggregation]) return "avg(s_last)";
  // Rows with a name for each part: SigNoz histograms, and summaries.
  if (kind === "summary" || signoz) {
    if (aggregation === "avg") return `sumIf(m_increase, m_name = ${name("sum")}) / sumIf(m_increase, m_name = ${name("count")})`;
    if (aggregation === "rate") return `sumIf(m_rate, m_name = ${name("count")})`;
    return null;
  }
  // Histograms of the exporter.
  if (aggregation === "avg") return "sum(m_sum) / sum(m_count)";
  if (aggregation === "rate") return "sum(m_rate)";
  return null;
}

// The SELECT of one row for each time bucket and group.
function chartSql({ kind, shape, aggregation, signoz, names, seriesRows, from, limitGroups }) {
  const where = [`m_bucket >= ${from}`];
  if (shape !== "gauge") where.push("m_has_before");
  if (limitGroups) {
    // The groups with the highest values: the average of a gauge, the
    // increase of a counter, the count of a histogram.
    const weight = { gauge: "sum(s_sum) / sum(s_count)", buckets: "sumIf(m_count, m_has_before)", counter: "sumIf(m_increase, m_has_before)" }[shape];
    where.push(`(m_g0, m_g1) IN (SELECT m_g0, m_g1 FROM (\n  ${seriesRows}\n  ) GROUP BY m_g0, m_g1 ORDER BY ${weight} DESC, m_g0, m_g1 LIMIT ${MAX_LINES + 1})`);
  }
  const groupKeys = "m_bucket, m_g0, m_g1";
  const time = `toUnixTimestamp(m_bucket) AS ${quoteIdentifier("m.time")}`;
  const filtered = `SELECT * FROM (\n  ${seriesRows}\n  ) WHERE ${where.join("\n    AND ")}`;

  if (kind === "exp_histogram" && PERCENTILES[aggregation]) {
    const buckets = expHistogramBucketsSql("h_map", "h_scale");
    const percentile = percentileSql("h_bounds", "h_counts", PERCENTILES[aggregation]);
    return `SELECT ${time}, m_g0 AS ${quoteIdentifier("m.g0")}, m_g1 AS ${quoteIdentifier("m.g1")},
  ${percentile.value} AS ${quoteIdentifier("m.value")},
  ${percentile.above} AS ${quoteIdentifier("m.above")}
FROM (
  SELECT m_bucket, m_g0, m_g1, sumMap(m_map.1, m_map.2) AS h_map, any(m_scale) AS h_scale,
    ${buckets.bounds} AS h_bounds,
    ${buckets.counts} AS h_counts
  FROM (${filtered})
  GROUP BY ${groupKeys}
)
ORDER BY ${quoteIdentifier("m.time")}`;
  }

  if (kind === "histogram" && PERCENTILES[aggregation]) {
    const quantile = PERCENTILES[aggregation];
    if (signoz) {
      // One count for each "le" bound, from low to high, "+Inf" last.
      const percentile = percentileSql("h_bounds", "h_counts", quantile);
      return `SELECT ${time}, m_g0 AS ${quoteIdentifier("m.g0")}, m_g1 AS ${quoteIdentifier("m.g1")},
  ${percentile.value} AS ${quoteIdentifier("m.value")},
  ${percentile.above} AS ${quoteIdentifier("m.above")}
FROM (
  SELECT m_bucket, m_g0, m_g1,
    arraySort(pair -> pair.1, groupArray((h_le, h_cumulative_count))) AS h_pairs,
    arrayMap(pair -> pair.1, arrayFilter(pair -> isFinite(pair.1), h_pairs)) AS h_bounds,
    arrayMap((pair, position) -> greatest(0, pair.2 - if(position = 1, 0, h_pairs[position - 1].2)), h_pairs, arrayEnumerate(h_pairs)) AS h_counts
  FROM (
    SELECT m_bucket, m_g0, m_g1,
      if(lower(m_le) IN ('+inf', 'inf'), inf, toFloat64OrNull(m_le)) AS h_le,
      sum(m_increase) AS h_cumulative_count
    FROM (${filtered})
    WHERE m_name = ${quoteString(names.bucket)} AND h_le IS NOT NULL
    GROUP BY m_bucket, m_g0, m_g1, h_le
  )
  GROUP BY m_bucket, m_g0, m_g1
)
ORDER BY ${quoteIdentifier("m.time")}`;
    }
    const percentile = percentileSql("h_bounds", "h_counts", quantile);
    return `SELECT ${time}, m_g0 AS ${quoteIdentifier("m.g0")}, m_g1 AS ${quoteIdentifier("m.g1")},
  ${percentile.value} AS ${quoteIdentifier("m.value")},
  ${percentile.above} AS ${quoteIdentifier("m.above")}
FROM (
  SELECT m_bucket, m_g0, m_g1, sumForEach(m_counts) AS h_counts, argMax(m_bounds, length(m_bounds)) AS h_bounds
  FROM (${filtered})
  GROUP BY ${groupKeys}
)
ORDER BY ${quoteIdentifier("m.time")}`;
  }

  return `SELECT ${time}, m_g0 AS ${quoteIdentifier("m.g0")}, m_g1 AS ${quoteIdentifier("m.g1")},
  ${valueSql(kind, aggregation, { signoz, names })} AS ${quoteIdentifier("m.value")},
  0 AS ${quoteIdentifier("m.above")}
FROM (${filtered})
GROUP BY ${groupKeys}
ORDER BY ${quoteIdentifier("m.time")}`;
}

// Reads the type details of one metric that the chart needs.
async function describeMetric(source, parts, metric, timeParams) {
  if (parts.signoz) {
    const context = await signozContext(source);
    const { optional } = context.series;
    const rows = await runOtelQuery(
      source.clusterId,
      `SELECT metric_name AS name, any(${optional("temporality")}) AS temporality, any(${optional("is_monotonic", "1")}) AS monotonic, any(${optional("unit")}) AS unit
FROM ${context.series.from}
WHERE metric_name IN {m_names:Array(String)} AND ${SIGNOZ_SERIES_TIME}
GROUP BY name`,
      { ...timeParams, m_names: arrayParam(signozNames(metric)) },
    );
    if (!rows.length) throw new OtelRequestError(`The metric "${metric.name}" has no data in this time range.`, 404);
    const byName = new Map(rows.map((row) => [row.name, row]));
    if (metric.type === "histogram") {
      const style = byName.has(`${metric.name}_bucket`) ? "_" : ".";
      const names = { bucket: `${metric.name}${style}bucket`, count: `${metric.name}${style}count`, sum: `${metric.name}${style}sum` };
      const first = byName.get(names.bucket) || rows[0];
      return { context, names, temporality: first.temporality, monotonic: true, unit: first.unit || "" };
    }
    if (metric.type === "summary") {
      // Older SigNoz versions keep the quantiles under the name itself.
      const style = byName.has(`${metric.name}.quantile`) ? "." : byName.has(`${metric.name}_quantile`) ? "_" : null;
      const names = { quantile: style ? `${metric.name}${style}quantile` : metric.name, count: `${metric.name}${style || "_"}count`, sum: `${metric.name}${style || "_"}sum` };
      const count = byName.get(names.count);
      return { context, names, temporality: count?.temporality ?? "", monotonic: true, unit: (byName.get(names.quantile) || rows[0]).unit || "" };
    }
    const row = byName.get(metric.name) || rows[0];
    return { context, names: {}, temporality: row.temporality, monotonic: Boolean(Number(row.monotonic)), unit: row.unit || "" };
  }
  if (!parts.types.includes(metric.type)) throw new OtelRequestError(`This source has no ${metric.type} metrics table.`);
  const context = await exporterContext(source, metric.type);
  const optional = (field, fallback = "''") => (context.has(field) ? context.expr(field) : fallback);
  const [row] = await runOtelQuery(
    source.clusterId,
    `SELECT any(${optional("temporality")}) AS temporality, any(${optional("isMonotonic", "1")}) AS monotonic, any(${optional("unit")}) AS unit, count() AS points
FROM ${context.from}
WHERE ${context.timeFilterSql} AND ${context.expr("metricName")} = {m_name:String}`,
    { ...timeParams, m_name: metric.name },
  );
  if (!Number(row?.points)) throw new OtelRequestError(`The metric "${metric.name}" has no data in this time range.`, 404);
  return { context, names: {}, temporality: row?.temporality, monotonic: metric.type === "sum" ? Boolean(Number(row?.monotonic ?? 1)) : undefined, unit: row?.unit || "" };
}

// The SQL of a metric chart for a dashboard: the time range is the last
// {minutes:UInt32}, so the chart moves with the time.
export function dashboardSql(sql, params, stepSeconds) {
  const relative = sql
    .replaceAll("{otel_from:DateTime64(9, 'UTC')}", `(now64(9) - toIntervalSecond({minutes:UInt32} * 60 + ${stepSeconds}))`)
    .replaceAll("{otel_to:DateTime64(9, 'UTC')}", "now64(9)")
    .replaceAll("{m_from:DateTime64(9, 'UTC')}", "(now64(9) - toIntervalMinute({minutes:UInt32}))");
  // The three times are now in the SQL. The other values go in as text.
  const values = Object.fromEntries(Object.entries(params).filter(([name]) => !["otel_from", "otel_to", "m_from"].includes(name)));
  const inner = inlineParams(relative, values);
  const label = `if(${quoteIdentifier("m.g1")} = '', ${quoteIdentifier("m.g0")}, concat(${quoteIdentifier("m.g0")}, ' / ', ${quoteIdentifier("m.g1")}))`;
  // A short time text, such as "03 Dec 14:05": the dashboard shows every label.
  return `SELECT formatDateTime(toDateTime(${quoteIdentifier("m.time")}), '%d %b %H:%i') AS time,
  if(${label} = '', 'value', ${label}) AS series,
  round(${quoteIdentifier("m.value")}, 6) AS value
FROM (
${inner}
)
ORDER BY ${quoteIdentifier("m.time")}`;
}

// One line for each group, with a point for each time step. A step without
// data has the value null, so the chart shows a gap.
export function chartLines(rows, fromMs, toMs, stepSeconds) {
  const stepMs = stepSeconds * 1000;
  const times = [];
  for (let time = Math.ceil(fromMs / stepMs) * stepMs; time < toMs; time += stepMs) times.push(time);
  const lines = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row["m.g0"] ?? "", row["m.g1"] ?? ""]);
    if (!lines.has(key)) lines.set(key, { groups: [row["m.g0"] ?? "", row["m.g1"] ?? ""], values: new Map(), above: new Set() });
    const value = row["m.value"] === null || row["m.value"] === undefined ? null : Number(row["m.value"]);
    const time = Number(row["m.time"]) * 1000;
    lines.get(key).values.set(time, Number.isFinite(value) ? value : null);
    if (Number(row["m.above"])) lines.get(key).above.add(time);
  }
  return [...lines.values()].map((line) => ({
    groups: line.groups,
    points: times.map((time) => [time, line.values.has(time) ? line.values.get(time) : null]),
    above: times.filter((time) => line.above.has(time)),
  }));
}

// The columns of the rows of step 2 and 3:
//   "gauge"   - s_sum, s_count, s_min, s_max, s_last (one value for each point),
//   "counter" - the same, with m_increase and m_rate,
//   "buckets" - m_count, m_sum and m_rate of a histogram of the exporter.
function rowShape(kind, aggregation, signoz) {
  if (kind === "gauge") return "gauge";
  if (kind === "summary") return PERCENTILES[aggregation] ? "gauge" : "counter";
  if ((kind === "histogram" || kind === "exp_histogram") && !signoz) return "buckets";
  return "counter";
}

// The SigNoz metric names that a chart reads, and the label filter.
function signozRead(metric, aggregation, names) {
  if (metric.type === "histogram") {
    return { names: aggregation === "avg" ? [names.sum, names.count] : aggregation === "rate" ? [names.count] : [names.bucket] };
  }
  if (metric.type === "summary") {
    if (PERCENTILES[aggregation]) return { names: [names.quantile], quantile: PERCENTILES[aggregation] };
    return { names: aggregation === "avg" ? [names.sum, names.count] : [names.count] };
  }
  return { names: [metric.name] };
}

// Checks the choices of a metric chart and gives buildSql(step, limitGroups):
// the SQL of the chart for one step. The alert rules use it too (alertSql.js).
export async function prepareMetricQuery(source, { metric, aggregation, filters, groupBy }, timeParams) {
  const chosen = checkMetric(metric);
  const parts = metricParts(source);
  const scopes = parts.signoz ? ["label"] : ["service", "attribute", "resource"];
  const checkedFilters = checkFilters(filters, scopes);
  const checkedGroups = checkGroupBy(groupBy, scopes);

  const details = await describeMetric(source, parts, chosen, timeParams);
  const kind = chartKind({ ...chosen, monotonic: details.monotonic });
  const chosenAggregation = checkAggregation(kind, aggregation);
  const delta = isDeltaTemporality(details.temporality);
  const { fromMs } = rangeMs(timeParams);
  // The quantile of a summary is like a gauge. Its count and sum are counters.
  const shape = rowShape(kind, chosenAggregation, parts.signoz);

  // A counter needs the bucket before the first one, to know its increase.
  const buildSql = (step, limitGroups = checkedGroups.length > 0) => {
    const readFromMs = shape === "gauge" || delta ? fromMs : fromMs - step * 1000;
    const params = {
      otel_from: toClickHouseTime(new Date(readFromMs)),
      otel_to: timeParams.otel_to,
      m_from: timeParams.otel_from,
    };
    const options = { metric: chosen, aggregation: chosenAggregation, filters: checkedFilters, groupBy: checkedGroups, step, params };
    let seriesRows;
    if (parts.signoz) {
      seriesRows = seriesSql(signozRawSql(details.context, { ...options, ...signozRead(chosen, chosenAggregation, details.names) }), { counter: shape !== "gauge", delta, step });
    } else if (chosen.type === "histogram") {
      seriesRows = exporterHistogramSeriesSql(exporterRawSql(details.context, options), { delta, step });
    } else if (chosen.type === "exponential_histogram") {
      seriesRows = expHistogramSeriesSql(exporterRawSql(details.context, options), { delta, step });
    } else {
      seriesRows = seriesSql(exporterRawSql(details.context, options), { counter: shape !== "gauge", delta, step });
    }
    // The exporter summary rows have the names "count" and "sum".
    const names = !parts.signoz && kind === "summary" ? { count: "count", sum: "sum" } : details.names;
    const sql = chartSql({
      kind,
      shape,
      aggregation: chosenAggregation,
      signoz: parts.signoz,
      names,
      seriesRows,
      from: "{m_from:DateTime64(9, 'UTC')}",
      limitGroups,
    });
    return { sql, params };
  };
  return { chosen, details, kind, delta, chosenAggregation, checkedGroups, buildSql };
}

export async function queryMetric(source, { range, metric, aggregation, filters, groupBy } = {}, now = new Date()) {
  const timeParams = timeRangeParams(range, now);
  const { chosen, details, kind, delta, chosenAggregation, checkedGroups, buildSql } = await prepareMetricQuery(source, { metric, aggregation, filters, groupBy }, timeParams);
  const { fromMs, toMs } = rangeMs(timeParams);

  const step = metricStepSeconds(fromMs, toMs);
  const { sql, params } = buildSql(step);
  const dashboardStep = metricStepSeconds(fromMs, toMs, MAX_DASHBOARD_POINTS);
  const dashboard = buildSql(dashboardStep);
  const rows = await runOtelQuery(source.clusterId, sql, params);
  let lines = chartLines(rows, fromMs, toMs, step);
  const moreLines = lines.length > MAX_LINES;
  // Lines with the highest values first, so the legend starts with them.
  lines = lines
    .map((line) => ({ ...line, mean: average(line.points.map((point) => point[1])) }))
    .sort((a, b) => (b.mean ?? -Infinity) - (a.mean ?? -Infinity))
    .slice(0, MAX_LINES);

  return {
    metric: { ...chosen, unit: details.unit, temporality: kind === "gauge" ? "" : delta ? "delta" : "cumulative", kind },
    aggregation: chosenAggregation,
    aggregations: AGGREGATIONS[kind],
    stepSeconds: step,
    groupBy: checkedGroups,
    lines,
    moreLines,
    maxLines: MAX_LINES,
    range: { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() },
    sql: inlineParams(sql, params),
    dashboardSql: dashboardSql(dashboard.sql, dashboard.params, dashboardStep),
    dashboardStepSeconds: dashboardStep,
  };
}

function average(values) {
  const numbers = values.filter((value) => value !== null);
  return numbers.length ? numbers.reduce((sum, value) => sum + value, 0) / numbers.length : null;
}
