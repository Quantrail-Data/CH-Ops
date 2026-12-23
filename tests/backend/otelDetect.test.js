// SPDX-License-Identifier: Apache-2.0
// otelDetect.test.js - Unit tests for detection, validation and the preview of
// OTel mappings (src/backend/otel: detect.js, validate.js, preview.js).
//
// The tables below have the columns of the real schemas (the exporter
// templates of opentelemetry-collector-contrib, the SigNoz migrations, and
// system.opentelemetry_span_log), so every built-in mapping is checked
// against the schema it is for.

import { describe, expect, it } from "bun:test";
import {
  groupColumns,
  suggestMappings,
  tableListSql,
  findChangedFields,
  columnTypesOf,
} from "../../src/backend/otel/detect.js";
import { findMappingProblems } from "../../src/backend/otel/validate.js";
import { previewSql, previewByField, flattenJson, guessTimeUnit } from "../../src/backend/otel/preview.js";
import { BUILT_IN_MAPPINGS } from "../../src/backend/otel/mappings/index.js";
import { PARTS } from "../../src/backend/otel/model.js";

function table(database, name, engine, columnText) {
  const columns = new Map(columnText.trim().split("\n").map((line) => {
    const [column, ...type] = line.trim().split(" ");
    return [column, type.join(" ")];
  }));
  return { database, table: name, engine, columns };
}

const METRIC_COMMON = `
ResourceAttributes Map(LowCardinality(String), String)
ServiceName LowCardinality(String)
MetricName LowCardinality(String)
MetricDescription String
MetricUnit String
Attributes Map(LowCardinality(String), String)
StartTimeUnix DateTime
TimeUnix DateTime`;

const TABLES = [
  table("otel", "otel_traces", "MergeTree", `
Timestamp DateTime64(9)
TraceId String
SpanId String
ParentSpanId String
SpanName LowCardinality(String)
SpanKind LowCardinality(String)
ServiceName LowCardinality(String)
ResourceAttributes Map(LowCardinality(String), String)
SpanAttributes Map(LowCardinality(String), String)
Duration UInt64
StatusCode LowCardinality(String)
StatusMessage String`),
  table("otel", "otel_logs", "MergeTree", `
Timestamp DateTime64(9)
TraceId String
SpanId String
SeverityText LowCardinality(String)
SeverityNumber UInt8
ServiceName LowCardinality(String)
Body String
ResourceAttributes Map(LowCardinality(String), String)
LogAttributes Map(LowCardinality(String), String)`),
  table("otel", "otel_metrics_gauge", "MergeTree", `${METRIC_COMMON}
Value Float64`),
  table("otel", "otel_metrics_sum", "MergeTree", `${METRIC_COMMON}
Value Float64
AggregationTemporality Int32
IsMonotonic Bool`),
  table("otel", "otel_metrics_histogram", "MergeTree", `${METRIC_COMMON}
Count UInt64
Sum Float64
BucketCounts Array(UInt64)
ExplicitBounds Array(Float64)
AggregationTemporality Int32`),
  table("signoz_traces", "signoz_index_v3", "MergeTree", SIGNOZ_SPAN_COLUMNS()),
  table("signoz_traces", "distributed_signoz_index_v3", "Distributed", SIGNOZ_SPAN_COLUMNS()),
  table("signoz_logs", "distributed_logs_v2", "Distributed", `
ts_bucket_start UInt64
timestamp UInt64
trace_id String
span_id String
severity_text LowCardinality(String)
severity_number UInt8
body String
attributes_string Map(LowCardinality(String), String)
attributes_number Map(LowCardinality(String), Float64)
attributes_bool Map(LowCardinality(String), Bool)
resources_string Map(LowCardinality(String), String)`),
  table("signoz_metrics", "distributed_samples_v4", "Distributed", `
env LowCardinality(String)
temporality LowCardinality(String)
metric_name LowCardinality(String)
fingerprint UInt64
unix_milli Int64
value Float64`),
  table("system", "opentelemetry_span_log", "SystemOpenTelemetrySpanLog", `
hostname LowCardinality(String)
trace_id UUID
span_id UInt64
parent_span_id UInt64
operation_name LowCardinality(String)
kind Enum8('INTERNAL' = 0, 'SERVER' = 1, 'CLIENT' = 2, 'PRODUCER' = 3, 'CONSUMER' = 4)
start_time_us UInt64
finish_time_us UInt64
status_code Enum8('UNSET' = 0, 'OK' = 1, 'ERROR' = 2)
status_message LowCardinality(String)
attribute Map(LowCardinality(String), String)`),
];

