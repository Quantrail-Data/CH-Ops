// SPDX-License-Identifier: Apache-2.0
// analysis.js - the Exceptions page and the event deltas of the Traces page.
//
// Exceptions are span events with the name "exception", as the OpenTelemetry
// conventions say, with the attributes exception.type, exception.message and
// exception.stacktrace. The exporter keeps the events of a span in arrays.
// SigNoz keeps each event as JSON text. SigNoz also has an error index table,
// but it holds the same events, so CHOps reads the span table for both.
//
// Event deltas compare two groups of spans (slow and fast, or with and without
// an error) and show the attribute values whose share differs most.

import { attributeValue, text } from "./filterParts.js";
import { isJsonType, quoteIdentifier, timeFilter } from "./expressions.js";
import { LimitError, timeRangeParams } from "./limits.js";
import { runOtelQuery } from "./clickhouse.js";
import { OtelRequestError, partContext } from "./sourceContext.js";
import { inlineParams } from "./sqlText.js";
import { PARTS } from "./model.js";
import { spanFilters } from "./traces.js";
import { metricStepSeconds } from "./metrics.js";

const EXCEPTION_GROUP_LIMIT = 200;
const OCCURRENCE_LIMIT = 20;
const TREND_POINTS = 30;
const DELTA_SAMPLE = 20000;
const DELTA_KEYS = 30;
const DELTA_RESULTS = 20;
// A key with more values than this in the sample is an id, not a cause.
const DELTA_MAX_VALUES = 100;

function rangeMs(params) {
  const toMs = (value) => Date.parse(`${value.slice(0, 23).replace(" ", "T")}Z`);
  return { fromMs: toMs(params.otel_from), toMs: toMs(params.otel_to) };
}

// --- Exceptions ------------------------------------------------------------------------

// Numbers, ids and quoted text in a message become placeholders, so the same
// error with another id is one group.
export function messagePatternSql(message) {
  const steps = [
    ["'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'", "'<uuid>'"],
    ["'\\\\b[0-9]{6,}\\\\b'", "'<id>'"],
    ["'\\\\b(0x)?[0-9a-fA-F]*[0-9][0-9a-fA-F]*[a-fA-F][0-9a-fA-F]*\\\\b|\\\\b(0x)?[0-9a-fA-F]*[a-fA-F][0-9a-fA-F]*[0-9][0-9a-fA-F]*\\\\b'", "'<id>'"],
    ["'\"[^\"]*\"'", "'\"<text>\"'"],
    ["'\\'[^\\']*\\''", "'\\'<text>\\''"],
    ["'\\\\b[0-9]+(\\\\.[0-9]+)?\\\\b'", "'<n>'"],
  ];
  return steps.reduce((sql, [pattern, replacement]) => `replaceRegexpAll(${sql}, ${pattern}, ${replacement})`, message);
}

// The same rule in JavaScript, for the tests and for the page.
export function messagePattern(message) {
  return String(message ?? "")
    .replace(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, "<uuid>")
    .replace(/\b[0-9]{6,}\b/g, "<id>")
    .replace(/\b(0x)?[0-9a-fA-F]*[0-9][0-9a-fA-F]*[a-fA-F][0-9a-fA-F]*\b|\b(0x)?[0-9a-fA-F]*[a-fA-F][0-9a-fA-F]*[0-9][0-9a-fA-F]*\b/g, "<id>")
    .replace(/"[^"]*"/g, '"<text>"')
    .replace(/'[^']*'/g, "'<text>'")
    .replace(/\b[0-9]+(\.[0-9]+)?\b/g, "<n>");
}

