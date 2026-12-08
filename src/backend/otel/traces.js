// SPDX-License-Identifier: Apache-2.0
// traces.js - the queries of the Traces pages: the span list, the RED charts,
// the filter choices, one trace, one span, and the service map.
//
// Every query reads the table through its mapping (sourceContext.js), has a
// time filter, and sends user values as query parameters. Result columns get
// the prefix "span." or "map.", because ClickHouse lets an alias hide a table
// column of the same name in the whole query.

import { PARTS } from "./model.js";
import { isJsonType, quoteIdentifier, timeFilter } from "./expressions.js";
import { attributeValue, idCondition, milliseconds, normalizeId, text } from "./filterParts.js";
import { flattenJson } from "./preview.js";
import { LimitError, getOtelLimits, rowLimit, timeRangeParams } from "./limits.js";
import { runOtelQuery, tableReference } from "./clickhouse.js";
import { OtelRequestError, cachedColumns, partContext } from "./sourceContext.js";
import { inlineParams } from "./sqlText.js";

export { idCondition, normalizeId };

export const MAX_TRACE_SPANS = 10000;
const MAX_ATTRIBUTE_FILTERS = 5;
const SERVICE_LIST_LIMIT = 2000;
const NAME_LIST_LIMIT = 500;
const ATTRIBUTE_KEY_LIMIT = 300;
const ATTRIBUTE_SAMPLE_ROWS = 2000;
// A third of the page holds a chart, so more points than this make it noisy.
const RED_MAX_POINTS = 120;
const RED_STEPS_SECONDS = [60, 120, 300, 600, 900, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400];
// Above this many spans in the window, the service map reads a sample of the
// traces and scales the counts.
export const SERVICE_MAP_SPAN_LIMIT = 2_000_000;
const TRACE_WINDOW_MS = 60 * 60 * 1000;

export const SPAN_KINDS = ["unspecified", "internal", "server", "client", "producer", "consumer"];
export const SPAN_STATUSES = ["unset", "ok", "error"];

function statusExpression(context) {
  return context.has("statusCode") ? context.expr("statusCode") : "'unset'";
}

function startTimeFilter(context) {
  return timeFilter(context.fields[PARTS.traces.timeField], context.columns, context.timeBucket);
}

// The WHERE part for the explorer filters. Gives { where, params }.
export function spanFilters(context, filters = {}) {
  const conditions = [startTimeFilter(context)];
  const params = {};
  const add = (sql, values = {}) => {
    conditions.push(sql);
    Object.assign(params, values);
  };

  if (filters.service) add(`${context.expr("service")} = {f_service:String}`, { f_service: text(filters.service, "service") });
  if (filters.name) add(`${context.expr("name")} = {f_name:String}`, { f_name: text(filters.name, "name") });
  if (filters.kind) {
    if (!SPAN_KINDS.includes(filters.kind)) throw new LimitError(`"kind" must be one of ${SPAN_KINDS.join(", ")}.`);
    if (!context.has("kind")) throw new LimitError("This source has no span kind.");
    add(`${context.expr("kind")} = {f_kind:String}`, { f_kind: filters.kind });
  }
  if (filters.status) {
    if (!SPAN_STATUSES.includes(filters.status)) throw new LimitError(`"status" must be one of ${SPAN_STATUSES.join(", ")}.`);
    add(`${statusExpression(context)} = {f_status:String}`, { f_status: filters.status });
  }
  if (filters.minDurationMs !== undefined && filters.minDurationMs !== null && filters.minDurationMs !== "") {
    const nanoseconds = Math.round(milliseconds(filters.minDurationMs, "minDurationMs") * 1e6);
    add(`${context.expr("duration")} >= {f_min_duration:UInt64}`, { f_min_duration: nanoseconds });
  }
  if (filters.maxDurationMs !== undefined && filters.maxDurationMs !== null && filters.maxDurationMs !== "") {
    const nanoseconds = Math.round(milliseconds(filters.maxDurationMs, "maxDurationMs") * 1e6);
    add(`${context.expr("duration")} <= {f_max_duration:UInt64}`, { f_max_duration: nanoseconds });
  }
  if (filters.rootOnly) add(`${context.expr("parentSpanId")} = ''`);
  if (filters.traceId) {
    const condition = idCondition(context, "traceId", "f_trace_id", normalizeId(filters.traceId, "traceId"));
    add(condition.sql, condition.params);
  }

  const attributes = Array.isArray(filters.attributes) ? filters.attributes : [];
  if (attributes.length > MAX_ATTRIBUTE_FILTERS) throw new LimitError(`Use at most ${MAX_ATTRIBUTE_FILTERS} attribute filters.`);
  attributes.forEach((filter, index) => {
    const field = filter.resource ? "resource" : "attributes";
    if (!context.has(field)) throw new LimitError(`This source has no ${PARTS.traces.fields[field].label.toLowerCase()}.`);
    const key = text(filter.key, "attribute key");
    if (!key) throw new LimitError("An attribute filter needs a key.");
    const value = attributeValue(context, field, key, `f_key_${index}`);
    add(`${value.sql} = {f_value_${index}:String}`, { ...value.params, [`f_value_${index}`]: text(filter.value, "attribute value") });
  });

  return { where: conditions.join("\n  AND "), params };
}

