// SPDX-License-Identifier: Apache-2.0
// otelSignalCharts.test.js - Unit tests for the charts of spans and log lines
// (otel/signalCharts.js), span links (otel/traces.js) and the fields that a
// newer built-in mapping adds to older sources (otel/sourceContext.js).

import { beforeEach, describe, expect, it, mock } from "bun:test";

const queries = [];
let answer = () => [];

mock.module("../../src/backend/otel/clickhouse.js", () => ({
  runOtelQuery: async (clusterId, sql, params = {}) => {
    queries.push({ sql, params });
    return answer(sql, params);
  },
  tableReference: (source, mapping) => `\`${mapping.database}\`.\`${mapping.table}\``,
}));

const TRACE_COLUMNS = new Map([
  ["Timestamp", "DateTime64(9)"],
  ["TraceId", "String"],
  ["SpanId", "String"],
  ["ParentSpanId", "String"],
  ["SpanName", "LowCardinality(String)"],
  ["SpanKind", "LowCardinality(String)"],
  ["ServiceName", "LowCardinality(String)"],
  ["Duration", "UInt64"],
  ["StatusCode", "LowCardinality(String)"],
  ["SpanAttributes", "Map(LowCardinality(String), String)"],
  ["ResourceAttributes", "Map(LowCardinality(String), String)"],
  ["Links.TraceId", "Array(String)"],
  ["Links.SpanId", "Array(String)"],
  ["Links.Attributes", "Array(Map(LowCardinality(String), String))"],
]);
const LOG_COLUMNS = new Map([
  ["Timestamp", "DateTime64(9)"],
  ["Body", "String"],
  ["ServiceName", "LowCardinality(String)"],
  ["SeverityText", "LowCardinality(String)"],
  ["SeverityNumber", "UInt8"],
  ["LogAttributes", "Map(LowCardinality(String), String)"],
]);

mock.module("../../src/backend/otel/sources.js", () => ({
  readColumns: async (clusterId, database, table) => (table === "otel_traces" ? TRACE_COLUMNS : table === "otel_logs" ? LOG_COLUMNS : new Map()),
}));

const charts = await import("../../src/backend/otel/signalCharts.js");
const traces = await import("../../src/backend/otel/traces.js");
const { forgetCachedColumns, newBuiltInFields, partContext } = await import("../../src/backend/otel/sourceContext.js");
const { findBuiltInMapping } = await import("../../src/backend/otel/mappings/index.js");

// A source saved before span links existed: mapping version 1, no link fields.
const SOURCE = {
  id: 1,
  name: "Exporter",
  clusterId: "c1",
  queryMode: "direct",
  mappings: [
    {
      part: "traces",
      baseMappingId: "otel-exporter-traces",
      baseMappingVersion: 1,
      database: "otel",
      table: "otel_traces",
      fields: {
        traceId: { column: "TraceId" },
        spanId: { column: "SpanId" },
        parentSpanId: { column: "ParentSpanId" },
        name: { column: "SpanName" },
        service: { column: "ServiceName" },
        startTime: { column: "Timestamp", unit: "auto" },
        duration: { column: "Duration", unit: "ns" },
        kind: { column: "SpanKind" },
        statusCode: { column: "StatusCode" },
        attributes: { column: "SpanAttributes" },
        resource: { column: "ResourceAttributes" },
      },
    },
    {
      part: "logs",
      baseMappingId: "otel-exporter-logs",
      database: "otel",
      table: "otel_logs",
      fields: {
        time: { column: "Timestamp", unit: "auto" },
        body: { column: "Body" },
        service: { column: "ServiceName" },
        severityText: { column: "SeverityText" },
        severityNumber: { column: "SeverityNumber" },
        attributes: { column: "LogAttributes" },
      },
    },
  ],
};

const RANGE = { from: "2026-12-01T00:00:00Z", to: "2026-12-01T06:00:00Z" };

beforeEach(() => {
  queries.length = 0;
  answer = () => [];
  forgetCachedColumns();
});