function SIGNOZ_SPAN_COLUMNS() {
  return `
ts_bucket_start UInt64
timestamp DateTime64(9)
trace_id FixedString(32)
span_id String
parent_span_id String
name LowCardinality(String)
kind_string String
duration_nano UInt64
status_message String
status_code_string String
attributes_string Map(LowCardinality(String), String)
attributes_number Map(LowCardinality(String), Float64)
attributes_bool Map(LowCardinality(String), Bool)
resources_string Map(LowCardinality(String), String)
resource JSON(max_dynamic_paths = 100)
resource_string_service$$name LowCardinality(String)`;
}

function findTable(database, name) {
  return TABLES.find((item) => item.database === database && item.table === name);
}

describe("suggestMappings", () => {
  const suggestions = suggestMappings(TABLES);
  const byTable = (database, name) => suggestions.filter((item) => item.database === database && item.table === name);

  it("finds exactly one complete mapping for each OTel table", () => {
    const found = suggestions.map((item) => `${item.mappingId} ${item.database}.${item.table}`).sort();
    expect(found).toEqual([
      "clickhouse-span-log system.opentelemetry_span_log",
      "otel-exporter-logs otel.otel_logs",
      "otel-exporter-metrics-gauge otel.otel_metrics_gauge",
      "otel-exporter-metrics-histogram otel.otel_metrics_histogram",
      "otel-exporter-metrics-sum otel.otel_metrics_sum",
      "otel-exporter-traces otel.otel_traces",
      "signoz-logs-v2 signoz_logs.distributed_logs_v2",
      "signoz-metrics-v4 signoz_metrics.distributed_samples_v4",
      "signoz-traces-v3 signoz_traces.distributed_signoz_index_v3",
    ]);
    expect(suggestions.every((item) => item.complete)).toBe(true);
  });

  it("does not suggest the gauge mapping for the sum table", () => {
    expect(byTable("otel", "otel_metrics_sum").map((item) => item.mappingId)).toEqual(["otel-exporter-metrics-sum"]);
  });

  it("suggests the SigNoz Distributed table, not its local table", () => {
    expect(byTable("signoz_traces", "signoz_index_v3")).toEqual([]);
  });

  it("uses the JSON resource of SigNoz when it exists, and the old map when not", () => {
    expect(byTable("signoz_traces", "distributed_signoz_index_v3")[0].fields.resource).toEqual({ column: "resource" });
    expect(byTable("signoz_logs", "distributed_logs_v2")[0].fields.resource).toEqual({ column: "resources_string" });
    expect(byTable("signoz_logs", "distributed_logs_v2")[0].fields.service).toEqual({ column: "resources_string", key: "service.name" });
  });

  it("uses the host name as the service of the span log", () => {
    expect(byTable("system", "opentelemetry_span_log")[0].fields.service).toEqual({ column: "hostname" });
  });
});

describe("built-in mappings", () => {
  it("each one passes validation on the schema it is for", () => {
    for (const suggestion of suggestMappings(TABLES)) {
      const { columns } = findTable(suggestion.database, suggestion.table);
      expect({ id: suggestion.mappingId, problems: findMappingProblems(suggestion.part, suggestion.fields, columns) })
        .toEqual({ id: suggestion.mappingId, problems: [] });
    }
  });

  it("each one has a unique id, a known part, and only fields of that part", () => {
    expect(new Set(BUILT_IN_MAPPINGS.map((mapping) => mapping.id)).size).toBe(BUILT_IN_MAPPINGS.length);
    for (const mapping of BUILT_IN_MAPPINGS) {
      expect(PARTS[mapping.part]).toBeDefined();
      for (const field of Object.keys(mapping.fields)) expect(PARTS[mapping.part].fields[field]).toBeDefined();
    }
  });
});