// The fields of a span in the span list and the waterfall.
const LIST_FIELDS = ["traceId", "spanId", "parentSpanId", "name", "service", "duration", "kind", "statusCode", "statusMessage"];

function spanSelect(context) {
  const parts = [`toString(toUnixTimestamp64Nano(${context.expr("startTime")})) AS ${quoteIdentifier("span.startNs")}`];
  for (const field of LIST_FIELDS) {
    const value = context.has(field) ? context.expr(field) : field === "statusCode" ? "'unset'" : "''";
    parts.push(`${value} AS ${quoteIdentifier(`span.${field}`)}`);
  }
  return parts.join(",\n  ");
}

function toSpan(row) {
  return {
    traceId: row["span.traceId"],
    spanId: row["span.spanId"],
    parentSpanId: row["span.parentSpanId"],
    name: row["span.name"],
    service: row["span.service"],
    startNs: row["span.startNs"],
    durationNs: Number(row["span.duration"]) || 0,
    kind: row["span.kind"] || "",
    status: row["span.statusCode"] || "unset",
    statusMessage: row["span.statusMessage"] || "",
  };
}

function rangeMs(params) {
  const toMs = (value) => Date.parse(`${value.slice(0, 23).replace(" ", "T")}Z`);
  return { fromMs: toMs(params.otel_from), toMs: toMs(params.otel_to) };
}

function rangeOf(params) {
  const { fromMs, toMs } = rangeMs(params);
  return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
}

// --- Explorer ------------------------------------------------------------------

export async function searchSpans(source, { range, filters, limit } = {}, now = new Date()) {
  const context = await partContext(source, "traces");
  const timeParams = timeRangeParams(range, now);
  const filter = spanFilters(context, filters);
  const rows = rowLimit(limit);
  const sql = `SELECT ${spanSelect(context)}
FROM ${context.from}
WHERE ${filter.where}
ORDER BY ${context.expr("startTime")} DESC
LIMIT ${rows + 1}`;
  const params = { ...timeParams, ...filter.params };
  const result = await runOtelQuery(source.clusterId, sql, params);
  return {
    spans: result.slice(0, rows).map(toSpan),
    truncated: result.length > rows,
    rowLimit: rows,
    range: rangeOf(timeParams),
    sql: inlineParams(sql, params),
  };
}

// The bucket size of the RED charts: the smallest step that gives at most
// RED_MAX_POINTS points.
export function redStepSeconds(fromMs, toMs) {
  const seconds = (toMs - fromMs) / 1000;
  return RED_STEPS_SECONDS.find((step) => seconds / step <= RED_MAX_POINTS) ?? RED_STEPS_SECONDS.at(-1);
}

// One point for each bucket from "from" to "to", also for buckets without
// spans, so the charts show a gap as zero requests and not as a straight line.
export function fillBuckets(rows, fromMs, toMs, stepSeconds) {
  const stepMs = stepSeconds * 1000;
  const byTime = new Map(rows.map((row) => [Number(row.bucket) * 1000, row]));
  const points = [];
  for (let time = Math.floor(fromMs / stepMs) * stepMs; time < toMs; time += stepMs) {
    const row = byTime.get(time);
    const durations = row?.durations || [];
    points.push({
      time,
      requests: Number(row?.requests) || 0,
      errors: Number(row?.errors) || 0,
      p50: row ? Number(durations[0]) : null,
      p90: row ? Number(durations[1]) : null,
      p99: row ? Number(durations[2]) : null,
    });
  }
  return points;
}

