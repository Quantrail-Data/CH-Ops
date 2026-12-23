// SPDX-License-Identifier: Apache-2.0
// logs.js - the queries of the Logs page: the line list, the histogram by
// severity, the filter choices, one line, and one live tail refresh.
//
// Every query reads the table through its mapping (sourceContext.js), has a
// time filter, and sends user values as query parameters. Result columns get
// the prefix "log.", because ClickHouse lets an alias hide a table column of
// the same name in the whole query.

import { PARTS } from "./model.js";
import { isJsonType, quoteIdentifier, quoteString, timeFilter } from "./expressions.js";
import { attributeValue, idCondition, normalizeId, text } from "./filterParts.js";
import { flattenJson } from "./preview.js";
import { LimitError, getOtelLimits, rowLimit, timeRangeParams } from "./limits.js";
import { runOtelQuery } from "./clickhouse.js";
import { OtelRequestError, partContext } from "./sourceContext.js";
import { parseDistributedEngine } from "./storage.js";
import { claimTailRefresh, releaseTail } from "./liveTail.js";
import { redStepSeconds } from "./traces.js";
import { inlineParams } from "./sqlText.js";

export const SEVERITY_GROUPS = ["fatal", "error", "warn", "info", "debug", "trace", "unset"];
const MAX_ATTRIBUTE_FILTERS = 5;
// The list shows the start of a long body. The line details show all of it.
const LIST_BODY_CHARS = 2000;
const SERVICE_LIST_LIMIT = 2000;
const ATTRIBUTE_KEY_LIMIT = 300;
const ATTRIBUTE_SAMPLE_ROWS = 2000;
const INDEX_CACHE_MS = 5 * 60 * 1000;
// A live tail that was paused for longer than this starts again from this far back.
const TAIL_MAX_GAP_MS = 60 * 60 * 1000;
// Lines can arrive with a time a little after the clock of CHOps.
const TAIL_FUTURE_MS = 60 * 1000;

// --- Severity --------------------------------------------------------------------

// The severity group of a line. OpenTelemetry severity numbers come first
// (1-4 trace, 5-8 debug, 9-12 info, 13-16 warn, 17-20 error, 21-24 fatal),
// then the text, for sources that only write a text.
export function severityExpression(context) {
  const fromText = context.has("severityText")
    ? `multiIf(
    match(upper(${context.expr("severityText")}), '^(FATAL|CRIT|EMERG|ALERT|PANIC)'), 'fatal',
    match(upper(${context.expr("severityText")}), '^(ERR|SEVERE)'), 'error',
    match(upper(${context.expr("severityText")}), '^WARN'), 'warn',
    match(upper(${context.expr("severityText")}), '^(INFO|NOTICE)'), 'info',
    match(upper(${context.expr("severityText")}), '^DEBUG'), 'debug',
    match(upper(${context.expr("severityText")}), '^TRACE'), 'trace',
    'unset')`
    : "'unset'";
  if (!context.has("severityNumber")) return fromText;
  const number = context.expr("severityNumber");
  return `multiIf(${number} >= 21, 'fatal', ${number} >= 17, 'error', ${number} >= 13, 'warn', ${number} >= 9, 'info', ${number} >= 5, 'debug', ${number} >= 1, 'trace', ${fromText})`;
}

// --- Text search -------------------------------------------------------------------

const indexCache = new Map();

// The data-skipping index on the body column, or null. A Distributed table
// has its indexes on its local table.
async function bodyIndex(context, now = Date.now()) {
  const column = context.fields.body?.column;
  if (!column || context.fields.body.key !== undefined) return null;
  const { database, table } = context.mapping;
  const cacheKey = `${context.source.clusterId}\u0000${database}\u0000${table}\u0000${column}`;
  const cached = indexCache.get(cacheKey);
  if (cached && now - cached.readAt < INDEX_CACHE_MS) return cached.index;

  const readIndexes = (db, name) =>
    runOtelQuery(
      context.source.clusterId,
      "SELECT type, expr FROM system.data_skipping_indices WHERE database = {database:String} AND table = {table:String}",
      { database: db, table: name },
    );
  let indexes = await readIndexes(database, table);
  if (!indexes.length) {
    const [info] = await runOtelQuery(
      context.source.clusterId,
      "SELECT engine_full FROM system.tables WHERE database = {database:String} AND name = {table:String}",
      { database, table },
    );
    const local = parseDistributedEngine(info?.engine_full);
    if (local) indexes = await readIndexes(local.database, local.table);
  }
  const index = pickBodyIndex(indexes, column);
  indexCache.set(cacheKey, { index, readAt: now });
  return index;
}