// One row for each exception event, with e_time, e_type, e_message, e_stack.
function exceptionRowsSql(context, where) {
  if (!context.has("eventNames")) {
    throw new OtelRequestError("CHOps finds exceptions in the span events, and the table of this source has no span events. For example, system.opentelemetry_span_log keeps no events.", 400);
  }
  const names = context.expr("eventNames");
  const common = `${context.expr("service")} AS e_service, ${context.expr("traceId")} AS e_trace_id, ${context.expr("spanId")} AS e_span_id`;
  if (context.has("eventAttributes")) {
    // Exporter: Events.Name, Events.Attributes and Events.Timestamp, one item for each event.
    const attributes = context.expr("eventAttributes");
    const times = context.has("eventTimes") ? context.expr("eventTimes") : null;
    const time = times ? `toUnixTimestamp64Nano(toDateTime64(${times}[e_index], 9))` : `toUnixTimestamp64Nano(${context.expr("startTime")})`;
    return `SELECT ${common},
      arrayJoin(arrayFilter(event_index -> ${names}[event_index] = 'exception', arrayEnumerate(${names}))) AS e_index,
      ${time} AS e_time_ns,
      ${attributes}[e_index]['exception.type'] AS e_type,
      ${attributes}[e_index]['exception.message'] AS e_message,
      ${attributes}[e_index]['exception.stacktrace'] AS e_stack
    FROM ${context.from}
    WHERE ${where} AND has(${names}, 'exception')`;
  }
  // SigNoz: each event is JSON text: {"name", "timeUnixNano", "attributeMap": {...}}.
  return `SELECT ${common},
      arrayJoin(arrayFilter(event -> JSONExtractString(event, 'name') = 'exception', ${names})) AS e_event,
      JSONExtractUInt(e_event, 'timeUnixNano') AS e_time_ns,
      JSONExtractString(e_event, 'attributeMap', 'exception.type') AS e_type,
      JSONExtractString(e_event, 'attributeMap', 'exception.message') AS e_message,
      JSONExtractString(e_event, 'attributeMap', 'exception.stacktrace') AS e_stack
    FROM ${context.from}
    WHERE ${where} AND arrayExists(event -> JSONExtractString(event, 'name') = 'exception', ${names})`;
}

function exceptionWhere(context, filters = {}) {
  const conditions = [timeFilter(context.fields[PARTS.traces.timeField], context.columns, context.timeBucket)];
  const params = {};
  if (filters.service) {
    conditions.push(`${context.expr("service")} = {f_service:String}`);
    params.f_service = text(filters.service, "service");
  }
  return { where: conditions.join(" AND "), params };
}

export async function listExceptions(source, { range, filters = {} } = {}, now = new Date()) {
  const context = await partContext(source, "traces");
  const timeParams = timeRangeParams(range, now);
  const { fromMs, toMs } = rangeMs(timeParams);
  const filter = exceptionWhere(context, filters);
  const rows = exceptionRowsSql(context, filter.where);
  const step = metricStepSeconds(fromMs, toMs, TREND_POINTS);
  const params = { ...timeParams, ...filter.params };

  const sql = `SELECT e_service AS ${quoteIdentifier("x.service")},
  e_type AS ${quoteIdentifier("x.type")},
  ${messagePatternSql("e_message")} AS ${quoteIdentifier("x.pattern")},
  toString(cityHash64(e_service, e_type, ${quoteIdentifier("x.pattern")})) AS ${quoteIdentifier("x.group")},
  count() AS ${quoteIdentifier("x.count")},
  toString(min(e_time_ns)) AS ${quoteIdentifier("x.firstNs")},
  toString(max(e_time_ns)) AS ${quoteIdentifier("x.lastNs")},
  argMax(e_message, e_time_ns) AS ${quoteIdentifier("x.message")},
  argMax(e_trace_id, e_time_ns) AS ${quoteIdentifier("x.traceId")},
  sumMap(map(intDiv(toUInt64(e_time_ns / 1000000000), ${step}) * ${step}, toUInt64(1))) AS ${quoteIdentifier("x.trend")}
FROM (
  ${rows}
)
GROUP BY ${quoteIdentifier("x.service")}, ${quoteIdentifier("x.type")}, ${quoteIdentifier("x.pattern")}
ORDER BY ${quoteIdentifier("x.count")} DESC
LIMIT ${EXCEPTION_GROUP_LIMIT + 1}`;
  const result = await runOtelQuery(source.clusterId, sql, params);
  const times = [];
  for (let time = Math.floor(fromMs / 1000 / step) * step; time * 1000 < toMs; time += step) times.push(time);
  const groups = result.slice(0, EXCEPTION_GROUP_LIMIT).map((row) => {
    const trend = row["x.trend"] || {};
    return {
      group: row["x.group"],
      service: row["x.service"],
      type: row["x.type"] || "(no type)",
      pattern: row["x.pattern"],
      message: row["x.message"],
      count: Number(row["x.count"]) || 0,
      firstNs: row["x.firstNs"],
      lastNs: row["x.lastNs"],
      traceId: row["x.traceId"],
      trend: times.map((time) => Number(trend[time] ?? trend[String(time)] ?? 0)),
    };
  });
  return {
    groups,
    truncated: result.length > EXCEPTION_GROUP_LIMIT,
    total: groups.reduce((sum, group) => sum + group.count, 0),
    trendStepSeconds: step,
    range: { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() },
    sql: inlineParams(sql, params),
  };
}