export async function readRed(source, { range, filters } = {}, now = new Date()) {
  const context = await partContext(source, "traces");
  const timeParams = timeRangeParams(range, now);
  const { fromMs, toMs } = rangeMs(timeParams);
  const step = redStepSeconds(fromMs, toMs);
  const filter = spanFilters(context, filters);
  const params = { ...timeParams, ...filter.params };
  const status = statusExpression(context);
  const duration = context.expr("duration");
  const measures = `count() AS requests,
  countIf(${status} = 'error') AS errors,
  quantiles(0.5, 0.9, 0.99)(${duration}) AS durations`;

  const chartSql = `SELECT toUInt32(toUnixTimestamp(toStartOfInterval(${context.expr("startTime")}, INTERVAL ${step} SECOND))) AS bucket,
  ${measures}
FROM ${context.from}
WHERE ${filter.where}
GROUP BY bucket
ORDER BY bucket`;

  const serviceLimit = rowLimit();
  const servicesSql = `SELECT ${context.expr("service")} AS ${quoteIdentifier("span.service")},
  ${measures}
FROM ${context.from}
WHERE ${filter.where}
GROUP BY ${quoteIdentifier("span.service")}
ORDER BY requests DESC
LIMIT ${serviceLimit + 1}`;

  const [chartRows, serviceRows] = await Promise.all([
    runOtelQuery(source.clusterId, chartSql, params),
    runOtelQuery(source.clusterId, servicesSql, params),
  ]);
  const seconds = (toMs - fromMs) / 1000;
  return {
    stepSeconds: step,
    points: fillBuckets(chartRows, fromMs, toMs, step),
    services: serviceRows.slice(0, serviceLimit).map((row) => {
      const requests = Number(row.requests) || 0;
      return {
        service: row["span.service"],
        requests,
        perSecond: requests / seconds,
        errors: Number(row.errors) || 0,
        p50: Number(row.durations?.[0]),
        p90: Number(row.durations?.[1]),
        p99: Number(row.durations?.[2]),
      };
    }),
    servicesTruncated: serviceRows.length > serviceLimit,
    range: rangeOf(timeParams),
    sql: { chart: inlineParams(chartSql, params), services: inlineParams(servicesSql, params) },
  };
}

// The choices of the filters: services, span names of one service, and the
// attribute keys of a sample of recent spans.
export async function readFacets(source, { range, service } = {}, now = new Date()) {
  const context = await partContext(source, "traces");
  const timeParams = timeRangeParams(range, now);
  const time = startTimeFilter(context);
  const queries = {};

  queries.services = {
    sql: `SELECT ${context.expr("service")} AS ${quoteIdentifier("span.service")}, count() AS spans
FROM ${context.from}
WHERE ${time}
GROUP BY ${quoteIdentifier("span.service")}
ORDER BY spans DESC
LIMIT ${SERVICE_LIST_LIMIT}`,
    params: timeParams,
  };

  if (service) {
    queries.names = {
      sql: `SELECT ${context.expr("name")} AS ${quoteIdentifier("span.name")}, count() AS spans
FROM ${context.from}
WHERE ${time} AND ${context.expr("service")} = {f_service:String}
GROUP BY ${quoteIdentifier("span.name")}
ORDER BY spans DESC
LIMIT ${NAME_LIST_LIMIT}`,
      params: { ...timeParams, f_service: text(service, "service") },
    };
  }

  for (const field of ["attributes", "resource"]) {
    if (!context.has(field)) continue;
    const spec = context.fields[field];
    const json = spec.column && spec.key === undefined && isJsonType(context.columns.get(spec.column));
    const value = json ? quoteIdentifier(spec.column) : context.expr(field);
    const keys = json ? "JSONAllPaths(sample_value)" : "mapKeys(sample_value)";
    queries[field] = {
      sql: `SELECT arrayJoin(${keys}) AS ${quoteIdentifier("span.key")}, count() AS uses
FROM (SELECT ${value} AS sample_value FROM ${context.from} WHERE ${time} LIMIT ${ATTRIBUTE_SAMPLE_ROWS})
GROUP BY ${quoteIdentifier("span.key")}
ORDER BY uses DESC
LIMIT ${ATTRIBUTE_KEY_LIMIT}`,
      params: timeParams,
    };
  }

  const names = Object.keys(queries);
  const results = await Promise.all(names.map((name) => runOtelQuery(source.clusterId, queries[name].sql, queries[name].params)));
  const rowsOf = (name) => results[names.indexOf(name)] || [];
  return {
    services: rowsOf("services").map((row) => ({ service: row["span.service"], spans: Number(row.spans) || 0 })),
    names: rowsOf("names").map((row) => row["span.name"]),
    attributeKeys: rowsOf("attributes").map((row) => row["span.key"]),
    resourceKeys: rowsOf("resource").map((row) => row["span.key"]),
    hasKind: context.has("kind"),
    hasStatus: context.has("statusCode"),
    hasServiceMap: context.builtIn?.id !== "clickhouse-span-log",
    range: rangeOf(timeParams),
  };
}