// The index that a text search on the body can use: a token index (tokenbf_v1
// or text) or an n-gram index (ngrambf_v1) on lower(body).
export function pickBodyIndex(indexes, column) {
  const lowered = `lower(${column})`;
  for (const index of indexes) {
    const expr = String(index.expr).replace(/[`\s]/g, "");
    if (expr !== lowered) continue;
    if (/^(tokenbf_v1|text)/.test(index.type)) return "token";
    if (/^ngrambf_v1/.test(index.type)) return "ngram";
  }
  return null;
}

// The condition of a text search. It also says if it can use an index, so the
// page can tell the user that a search without an index reads more data.
export function bodyCondition(bodySql, term, index) {
  const lowerTerm = term.toLowerCase();
  const tokens = lowerTerm.match(/[a-z0-9]+/g) || [];
  // ClickHouse lower() changes only ASCII letters, and the index keeps other
  // letters inside its words. So a text with other letters does not use the index.
  const ascii = /^[\x20-\x7e]*$/.test(term);
  if (!ascii) index = null;
  if (index === "token" && tokens.length) {
    const params = { f_text: term };
    const parts = tokens.slice(0, 10).map((token, number) => {
      params[`f_token_${number}`] = token;
      return `hasToken(lower(${bodySql}), {f_token_${number}:String})`;
    });
    // hasToken finds whole words with the index; the second part keeps only the exact text.
    return { sql: `${parts.join(" AND ")} AND positionCaseInsensitive(${bodySql}, {f_text:String}) > 0`, params, usesIndex: true };
  }
  if (index === "ngram") {
    const pattern = `%${lowerTerm.replace(/[\\%_]/g, "\\$&")}%`;
    return { sql: `lower(${bodySql}) LIKE {f_like:String}`, params: { f_like: pattern }, usesIndex: true };
  }
  return { sql: `positionCaseInsensitive(${bodySql}, {f_text:String}) > 0`, params: { f_text: term }, usesIndex: false };
}

// --- Filters -------------------------------------------------------------------------

function logTimeFilter(context) {
  return timeFilter(context.fields[PARTS.logs.timeField], context.columns, context.timeBucket);
}

// The WHERE part for the filters of the Logs page. Gives { where, params, textUsesIndex }.
export async function logFilters(context, filters = {}) {
  const conditions = [logTimeFilter(context)];
  const params = {};
  const add = (sql, values = {}) => {
    conditions.push(sql);
    Object.assign(params, values);
  };
  let textUsesIndex = null;

  if (filters.service) {
    if (!context.has("service")) throw new LimitError("This source has no service.");
    add(`${context.expr("service")} = {f_service:String}`, { f_service: text(filters.service, "service") });
  }
  const severities = Array.isArray(filters.severities) ? filters.severities : [];
  if (severities.length) {
    if (severities.some((group) => !SEVERITY_GROUPS.includes(group))) {
      throw new LimitError(`"severities" must be some of ${SEVERITY_GROUPS.join(", ")}.`);
    }
    // An Array parameter goes to ClickHouse as an array literal: ['error','warn'].
    add(`${severityExpression(context)} IN {f_severities:Array(String)}`, { f_severities: `[${severities.map(quoteString).join(",")}]` });
  }
  if (filters.text) {
    const condition = bodyCondition(context.expr("body"), text(filters.text, "text"), await bodyIndex(context));
    add(condition.sql, condition.params);
    textUsesIndex = condition.usesIndex;
  }
  for (const [field, name] of [["traceId", "f_trace_id"], ["spanId", "f_span_id"]]) {
    if (!filters[field]) continue;
    if (!context.has(field)) throw new LimitError(`This source has no ${PARTS.logs.fields[field].label.toLowerCase()}.`);
    const condition = idCondition(context, field, name, normalizeId(filters[field], field));
    add(condition.sql, condition.params);
  }

  const attributes = Array.isArray(filters.attributes) ? filters.attributes : [];
  if (attributes.length > MAX_ATTRIBUTE_FILTERS) throw new LimitError(`Use at most ${MAX_ATTRIBUTE_FILTERS} attribute filters.`);
  attributes.forEach((filter, index) => {
    const field = filter.resource ? "resource" : "attributes";
    if (!context.has(field)) throw new LimitError(`This source has no ${PARTS.logs.fields[field].label.toLowerCase()}.`);
    const key = text(filter.key, "attribute key");
    if (!key) throw new LimitError("An attribute filter needs a key.");
    const value = attributeValue(context, field, key, `f_key_${index}`);
    add(`${value.sql} = {f_value_${index}:String}`, { ...value.params, [`f_value_${index}`]: text(filter.value, "attribute value") });
  });

  return { where: conditions.join("\n  AND "), params, textUsesIndex };
}

// --- Lines -----------------------------------------------------------------------------

// The fields of a line in the list. "key" tells two lines of the same time apart.
function lineSelect(context) {
  const optional = (field, fallback = "''") => (context.has(field) ? context.expr(field) : fallback);
  const body = context.expr("body");
  return [
    `toString(toUnixTimestamp64Nano(${context.expr("time")})) AS ${quoteIdentifier("log.timeNs")}`,
    `toString(cityHash64(${body})) AS ${quoteIdentifier("log.key")}`,
    `${optional("service")} AS ${quoteIdentifier("log.service")}`,
    `${optional("severityText")} AS ${quoteIdentifier("log.severityText")}`,
    `${severityExpression(context)} AS ${quoteIdentifier("log.severity")}`,
    `substring(${body}, 1, ${LIST_BODY_CHARS}) AS ${quoteIdentifier("log.body")}`,
    `length(${body}) > ${LIST_BODY_CHARS} AS ${quoteIdentifier("log.cut")}`,
    `${optional("traceId")} AS ${quoteIdentifier("log.traceId")}`,
    `${optional("spanId")} AS ${quoteIdentifier("log.spanId")}`,
  ].join(",\n  ");
}

function toLine(row) {
  return {
    timeNs: row["log.timeNs"],
    key: row["log.key"],
    service: row["log.service"] || "",
    severityText: row["log.severityText"] || "",
    severity: row["log.severity"] || "unset",
    body: row["log.body"] ?? "",
    cut: Boolean(Number(row["log.cut"])),
    traceId: row["log.traceId"] || "",
    spanId: row["log.spanId"] || "",
  };
}

function rangeMs(params) {
  const toMs = (value) => Date.parse(`${value.slice(0, 23).replace(" ", "T")}Z`);
  return { fromMs: toMs(params.otel_from), toMs: toMs(params.otel_to) };
}

function isoRange(params) {
  const { fromMs, toMs } = rangeMs(params);
  return { from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString() };
}

export async function searchLogs(source, { range, filters, limit } = {}, now = new Date()) {
  const context = await partContext(source, "logs");
  const timeParams = timeRangeParams(range, now);
  const filter = await logFilters(context, filters);
  const rows = rowLimit(limit);
  const sql = `SELECT ${lineSelect(context)}
FROM ${context.from}
WHERE ${filter.where}
ORDER BY ${context.expr("time")} DESC
LIMIT ${rows + 1}`;
  const params = { ...timeParams, ...filter.params };
  const result = await runOtelQuery(source.clusterId, sql, params);
  return {
    lines: result.slice(0, rows).map(toLine),
    truncated: result.length > rows,
    rowLimit: rows,
    textUsesIndex: filter.textUsesIndex,
    range: isoRange(timeParams),
    sql: inlineParams(sql, params),
  };
}

// --- Histogram ---------------------------------------------------------------------------

// One bar for each bucket from "from" to "to", with the count of each
// severity group. Buckets without lines are there too, with zero lines.
export function fillHistogram(rows, fromMs, toMs, stepSeconds) {
  const stepMs = stepSeconds * 1000;
  const counts = new Map();
  for (const row of rows) {
    const time = Number(row.bucket) * 1000;
    if (!counts.has(time)) counts.set(time, {});
    counts.get(time)[row.severity] = Number(row.lines) || 0;
  }
  const bars = [];
  for (let time = Math.floor(fromMs / stepMs) * stepMs; time < toMs; time += stepMs) {
    bars.push({ time, counts: counts.get(time) || {} });
  }
  return bars;
}

export async function readLogHistogram(source, { range, filters } = {}, now = new Date()) {
  const context = await partContext(source, "logs");
  const timeParams = timeRangeParams(range, now);
  const { fromMs, toMs } = rangeMs(timeParams);
  const step = redStepSeconds(fromMs, toMs);
  const filter = await logFilters(context, filters);
  const sql = `SELECT toUInt32(toUnixTimestamp(toStartOfInterval(${context.expr("time")}, INTERVAL ${step} SECOND))) AS bucket,
  ${severityExpression(context)} AS severity,
  count() AS lines
FROM ${context.from}
WHERE ${filter.where}
GROUP BY bucket, severity
ORDER BY bucket`;
  const params = { ...timeParams, ...filter.params };
  const rows = await runOtelQuery(source.clusterId, sql, params);
  const bars = fillHistogram(rows, fromMs, toMs, step);
  return {
    stepSeconds: step,
    bars,
    total: rows.reduce((sum, row) => sum + (Number(row.lines) || 0), 0),
    textUsesIndex: filter.textUsesIndex,
    range: isoRange(timeParams),
    sql: inlineParams(sql, params),
  };
}

// --- Filter choices -----------------------------------------------------------------------

export async function readLogFacets(source, { range } = {}, now = new Date()) {
  const context = await partContext(source, "logs");
  const timeParams = timeRangeParams(range, now);
  const time = logTimeFilter(context);
  const queries = {};
  if (context.has("service")) {
    queries.services = `SELECT ${context.expr("service")} AS ${quoteIdentifier("log.service")}, count() AS lines
FROM ${context.from}
WHERE ${time}
GROUP BY ${quoteIdentifier("log.service")}
ORDER BY lines DESC
LIMIT ${SERVICE_LIST_LIMIT}`;
  }
  for (const field of ["attributes", "resource"]) {
    if (!context.has(field)) continue;
    const spec = context.fields[field];
    const json = spec.column && spec.key === undefined && isJsonType(context.columns.get(spec.column));
    const value = json ? quoteIdentifier(spec.column) : context.expr(field);
    queries[field] = `SELECT arrayJoin(${json ? "JSONAllPaths(sample_value)" : "mapKeys(sample_value)"}) AS ${quoteIdentifier("log.key")}, count() AS uses
FROM (SELECT ${value} AS sample_value FROM ${context.from} WHERE ${time} LIMIT ${ATTRIBUTE_SAMPLE_ROWS})
GROUP BY ${quoteIdentifier("log.key")}
ORDER BY uses DESC
LIMIT ${ATTRIBUTE_KEY_LIMIT}`;
  }
  const names = Object.keys(queries);
  const results = await Promise.all(names.map((name) => runOtelQuery(source.clusterId, queries[name], timeParams)));
  const rowsOf = (name) => results[names.indexOf(name)] || [];
  return {
    services: rowsOf("services").map((row) => ({ service: row["log.service"], lines: Number(row.lines) || 0 })),
    attributeKeys: rowsOf("attributes").map((row) => row["log.key"]),
    resourceKeys: rowsOf("resource").map((row) => row["log.key"]),
    has: {
      service: context.has("service"),
      severity: context.has("severityText") || context.has("severityNumber"),
      traceId: context.has("traceId"),
      attributes: context.has("attributes"),
      resource: context.has("resource"),
    },
    range: isoRange(timeParams),
  };
}

// --- One line -------------------------------------------------------------------------------

function attributesObject(value) {
  if (value === null || value === undefined || value === "") return {};
  if (typeof value === "string") return flattenJson(value);
  return value;
}

function timeNsOf(value, name) {
  const textValue = String(value ?? "");
  if (!/^\d{1,20}$/.test(textValue)) throw new LimitError(`"${name}" must be a time in nanoseconds.`);
  return textValue;
}

// All data of one line, found by its time and the hash of its body.
export async function readLogLine(source, { timeNs, key } = {}, now = new Date()) {
  const context = await partContext(source, "logs");
  const ns = timeNsOf(timeNs, "timeNs");
  if (!/^\d{1,20}$/.test(String(key ?? ""))) throw new LimitError('"key" must be the key of a line.');
  const ms = Number(BigInt(ns) / 1000000n);
  const timeParams = timeRangeParams({ from: new Date(ms - 1000).toISOString(), to: new Date(ms + 1000).toISOString() }, now);
  const extras = ["attributes", "resource"]
    .filter((field) => context.has(field))
    .map((field) => `${context.expr(field)} AS ${quoteIdentifier(`log.${field}`)}`);
  const sql = `SELECT ${lineSelect(context)},
  ${context.expr("body")} AS ${quoteIdentifier("log.fullBody")}${extras.length ? `,\n  ${extras.join(",\n  ")}` : ""}
FROM ${context.from}
WHERE ${logTimeFilter(context)}
  AND toUnixTimestamp64Nano(${context.expr("time")}) = {line_ns:Int64}
  AND cityHash64(${context.expr("body")}) = {line_key:UInt64}
LIMIT 1`;
  const params = { ...timeParams, line_ns: ns, line_key: key };
  const [row] = await runOtelQuery(source.clusterId, sql, params);
  if (!row) throw new OtelRequestError("The log line was not found.", 404);
  return {
    ...toLine(row),
    body: row["log.fullBody"] ?? "",
    cut: false,
    attributes: attributesObject(row["log.attributes"]),
    resource: attributesObject(row["log.resource"]),
    sql: inlineParams(sql, params),
  };
}

// --- Live tail ------------------------------------------------------------------------------

// Removes the lines that the browser has already: the lines at the time of
// its newest line, with the same key. Gives the new lines, newest first.
export function newTailLines(rows, afterNs, afterKeys) {
  const known = new Set(afterKeys);
  return rows.filter((row) => !(row.timeNs === afterNs && known.has(row.key)));
}

// One refresh of a live tail: the lines from the time of the newest line that
// the browser has, and later. The condition is ">=", so no line with that same
// time is missed; newTailLines() removes the ones the browser has.
export async function tailLogs(source, { tailId, filters, afterNs, afterKeys = [] } = {}, now = new Date()) {
  const limits = getOtelLimits();
  claimTailRefresh(source.clusterId, tailId, { maxTails: limits.liveTailsPerCluster, minIntervalSeconds: limits.liveTailMinIntervalSeconds }, now.getTime());

  const context = await partContext(source, "logs");
  const keys = (Array.isArray(afterKeys) ? afterKeys : []).slice(0, 1000).map(String);
  let fromNs = afterNs ? BigInt(timeNsOf(afterNs, "afterNs")) : BigInt(now.getTime() - 60 * 1000) * 1000000n;
  // After a long pause, start again from TAIL_MAX_GAP_MS back.
  let skipped = false;
  const oldest = BigInt(now.getTime() - TAIL_MAX_GAP_MS) * 1000000n;
  if (fromNs < oldest) {
    fromNs = oldest;
    skipped = true;
  }
  const fromMs = Number(fromNs / 1000000n);
  const timeParams = timeRangeParams({ from: new Date(fromMs).toISOString(), to: new Date(now.getTime() + TAIL_FUTURE_MS).toISOString() }, now);
  const filter = await logFilters(context, filters);
  const sql = `SELECT ${lineSelect(context)}
FROM ${context.from}
WHERE ${filter.where}
  AND toUnixTimestamp64Nano(${context.expr("time")}) >= {after_ns:Int64}
ORDER BY ${context.expr("time")} DESC
LIMIT ${limits.liveTailLines + keys.length + 1}`;
  const params = { ...timeParams, ...filter.params, after_ns: fromNs.toString() };
  const rows = (await runOtelQuery(source.clusterId, sql, params)).map(toLine);
  const lines = newTailLines(rows, fromNs.toString(), keys);
  return {
    lines: lines.slice(0, limits.liveTailLines),
    // More new lines than one refresh can show: the oldest of them are left out.
    tooMany: lines.length > limits.liveTailLines,
    skipped,
    textUsesIndex: filter.textUsesIndex,
  };
}

export function stopTail(source, tailId) {
  releaseTail(source.clusterId, String(tailId ?? ""));
}