describe("charts of spans and log lines", () => {
  it("draws the p95 duration in milliseconds, with the filters of the page", async () => {
    answer = () => [{ "m.time": Date.parse(RANGE.from) / 1000, "m.g0": "", "m.g1": "", "m.value": 12.5, "m.above": 0 }];
    const result = await charts.readSpanChart(SOURCE, { range: RANGE, measure: "p95", filters: { service: "checkout" } });
    const { sql, params } = queries[0];
    expect(sql).toContain("quantile(0.95)(toUInt64(`Duration`)) / 1e6");
    expect(params.f_service).toBe("checkout");
    expect(result.metric.unit).toBe("ms");
    expect(result.stepSeconds).toBe(60);
    expect(result.lines[0].points[0][1]).toBe(12.5);
    expect(result.dashboardSql).toContain("{minutes:UInt32}");
  });

  it("keeps the 21 largest groups, in a filter outside the subqueries", async () => {
    await charts.readSpanChart(SOURCE, { range: RANGE, measure: "count", groupBy: { scope: "attribute", key: "http.route" } });
    const { sql, params } = queries[0];
    expect(sql).toMatch(/\)\nWHERE c_group IN \(SELECT c_group FROM \(SELECT/);
    expect(sql).toContain("LIMIT 21");
    expect(Object.values(params)).toContain("http.route");
  });

  it("groups log lines by severity group", async () => {
    await charts.readLogChart(SOURCE, { range: RANGE, measure: "rate", groupBy: { scope: "severity" } });
    expect(queries[0].sql).toContain("SeverityNumber");
    expect(queries[0].sql).toContain("count() / 60");
  });

  it("refuses an unknown measure or group", async () => {
    await expect(charts.readSpanChart(SOURCE, { range: RANGE, measure: "sum" })).rejects.toThrow("The measure must be one of");
    await expect(charts.readLogChart(SOURCE, { range: RANGE, groupBy: { scope: "kind" } })).rejects.toThrow("Group by one of service, severity, attribute, resource");
    await expect(charts.readSpanChart(SOURCE, { range: RANGE, groupBy: { scope: "attribute" } })).rejects.toThrow("Choose the attribute to group by.");
  });
});

describe("fields of a newer built-in mapping", () => {
  it("adds the link fields to a source saved with version 1", async () => {
    const builtIn = findBuiltInMapping("otel-exporter-traces");
    expect(Object.keys(newBuiltInFields(SOURCE.mappings[0], builtIn))).toEqual(["linkTraceIds", "linkSpanIds", "linkAttributes"]);
    expect(newBuiltInFields({ ...SOURCE.mappings[0], baseMappingVersion: 2 }, builtIn)).toEqual({});
    const context = await partContext(SOURCE, "traces");
    expect(context.has("linkTraceIds")).toBe(true);
  });

  it("keeps a field that the source maps to another column", () => {
    const mapping = { ...SOURCE.mappings[0], fields: { ...SOURCE.mappings[0].fields, linkTraceIds: { column: "MyLinks" } } };
    const merged = { ...newBuiltInFields(mapping, findBuiltInMapping("otel-exporter-traces")), ...mapping.fields };
    expect(merged.linkTraceIds).toEqual({ column: "MyLinks" });
  });
});

describe("span links", () => {
  it("reads the arrays of the exporter", () => {
    const row = { "span.linkTraceIds": ["AB12"], "span.linkSpanIds": ["CD34"], "span.linkAttributes": [{ reason: "batch" }] };
    expect(traces.spanLinks(row)).toEqual([{ traceId: "ab12", spanId: "cd34", attributes: { reason: "batch" } }]);
  });

  it("keeps only the FOLLOWS_FROM references of SigNoz", () => {
    const row = {
      "span.linksJson": '[{"traceId":"t1","spanId":"parent","refType":"CHILD_OF"},{"traceId":"t2","spanId":"s2","refType":"FOLLOWS_FROM"}]',
    };
    expect(traces.spanLinks(row)).toEqual([{ traceId: "t2", spanId: "s2", attributes: {} }]);
    expect(traces.spanLinks({ "span.linksJson": "null" })).toEqual([]);
    expect(traces.spanLinks({ "span.linksJson": "not json" })).toEqual([]);
    expect(traces.spanLinks({})).toEqual([]);
  });

  it("reads the links with the span details", async () => {
    answer = () => [
      { "span.traceId": "aa", "span.spanId": "bb", "span.startNs": "1", "span.durationNs": "5", "span.linkTraceIds": ["cc"], "span.linkSpanIds": ["dd"], "span.linkAttributes": [{}] },
    ];
    const span = await traces.readSpan(SOURCE, "aa", "bb", "1764547200000000000", new Date("2025-12-01T00:00:01Z"));
    expect(queries[0].sql).toContain("`Links.TraceId` AS `span.linkTraceIds`");
    expect(span.links).toEqual([{ traceId: "cc", spanId: "dd", attributes: {} }]);
  });
});