export async function readExceptionGroup(source, { range, filters = {}, group } = {}, now = new Date()) {
  if (!/^\d{1,20}$/.test(String(group ?? ""))) throw new LimitError('"group" must be the group id of the exception list.');
  const context = await partContext(source, "traces");
  const timeParams = timeRangeParams(range, now);
  const filter = exceptionWhere(context, filters);
  const rows = exceptionRowsSql(context, filter.where);
  const params = { ...timeParams, ...filter.params, x_group: String(group) };
  const sql = `SELECT e_service AS ${quoteIdentifier("x.service")}, e_type AS ${quoteIdentifier("x.type")}, e_message AS ${quoteIdentifier("x.message")},
  e_stack AS ${quoteIdentifier("x.stack")}, e_trace_id AS ${quoteIdentifier("x.traceId")}, e_span_id AS ${quoteIdentifier("x.spanId")},
  toString(e_time_ns) AS ${quoteIdentifier("x.timeNs")}
FROM (
  ${rows}
)
WHERE toString(cityHash64(e_service, e_type, ${messagePatternSql("e_message")})) = {x_group:String}
ORDER BY e_time_ns DESC
LIMIT ${OCCURRENCE_LIMIT}`;
  const result = await runOtelQuery(source.clusterId, sql, params);
  if (!result.length) throw new OtelRequestError("This exception was not found in the time range.", 404);
  const stack = result.find((row) => row["x.stack"])?.["x.stack"] || "";
  return {
    service: result[0]["x.service"],
    type: result[0]["x.type"] || "(no type)",
    stack,
    occurrences: result.map((row) => ({ traceId: row["x.traceId"], spanId: row["x.spanId"], timeNs: row["x.timeNs"], message: row["x.message"] })),
    sql: inlineParams(sql, params),
  };
}

// --- Event deltas ----------------------------------------------------------------------------

// The most used keys of a map or JSON field, in a sample of the spans.
async function topKeys(source, context, field, where, params) {
  if (!context.has(field)) return [];
  const spec = context.fields[field];
  const json = spec.column && spec.key === undefined && isJsonType(context.columns.get(spec.column));
  const value = json ? quoteIdentifier(spec.column) : context.expr(field);
  const keys = json ? "JSONAllPaths(sample_value)" : "mapKeys(sample_value)";
  const rows = await runOtelQuery(
    source.clusterId,
    `SELECT arrayJoin(${keys}) AS d_key, count() AS uses
FROM (SELECT ${value} AS sample_value FROM ${context.from} WHERE ${where} LIMIT 2000)
GROUP BY d_key ORDER BY uses DESC LIMIT ${DELTA_KEYS}`,
    params,
  );
  return rows.map((row) => row.d_key);
}

// Scores each value: the difference of its share in the two groups. Values of
// keys with too many values (ids) are left out.
export function scoreDeltas(rows, sizes, limit = DELTA_RESULTS) {
  const valuesOfKey = new Map();
  for (const row of rows) valuesOfKey.set(row.key, (valuesOfKey.get(row.key) || 0) + 1);
  const shares = new Map();
  for (const row of rows) {
    if (valuesOfKey.get(row.key) > DELTA_MAX_VALUES) continue;
    const id = `${row.scope}\u0000${row.key}\u0000${row.value}`;
    if (!shares.has(id)) shares.set(id, { scope: row.scope, key: row.key, value: row.value, a: 0, b: 0 });
    shares.get(id)[row.group] += Number(row.count) || 0;
  }
  return [...shares.values()]
    .map((item) => {
      const shareA = sizes.a ? item.a / sizes.a : 0;
      const shareB = sizes.b ? item.b / sizes.b : 0;
      return { scope: item.scope, key: item.key, value: item.value, shareA, shareB, difference: shareA - shareB };
    })
    .sort((x, y) => Math.abs(y.difference) - Math.abs(x.difference) || x.key.localeCompare(y.key))
    .slice(0, limit);
}