// --- One trace -----------------------------------------------------------------

function isoFromMs(ms) {
  return new Date(ms).toISOString();
}

// The time range of a trace, in milliseconds, or null when it is not found.
// 1. The exporter's lookup table (<traces table>_trace_id_ts) has the start
//    and end of each trace.
// 2. A time near the trace, for example of the span the user clicked, gives a
//    window of one hour before and after it.
// 3. Else, CHOps looks for the trace in the longest range App Config allows.
async function traceWindow(context, traceId, around, now) {
  const lookupName = context.builtIn?.traceIdLookupTable?.replace("{table}", context.mapping.table);
  if (lookupName && context.fields.traceId?.column) {
    const lookupColumns = await cachedColumns(context.source.clusterId, context.mapping.database, lookupName);
    if (lookupColumns.has("TraceId") && lookupColumns.has("Start") && lookupColumns.has("End")) {
      const table = tableReference(context.source, { database: context.mapping.database, table: lookupName });
      const rows = await runOtelQuery(
        context.source.clusterId,
        `SELECT toUInt32(toUnixTimestamp(min(Start))) AS start, toUInt32(toUnixTimestamp(max(End))) AS end
FROM ${table}
WHERE TraceId = {trace_id:String}`,
        { trace_id: traceId },
      );
      const start = Number(rows[0]?.start);
      if (start > 0) return { fromMs: start * 1000 - 1000, toMs: Number(rows[0].end) * 1000 + 2000 };
    }
  }

  const aroundMs = around ? Date.parse(around) : NaN;
  if (Number.isFinite(aroundMs)) return { fromMs: aroundMs - TRACE_WINDOW_MS, toMs: aroundMs + TRACE_WINDOW_MS };

  const limits = getOtelLimits();
  const params = timeRangeParams({ from: isoFromMs(now.getTime() - limits.maxRangeMinutes * 60000), to: now.toISOString() }, now);
  const id = idCondition(context, "traceId", "trace_id", traceId);
  const rows = await runOtelQuery(
    context.source.clusterId,
    `SELECT count() AS spans,
  toString(toUnixTimestamp64Milli(min(${context.expr("startTime")}))) AS first,
  toString(toUnixTimestamp64Milli(max(${context.expr("startTime")}))) AS last
FROM ${context.from}
WHERE ${startTimeFilter(context)} AND ${id.sql}`,
    { ...params, ...id.params },
  );
  if (!Number(rows[0]?.spans)) return null;
  return { fromMs: Number(rows[0].first) - 1, toMs: Number(rows[0].last) + 1 };
}

