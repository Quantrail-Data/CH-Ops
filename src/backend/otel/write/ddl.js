// SPDX-License-Identifier: Apache-2.0
// ddl.js - the CREATE statements of "Create OTel tables".
//
// The tables come from the templates of the ClickHouse exporter (folder
// templates/), so they fit the built-in mappings of CHOps. On a cluster, each
// table is a Replicated table with "_local" at the end of its name, plus a
// Distributed table with the normal name. The collector writes to the
// Distributed table, and CHOps reads it.

import { quoteIdentifier, quoteString } from "../expressions.js";
import { LimitError } from "../limits.js";
import tracesTable from "./templates/v0.166.0/traces_table.sql" with { type: "text" };
import traceIdTable from "./templates/v0.166.0/traces_id_ts_lookup_table.sql" with { type: "text" };
import traceIdView from "./templates/v0.166.0/traces_id_ts_lookup_mv.sql" with { type: "text" };
import logsTable from "./templates/v0.166.0/logs_table.sql" with { type: "text" };
import gaugeTable from "./templates/v0.166.0/metrics_gauge_table.sql" with { type: "text" };
import sumTable from "./templates/v0.166.0/metrics_sum_table.sql" with { type: "text" };
import histogramTable from "./templates/v0.166.0/metrics_histogram_table.sql" with { type: "text" };
import expHistogramTable from "./templates/v0.166.0/metrics_exp_histogram_table.sql" with { type: "text" };
import summaryTable from "./templates/v0.166.0/metrics_summary_table.sql" with { type: "text" };

export const EXPORTER_VERSION = "v0.166.0";
export const SIGNALS = ["traces", "logs", "metrics"];

// The exporter uses text indexes from ClickHouse 26.2.
const FULL_TEXT_SEARCH_VERSION = [26, 2];

// The metric tables: the type and the end of the table name. The names are
// the names that the exporter uses by default.
export const METRIC_TABLES = [
  { type: "gauge", suffix: "_gauge", template: gaugeTable },
  { type: "sum", suffix: "_sum", template: sumTable },
  { type: "histogram", suffix: "_histogram", template: histogramTable },
  { type: "exponential_histogram", suffix: "_exponential_histogram", template: expHistogramTable },
  { type: "summary", suffix: "_summary", template: summaryTable },
];

export const DEFAULT_OPTIONS = {
  database: "otel",
  cluster: "",
  signals: ["traces", "logs", "metrics"],
  names: { traces: "otel_traces", logs: "otel_logs", metrics: "otel_metrics" },
  ttlDays: { traces: 7, logs: 7, metrics: 30 },
};

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const CLUSTER_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

export function supportsFullTextSearch(version) {
  const [major, minor] = String(version || "").split(".").map(Number);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return false;
  const [needMajor, needMinor] = FULL_TEXT_SEARCH_VERSION;
  return major > needMajor || (major === needMajor && minor >= needMinor);
}

// --- Templates ---------------------------------------------------------------------------