describe("findMappingProblems", () => {
  const { columns } = findTable("otel", "otel_traces");
  const valid = suggestMappings(TABLES).find((item) => item.mappingId === "otel-exporter-traces").fields;

  it("refuses unknown fields, unknown shapes and missing columns", () => {
    const fields = { ...valid, colour: { column: "TraceId" }, name: { column: "SpanName", sql: "1" }, kind: { column: "Nope" } };
    const messages = findMappingProblems("traces", fields, columns).map((problem) => `${problem.field}: ${problem.message}`);
    expect(messages).toEqual([
      "name: The field has a shape that CHOps does not know.",
      'kind: The table has no column "Nope".',
      'colour: "colour" is not a field of Traces.',
    ]);
  });

  it("asks for a unit when a time is stored as a number", () => {
    const { columns: logColumns } = findTable("signoz_logs", "distributed_logs_v2");
    const fields = { time: { column: "timestamp", unit: "auto" }, body: { column: "body" } };
    expect(findMappingProblems("logs", fields, logColumns)).toEqual([
      { field: "time", message: "This column stores time as a number. Choose its unit." },
    ]);
  });

  it("refuses an unknown unit and a missing required field", () => {
    const fields = { ...valid, duration: { column: "Duration", unit: "days" } };
    delete fields.service;
    const messages = findMappingProblems("traces", fields, columns).map((problem) => problem.message);
    expect(messages).toContain("The unit must be one of: auto, ns, us, ms, s.");
    expect(messages).toContain("Service is required.");
  });

  it("refuses an unknown part", () => {
    expect(findMappingProblems("profiles", valid, columns)[0].message).toBe("Unknown part: profiles.");
  });
});

describe("schema change watch", () => {
  const { columns } = findTable("otel", "otel_traces");
  const fields = { traceId: { column: "TraceId" }, duration: { column: "Duration", unit: "ns" } };
  const saved = columnTypesOf(fields, columns);

  it("saves the type of each column that the mapping reads", () => {
    expect(saved).toEqual({ TraceId: "String", Duration: "UInt64" });
  });

  it("finds a removed or changed column, but ignores a new column", () => {
    const now = new Map(columns);
    now.set("EventName", "String");
    expect(findChangedFields(fields, saved, now)).toEqual([]);
    now.set("Duration", "Int64");
    now.delete("TraceId");
    expect(findChangedFields(fields, saved, now)).toEqual(["traceId", "duration"]);
  });
});

describe("tableListSql and groupColumns", () => {
  it("reads only tables with a detection column, and the span log of system", () => {
    const sql = tableListSql();
    expect(sql).toContain("'TraceId'");
    expect(sql).toContain("c.table = 'opentelemetry_span_log'");
  });

  it("groups column rows by table", () => {
    const tables = groupColumns([
      { database: "otel", table: "t", engine: "MergeTree", name: "a", type: "String" },
      { database: "otel", table: "t", engine: "MergeTree", name: "b", type: "UInt64" },
    ]);
    expect(tables).toEqual([{ database: "otel", table: "t", engine: "MergeTree", columns: new Map([["a", "String"], ["b", "UInt64"]]) }]);
  });
});

describe("preview", () => {
  const { columns } = findTable("signoz_traces", "distributed_signoz_index_v3");
  const fields = { name: { column: "name" }, resource: { column: "resource" }, startTime: { column: "timestamp" } };

  it("names result columns raw.<field> and value.<field>, so a field never hides a column", () => {
    const sql = previewSql({ part: "traces", from: "`signoz_traces`.`t`", fields, columns, rawOnly: { duration: { column: "duration_nano" } } });
    expect(sql).toContain("toString(`resource`) AS `value.resource`");
    expect(sql).toContain("toString(`duration_nano`) AS `raw.duration`");
    expect(sql).not.toContain("AS `value.duration`");
    expect(sql).toContain("WHERE `timestamp` >= {otel_from:DateTime64(9, 'UTC')}");
    expect(sql.endsWith("LIMIT 3")).toBe(true);
  });

  it("gives each field its raw and converted values, with JSON attributes flattened", () => {
    const rows = [{ "raw.name": "op", "value.name": "op", "raw.resource": "{}", "value.resource": '{"service":{"name":"a"}}' }];
    const result = previewByField("traces", { name: fields.name, resource: fields.resource }, {}, columns, rows);
    expect(result).toEqual([
      { field: "name", raw: ["op"], value: ["op"] },
      { field: "resource", raw: ["{}"], value: [{ "service.name": "a" }] },
    ]);
  });

  it("flattens nested JSON and survives text that is not JSON", () => {
    expect(flattenJson('{"a":{"b":1,"c":"x"},"d":[1,2]}')).toEqual({ "a.b": "1", "a.c": "x", d: "[1,2]" });
    expect(flattenJson("not json")).toEqual({});
  });

  it("guesses the unit of a time stored as a number", () => {
    expect(guessTimeUnit("1795954211297009798")).toBe("ns");
    expect(guessTimeUnit(1795954824000000)).toBe("us");
    expect(guessTimeUnit(1795954200000)).toBe("ms");
    expect(guessTimeUnit(1795954200)).toBe("s");
    expect(guessTimeUnit(42)).toBeNull();
    expect(guessTimeUnit(undefined)).toBeNull();
  });
});