export async function readTrace(source, traceIdText, { around } = {}, now = new Date()) {
  const context = await partContext(source, "traces");
  const traceId = normalizeId(traceIdText, "traceId");
  const window = await traceWindow(context, traceId, around, now);
  if (!window) return { traceId, spans: [], truncated: false, found: false };

  // A trace that is longer than the longest range shows its first part.
  const maxMs = getOtelLimits().maxRangeMinutes * 60000;
  const toMs = Math.min(window.toMs, window.fromMs + maxMs);
  const timeParams = timeRangeParams({ from: isoFromMs(window.fromMs), to: isoFromMs(toMs) }, now);
  const id = idCondition(context, "traceId", "trace_id", traceId);
  const sql = `SELECT ${spanSelect(context)}
FROM ${context.from}
WHERE ${startTimeFilter(context)}
  AND ${id.sql}
ORDER BY ${context.expr("startTime")}
LIMIT ${MAX_TRACE_SPANS + 1}`;
  const params = { ...timeParams, ...id.params };
  const rows = await runOtelQuery(source.clusterId, sql, params);
  return {
    traceId,
    spans: rows.slice(0, MAX_TRACE_SPANS).map(toSpan),
    truncated: rows.length > MAX_TRACE_SPANS,
    found: rows.length > 0,
    range: rangeOf(timeParams),
    sql: inlineParams(sql, params),
  };
}

// --- One span ------------------------------------------------------------------

function attributesObject(value) {
  if (value === null || value === undefined || value === "") return {};
  if (typeof value === "string") return flattenJson(value);
  return value;
}

// The events of a span as a list. The exporter gives three arrays. SigNoz
// gives one JSON text for each event, in eventNames.
export function spanEvents(times = [], names = [], attributes = []) {
  return (names || []).map((name, index) => {
    if (typeof name === "string" && name.startsWith("{")) {
      try {
        const event = JSON.parse(name);
        // Read the time as text: JSON.parse makes a nanosecond number lose its last digits.
        const time = /"timeUnixNano"\s*:\s*"?(\d+)/.exec(name);
        return {
          name: String(event.name ?? ""),
          timeNs: time ? time[1] : null,
          attributes: attributesObject(event.attributeMap ?? event.attributes),
        };
      } catch {
        // Not JSON after all: show the text as the name.
      }
    }
    return { name: String(name), timeNs: times?.[index] ?? null, attributes: attributesObject(attributes?.[index]) };
  });
}

// The links of a span: [{ traceId, spanId, attributes }]. The exporter has
// arrays of the same length. SigNoz has one JSON text with all references of
// the span; the links are the ones with refType FOLLOWS_FROM (the parent is
// CHILD_OF). SigNoz does not keep the attributes of a link.
export function spanLinks(row) {
  if (row["span.linksJson"] !== undefined) {
    let references = [];
    try {
      references = JSON.parse(row["span.linksJson"] || "[]") || [];
    } catch {
      references = [];
    }
    return (Array.isArray(references) ? references : [])
      .filter((reference) => reference?.refType === "FOLLOWS_FROM" && reference.traceId)
      .map((reference) => ({ traceId: String(reference.traceId).toLowerCase(), spanId: String(reference.spanId || "").toLowerCase(), attributes: {} }));
  }
  const traceIds = row["span.linkTraceIds"] || [];
  const spanIds = row["span.linkSpanIds"] || [];
  const attributes = row["span.linkAttributes"] || [];
  return traceIds
    .map((traceId, index) => ({ traceId: String(traceId).toLowerCase(), spanId: String(spanIds[index] || "").toLowerCase(), attributes: attributesObject(attributes[index]) }))
    .filter((link) => link.traceId);
}