export async function readEventDeltas(source, { range, filters = {}, mode = "duration", thresholdMs } = {}, now = new Date()) {
  if (!["duration", "errors"].includes(mode)) throw new LimitError('"mode" must be duration or errors.');
  const context = await partContext(source, "traces");
  const timeParams = timeRangeParams(range, now);
  const filter = spanFilters(context, filters);
  const params = { ...timeParams, ...filter.params };
  const duration = context.expr("duration");

  let threshold = null;
  let condition;
  if (mode === "errors") {
    if (!context.has("statusCode")) throw new LimitError("This source has no span status.");
    condition = `${context.expr("statusCode")} = 'error'`;
  } else {
    if (thresholdMs !== undefined && thresholdMs !== null && thresholdMs !== "") {
      const value = Number(thresholdMs);
      if (!Number.isFinite(value) || value < 0) throw new LimitError('"thresholdMs" must be a number of milliseconds.');
      threshold = value;
    } else {
      const [row] = await runOtelQuery(source.clusterId, `SELECT quantile(0.9)(${duration}) AS p90 FROM ${context.from} WHERE ${filter.where}`, params);
      threshold = Math.round((Number(row?.p90) || 0) / 1e4) / 100;
    }
    params.d_threshold = Math.round(threshold * 1e6);
    condition = `${duration} >= {d_threshold:UInt64}`;
  }

  const keys = {
    attribute: await topKeys(source, context, "attributes", filter.where, params),
    resource: await topKeys(source, context, "resource", filter.where, params),
  };
  const pairs = [`tuple('field', 'service', toString(${context.expr("service")}))`, `tuple('field', 'span name', toString(${context.expr("name")}))`];
  let index = 0;
  for (const [scope, list] of Object.entries(keys)) {
    for (const key of list) {
      if (scope === "resource" && key === "service.name") continue;
      const value = attributeValue(context, scope === "resource" ? "resource" : "attributes", key, `d_key_${index}`);
      Object.assign(params, value.params);
      pairs.push(`tuple('${scope}', {d_key_${index}:String}, toString(${value.sql}))`);
      params[`d_key_${index}`] = key;
      index += 1;
    }
  }
  const spanId = context.expr("spanId");
  const sample = (groupCondition) => `SELECT [${pairs.join(", ")}] AS d_pairs, ${groupCondition} AS d_in_a
    FROM ${context.from}
    WHERE ${filter.where} AND ${groupCondition === "1" ? condition : `NOT (${condition})`}
    ORDER BY cityHash64(${spanId})
    LIMIT ${DELTA_SAMPLE}`;
  const sql = `SELECT if(d_in_a, 'a', 'b') AS d_group, d_pair.1 AS d_scope, d_pair.2 AS d_key, d_pair.3 AS d_value, count() AS d_count
FROM (
  ${sample("1")}
  UNION ALL
  ${sample("0")}
)
ARRAY JOIN d_pairs AS d_pair
WHERE d_value != ''
GROUP BY d_group, d_scope, d_key, d_value`;
  const sizesSql = `SELECT countIf(${condition}) AS a, countIf(NOT (${condition})) AS b FROM ${context.from} WHERE ${filter.where}`;
  const [rows, [sizeRow]] = await Promise.all([runOtelQuery(source.clusterId, sql, params), runOtelQuery(source.clusterId, sizesSql, params)]);
  const sampled = { a: Math.min(Number(sizeRow?.a) || 0, DELTA_SAMPLE), b: Math.min(Number(sizeRow?.b) || 0, DELTA_SAMPLE) };
  // A comparison needs spans in both groups. With one group empty, every value
  // would look like a difference, so there is no result.
  const bothGroupsHaveSpans = sampled.a > 0 && sampled.b > 0;
  const results = bothGroupsHaveSpans
    ? scoreDeltas(
      rows.map((row) => ({ group: row.d_group, scope: row.d_scope, key: row.d_key, value: row.d_value, count: row.d_count })),
      sampled,
    )
    : [];
  return {
    mode,
    thresholdMs: threshold,
    spans: { a: Number(sizeRow?.a) || 0, b: Number(sizeRow?.b) || 0 },
    sampled,
    results,
    sql: inlineParams(sql, params),
  };
}