// Fills a template of the Go "text/template" kind, with only the parts that
// the exporter templates use: {{.Name}}, {{ident .Name}}, {{if .Name}},
// {{else}} and {{end}}. "{{-" removes the spaces and line breaks before it.
export function fillGoTemplate(text, data) {
  let result = text.replace(/\s*\{\{-\s*/g, "{{");
  const ifBlock = /\{\{if \.(\w+)\}\}([\s\S]*?)(?:\{\{else\}\}([\s\S]*?))?\{\{end\}\}/;
  while (ifBlock.test(result)) {
    result = result.replace(ifBlock, (match, name, whenTrue, whenFalse = "") => (data[name] ? whenTrue : whenFalse));
  }
  return result
    .replace(/\{\{ident \.(\w+)\}\}/g, (match, name) => quoteIdentifier(String(data[name])))
    .replace(/\{\{\.(\w+)\}\}/g, (match, name) => String(data[name] ?? ""));
}

// Fills a metric template. They use Go's fmt.Sprintf with five "%s": the
// database, the table, the ON CLUSTER text, the engine and the TTL.
export function fillMetricTemplate(text, values) {
  let index = 0;
  return text.replace(/%s/g, () => values[index++] ?? "");
}

function ttlClause(days, timeExpression) {
  return days > 0 ? `TTL ${timeExpression} + toIntervalDay(${days})` : "";
}

// --- Options -----------------------------------------------------------------------------

function checkName(value, what) {
  const text = String(value ?? "").trim();
  if (!NAME.test(text)) throw new LimitError(`${what} must start with a letter or "_" and have only letters, digits and "_".`);
  return text;
}

function checkDays(value, signal) {
  const number = Number(value ?? 0);
  if (!Number.isInteger(number) || number < 0 || number > 3650) throw new LimitError(`The TTL of ${signal} must be a number of days from 0 to 3650.`);
  return number;
}

export function checkTableOptions(options = {}) {
  const signals = (options.signals || []).filter((signal) => SIGNALS.includes(signal));
  if (!signals.length) throw new LimitError("Choose at least one signal.");
  const cluster = String(options.cluster ?? "").trim();
  if (cluster && !CLUSTER_NAME.test(cluster)) throw new LimitError("The cluster name has characters that are not allowed.");
  const names = {};
  const ttlDays = {};
  for (const signal of signals) {
    names[signal] = checkName(options.names?.[signal] ?? DEFAULT_OPTIONS.names[signal], `The table name of ${signal}`);
    ttlDays[signal] = checkDays(options.ttlDays?.[signal] ?? DEFAULT_OPTIONS.ttlDays[signal], signal);
  }
  return { database: checkName(options.database ?? DEFAULT_OPTIONS.database, "The database name"), cluster, signals, names, ttlDays };
}

// The names of the tables that the collector writes to, and that the source
// reads.
export function tableNames(options) {
  const result = {};
  if (options.names.traces) result.traces = options.names.traces;
  if (options.names.logs) result.logs = options.names.logs;
  if (options.names.metrics) {
    result.metrics = Object.fromEntries(METRIC_TABLES.map((item) => [item.type, `${options.names.metrics}${item.suffix}`]));
  }
  return result;
}

// --- Statements --------------------------------------------------------------------------

// The statements, in the order they must run. Each is { name, sql }.
// "fullTextSearch" is true when the server has text indexes (26.2 and up).
export function createStatements(rawOptions, { fullTextSearch = false } = {}) {
  const options = checkTableOptions(rawOptions);
  const { database, cluster } = options;
  const onCluster = cluster ? `ON CLUSTER ${quoteIdentifier(cluster)}` : "";
  // On a cluster, the table that holds the data has "_local" at the end.
  const dataTable = (name) => (cluster ? `${name}_local` : name);
  const engine = (kind = "MergeTree") => (cluster ? `Replicated${kind}()` : `${kind}()`);
  const statements = [{ name: `database ${database}`, sql: `CREATE DATABASE IF NOT EXISTS ${quoteIdentifier(database)} ${onCluster}`.trim() }];

  // The Distributed table in front of a local table, on a cluster.
  const distributed = (name, shardKey) => {
    if (!cluster) return;
    statements.push({
      name: `${name} (Distributed)`,
      sql: `CREATE TABLE IF NOT EXISTS ${quoteIdentifier(database)}.${quoteIdentifier(name)} ${onCluster}
AS ${quoteIdentifier(database)}.${quoteIdentifier(dataTable(name))}
ENGINE = Distributed(${quoteString(cluster)}, ${quoteString(database)}, ${quoteString(dataTable(name))}, ${shardKey})`,
    });
  };

  if (options.signals.includes("traces")) {
    const name = options.names.traces;
    const ttl = options.ttlDays.traces;
    statements.push({
      name: dataTable(name),
      sql: fillGoTemplate(tracesTable, { Database: database, TableName: dataTable(name), ClusterString: onCluster, Engine: engine(), TTL: ttlClause(ttl, "toDateTime(Timestamp)"), HasFullTextSearch: fullTextSearch }),
    });
    // The spans of one trace stay on one shard, so the lookup table is right.
    distributed(name, "cityHash64(TraceId)");
    const lookup = `${name}_trace_id_ts`;
    statements.push({
      name: dataTable(lookup),
      sql: fillGoTemplate(traceIdTable, { Database: database, TableName: dataTable(lookup), ClusterString: onCluster, Engine: engine("AggregatingMergeTree"), TTL: ttlClause(ttl, "toDateTime(Start)"), AggregatingEngine: true }),
    });
    distributed(lookup, "cityHash64(TraceId)");
    statements.push({
      name: `${lookup}_mv`,
      sql: fillGoTemplate(traceIdView, { Database: database, ViewName: `${lookup}_mv`, TableName: dataTable(lookup), SourceTableName: dataTable(name), ClusterString: onCluster }),
    });
  }

  if (options.signals.includes("logs")) {
    const name = options.names.logs;
    statements.push({
      name: dataTable(name),
      sql: fillGoTemplate(logsTable, { Database: database, TableName: dataTable(name), ClusterString: onCluster, Engine: engine(), TTL: ttlClause(options.ttlDays.logs, "toDateTime(Timestamp)"), HasFullTextSearch: fullTextSearch }),
    });
    distributed(name, "rand()");
  }

  if (options.signals.includes("metrics")) {
    for (const item of METRIC_TABLES) {
      const name = `${options.names.metrics}${item.suffix}`;
      statements.push({
        name: dataTable(name),
        sql: fillMetricTemplate(item.template, [database, dataTable(name), onCluster, engine(), ttlClause(options.ttlDays.metrics, "toDateTime(TimeUnix)")]),
      });
      distributed(name, "rand()");
    }
  }
  return { options, statements, tables: tableNames(options) };
}

// The skip indexes of the exporter table for a part of a source, as
// { name, expression, type, granularity }. "Add index" on the Storage page
// offers the ones that the table does not have.
export function exporterIndexes(part, { fullTextSearch = false } = {}) {
  const sql =
    part === "traces"
      ? fillGoTemplate(tracesTable, { HasFullTextSearch: fullTextSearch, Database: "d", TableName: "t" })
      : part === "logs"
        ? fillGoTemplate(logsTable, { HasFullTextSearch: fullTextSearch, Database: "d", TableName: "t" })
        : part.startsWith("metrics")
          ? gaugeTable
          : "";
  const indexes = [];
  for (const line of sql.split("\n")) {
    const match = /^\s*INDEX\s+(\w+)\s+(.+?)\s+TYPE\s+(.+?)(?:\s+GRANULARITY\s+(\d+))?\s*,?\s*$/.exec(line);
    if (match) indexes.push({ name: match[1], expression: match[2], type: match[3], granularity: match[4] ? Number(match[4]) : null });
  }
  return indexes;
}