export async function readSpan(source, traceIdText, spanIdText, startNs, now = new Date()) {
  const context = await partContext(source, "traces");
  const traceId = normalizeId(traceIdText, "traceId");
  const spanId = normalizeId(spanIdText, "spanId");
  if (!/^\d{1,20}$/.test(String(startNs ?? ""))) throw new LimitError('"startNs" must be the start time of the span in nanoseconds.');
  const startMs = Number(BigInt(startNs) / 1000000n);
  const timeParams = timeRangeParams({ from: isoFromMs(startMs - 1000), to: isoFromMs(startMs + 1000) }, now);
  const traceCondition = idCondition(context, "traceId", "trace_id", traceId);
  const spanCondition = idCondition(context, "spanId", "span_id", spanId);

  const extras = [];
  for (const field of ["attributes", "resource", "eventNames", "eventAttributes", "linkTraceIds", "linkSpanIds", "linkAttributes", "linksJson"]) {
    if (context.has(field)) extras.push(`${context.expr(field)} AS ${quoteIdentifier(`span.${field}`)}`);
  }
  if (context.has("eventTimes")) {
    extras.push(
      `arrayMap(event_time -> toString(toUnixTimestamp64Nano(toDateTime64(event_time, 9))), ${context.expr("eventTimes")}) AS ${quoteIdentifier("span.eventTimes")}`,
    );
  }

  const sql = `SELECT ${spanSelect(context)}${extras.length ? `,\n  ${extras.join(",\n  ")}` : ""}
FROM ${context.from}
WHERE ${startTimeFilter(context)}
  AND ${traceCondition.sql}
  AND ${spanCondition.sql}
LIMIT 1`;
  const params = { ...timeParams, ...traceCondition.params, ...spanCondition.params };
  const [row] = await runOtelQuery(source.clusterId, sql, params);
  if (!row) throw new OtelRequestError("The span was not found.", 404);
  return {
    ...toSpan(row),
    attributes: attributesObject(row["span.attributes"]),
    resource: attributesObject(row["span.resource"]),
    events: spanEvents(row["span.eventTimes"], row["span.eventNames"], row["span.eventAttributes"]),
    links: spanLinks(row),
    sql: inlineParams(sql, params),
  };
}

// --- Service map ---------------------------------------------------------------

// The share of traces to read: 1 for all of them, less when the window has
// more spans than SERVICE_MAP_SPAN_LIMIT.
export function sampleRatio(spans) {
  return spans > SERVICE_MAP_SPAN_LIMIT ? SERVICE_MAP_SPAN_LIMIT / spans : 1;
}

export function sampleCondition(traceIdExpression, ratio) {
  if (ratio >= 1) return "";
  const kept = Math.max(1, Math.floor(ratio * 10000));
  return ` AND cityHash64(${traceIdExpression}) % 10000 < ${kept}`;
}

export async function readServiceMap(source, { range } = {}, now = new Date()) {
  const context = await partContext(source, "traces");
  if (context.builtIn?.id === "clickhouse-span-log") {
    throw new OtelRequestError("The ClickHouse span log has no service map, because all its spans come from ClickHouse.");
  }

  // The map joins each span to its parent. It reads at most the service map
  // window of App Config, at the end of the chosen range.
  const requested = timeRangeParams(range, now);
  const { fromMs, toMs } = rangeMs(requested);
  const windowMs = Math.min(toMs - fromMs, getOtelLimits().serviceMapWindowMinutes * 60000);
  let timeParams = timeRangeParams({ from: isoFromMs(toMs - windowMs), to: isoFromMs(toMs) }, now);
  const time = startTimeFilter(context);
  const countSql = `SELECT count() AS spans FROM ${context.from} WHERE ${time}`;

  let [countRow] = await runOtelQuery(source.clusterId, countSql, timeParams);
  // No spans at the end of the range, for example when the data stopped some
  // hours ago: the window then ends at the newest span of the range.
  let movedToNewestSpan = false;
  let newestSpan = null;
  const newestSql = `SELECT count() AS spans, toString(toUnixTimestamp64Milli(max(${context.expr("startTime")}))) AS newest
FROM ${context.from}
WHERE ${time}`;
  if (!Number(countRow?.spans) && windowMs < toMs - fromMs) {
    const [newestRow] = await runOtelQuery(source.clusterId, newestSql, requested);
    if (Number(newestRow?.spans)) {
      const newestMs = Number(newestRow.newest) + 1;
      timeParams = timeRangeParams({ from: isoFromMs(newestMs - windowMs), to: isoFromMs(newestMs) }, now);
      [countRow] = await runOtelQuery(source.clusterId, countSql, timeParams);
      movedToNewestSpan = true;
    }
  }
  // The range has no spans at all: give the time of the newest span in the
  // longest range of App Config, so the page can offer to show it.
  if (!Number(countRow?.spans)) {
    const longest = timeRangeParams({ from: isoFromMs(now.getTime() - getOtelLimits().maxRangeMinutes * 60000), to: now.toISOString() }, now);
    const [newestRow] = await runOtelQuery(source.clusterId, newestSql, longest);
    if (Number(newestRow?.spans)) newestSpan = isoFromMs(Number(newestRow.newest));
  }
  const ratio = sampleRatio(Number(countRow?.spans) || 0);
  const traceId = context.expr("traceId");
  const where = `${time}${sampleCondition(traceId, ratio)}`;
  const status = statusExpression(context);
  const service = context.expr("service");
  const parentSpanId = context.expr("parentSpanId");

  const edgesSql = `SELECT parent.map_service AS ${quoteIdentifier("map.source")},
  child.map_service AS ${quoteIdentifier("map.target")},
  count() AS calls,
  countIf(child.map_status = 'error') AS errors,
  quantile(0.95)(child.map_duration) AS p95
FROM (
  SELECT ${traceId} AS map_trace_id, ${context.expr("spanId")} AS map_span_id, ${service} AS map_service
  FROM ${context.from}
  WHERE ${where}
) AS parent
INNER JOIN (
  SELECT ${traceId} AS map_trace_id, ${parentSpanId} AS map_parent_span_id, ${service} AS map_service,
    ${status} AS map_status, ${context.expr("duration")} AS map_duration
  FROM ${context.from}
  WHERE ${where} AND ${parentSpanId} != ''
) AS child
ON parent.map_trace_id = child.map_trace_id AND parent.map_span_id = child.map_parent_span_id
WHERE parent.map_service != child.map_service
GROUP BY ${quoteIdentifier("map.source")}, ${quoteIdentifier("map.target")}
ORDER BY calls DESC
LIMIT 20000`;

  const nodesSql = `SELECT ${service} AS ${quoteIdentifier("map.service")},
  count() AS spans,
  countIf(${status} = 'error') AS errors,
  quantile(0.95)(${context.expr("duration")}) AS p95
FROM ${context.from}
WHERE ${where}
GROUP BY ${quoteIdentifier("map.service")}
ORDER BY spans DESC
LIMIT 20000`;

  const [edgeRows, nodeRows] = await Promise.all([
    runOtelQuery(source.clusterId, edgesSql, timeParams),
    runOtelQuery(source.clusterId, nodesSql, timeParams),
  ]);
  const scale = (value) => Math.round((Number(value) || 0) / ratio);
  return {
    window: { ...rangeOf(timeParams), minutes: windowMs / 60000, shortened: windowMs < toMs - fromMs, movedToNewestSpan, newestSpan },
    sampleRatio: ratio < 1 ? ratio : null,
    nodes: nodeRows.map((row) => ({
      service: row["map.service"],
      spans: scale(row.spans),
      errors: scale(row.errors),
      p95: Number(row.p95) || 0,
    })),
    edges: edgeRows.map((row) => ({
      source: row["map.source"],
      target: row["map.target"],
      calls: scale(row.calls),
      errors: scale(row.errors),
      p95: Number(row.p95) || 0,
    })),
    sql: { nodes: inlineParams(nodesSql, timeParams), edges: inlineParams(edgesSql, timeParams) },
  };
}

// --- The trace of a ClickHouse query --------------------------------------------

// ClickHouse gives the root span of each traced query the attribute
// clickhouse.query_id. Gives { traceId, startNs } or null.
export async function findQueryTrace(source, queryIdText, now = new Date()) {
  const context = await partContext(source, "traces");
  const queryId = text(queryIdText, "queryId");
  if (!queryId) throw new LimitError('"queryId" is required.');
  if (!context.has("attributes")) throw new OtelRequestError("The span log source has no span attributes.");
  const limits = getOtelLimits();
  const timeParams = timeRangeParams({ from: isoFromMs(now.getTime() - limits.maxRangeMinutes * 60000), to: now.toISOString() }, now);
  const value = attributeValue(context, "attributes", "clickhouse.query_id", "query_id_key");
  const sql = `SELECT ${context.expr("traceId")} AS ${quoteIdentifier("span.traceId")},
  toString(toUnixTimestamp64Nano(${context.expr("startTime")})) AS ${quoteIdentifier("span.startNs")}
FROM ${context.from}
WHERE ${startTimeFilter(context)} AND ${value.sql} = {query_id:String}
LIMIT 1`;
  const [row] = await runOtelQuery(source.clusterId, sql, { ...timeParams, ...value.params, query_id: queryId });
  return row ? { traceId: row["span.traceId"], startNs: row["span.startNs"] } : null;
}
