// SPDX-License-Identifier: Apache-2.0
// otelAnalysis.test.js - Unit tests for the Exceptions page and the event
// deltas (otel/analysis.js).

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

const EXPORTER_COLUMNS = new Map([
  ["Timestamp", "DateTime64(9)"],
  ["TraceId", "String"],
  ["SpanId", "String"],
  ["ParentSpanId", "String"],
  ["SpanName", "LowCardinality(String)"],
  ["ServiceName", "LowCardinality(String)"],
  ["Duration", "UInt64"],
  ["StatusCode", "LowCardinality(String)"],
  ["SpanAttributes", "Map(LowCardinality(String), String)"],
  ["Events.Timestamp", "Array(DateTime64(9))"],
  ["Events.Name", "Array(LowCardinality(String))"],
  ["Events.Attributes", "Array(Map(LowCardinality(String), String))"],
]);
const SIGNOZ_COLUMNS = new Map([
  ["timestamp", "DateTime64(9)"],
  ["trace_id", "FixedString(32)"],
  ["span_id", "String"],
  ["parent_span_id", "String"],
  ["name", "LowCardinality(String)"],
  ["resource_string_service$$name", "LowCardinality(String)"],
  ["duration_nano", "UInt64"],
  ["events", "Array(String)"],
]);

mock.module("../../src/backend/otel/sources.js", () => ({
  readColumns: async (clusterId, database, table) => (table === "otel_traces" ? EXPORTER_COLUMNS : table === "spans" ? SIGNOZ_COLUMNS : new Map()),
}));

const analysis = await import("../../src/backend/otel/analysis.js");
const { forgetCachedColumns } = await import("../../src/backend/otel/sourceContext.js");

const traceFields = {
  traceId: { column: "TraceId" },
  spanId: { column: "SpanId" },
  parentSpanId: { column: "ParentSpanId" },
  name: { column: "SpanName" },
  service: { column: "ServiceName" },
  startTime: { column: "Timestamp", unit: "auto" },
  duration: { column: "Duration", unit: "ns" },
  statusCode: { column: "StatusCode" },
  attributes: { column: "SpanAttributes" },
  eventTimes: { column: "Events.Timestamp" },
  eventNames: { column: "Events.Name" },
  eventAttributes: { column: "Events.Attributes" },
};
const source = (mapping) => ({ id: 1, name: "S", clusterId: "c1", queryMode: "direct", mappings: [{ part: "traces", database: "otel", ...mapping }] });
const EXPORTER = source({ table: "otel_traces", baseMappingId: "otel-exporter-traces", baseMappingVersion: 2, fields: traceFields });
const SIGNOZ = source({
  table: "spans",
  fields: {
    traceId: { column: "trace_id" },
    spanId: { column: "span_id" },
    parentSpanId: { column: "parent_span_id" },
    name: { column: "name" },
    service: { column: "resource_string_service$$name" },
    startTime: { column: "timestamp", unit: "auto" },
    duration: { column: "duration_nano", unit: "ns" },
    eventNames: { column: "events" },
  },
});
const SPAN_LOG = source({
  table: "otel_traces",
  fields: { ...traceFields, eventNames: undefined, eventAttributes: undefined, eventTimes: undefined },
});
const RANGE = { from: "2026-12-01T00:00:00Z", to: "2026-12-01T06:00:00Z" };

beforeEach(() => {
  queries.length = 0;
  answer = () => [];
  forgetCachedColumns();
});

describe("message patterns", () => {
  it("puts placeholders for numbers, ids, uuids and quoted text", () => {
    expect(analysis.messagePattern("upstream returned 503 for order 606613eac369")).toBe("upstream returned <n> for order <id>");
    expect(analysis.messagePattern("order 123456789 failed")).toBe("order <id> failed");
    expect(analysis.messagePattern('call to "payment" timed out after 1500 ms')).toBe('call to "<text>" timed out after <n> ms');
    expect(analysis.messagePattern("user 1b4e28ba-2fa1-11d2-883f-0016d3cca427 not found")).toBe("user <uuid> not found");
    expect(analysis.messagePattern("bad value 'abc' in field cafe")).toBe("bad value '<text>' in field cafe");
  });

  it("uses the same steps in SQL", () => {
    const sql = analysis.messagePatternSql("m");
    expect(sql.match(/replaceRegexpAll/g)).toHaveLength(6);
    expect(sql).toContain("'<uuid>'");
  });
});

describe("exceptions", () => {
  it("reads the exception events of the exporter arrays", async () => {
    await analysis.listExceptions(EXPORTER, { range: RANGE, filters: { service: "cart" } });
    const { sql, params } = queries[0];
    expect(sql).toContain("has(`Events.Name`, 'exception')");
    expect(sql).toContain("`Events.Attributes`[e_index]['exception.type']");
    expect(params.f_service).toBe("cart");
  });

  it("reads the JSON events of SigNoz", async () => {
    await analysis.listExceptions(SIGNOZ, { range: RANGE });
    expect(queries[0].sql).toContain("JSONExtractString(e_event, 'attributeMap', 'exception.message')");
  });

  it("says that a source without span events has no exceptions", async () => {
    await expect(analysis.listExceptions(SPAN_LOG, { range: RANGE })).rejects.toThrow("CHOps finds exceptions in the span events, and the table of this source has no span events. For example, system.opentelemetry_span_log keeps no events.");
  });

  it("gives each group a trend with a value for each step", async () => {
    answer = () => [{ "x.group": "42", "x.service": "cart", "x.type": "", "x.pattern": "p", "x.count": "3", "x.trend": { [String(Date.parse(RANGE.from) / 1000)]: 3 } }];
    const result = await analysis.listExceptions(EXPORTER, { range: RANGE });
    expect(result.groups[0].type).toBe("(no type)");
    expect(result.groups[0].trend[0]).toBe(3);
    expect(result.groups[0].trend.length).toBeGreaterThan(20);
  });

  it("refuses a group id that is not a number", async () => {
    await expect(analysis.readExceptionGroup(EXPORTER, { range: RANGE, group: "1 OR 1=1" })).rejects.toThrow('"group" must be the group id');
  });
});

describe("event deltas", () => {
  it("scores each value by the difference of its shares, and leaves out keys with too many values", () => {
    const rows = [
      { group: "a", scope: "attribute", key: "version", value: "canary", count: 30 },
      { group: "b", scope: "attribute", key: "version", value: "canary", count: 10 },
      { group: "a", scope: "attribute", key: "region", value: "eu", count: 50 },
      { group: "b", scope: "attribute", key: "region", value: "eu", count: 50 },
      ...Array.from({ length: 150 }, (_, index) => ({ group: "a", scope: "attribute", key: "request.id", value: String(index), count: 1 })),
    ];
    const result = analysis.scoreDeltas(rows, { a: 100, b: 100 });
    expect(result[0]).toMatchObject({ key: "version", value: "canary", shareA: 0.3, shareB: 0.1 });
    expect(result.some((item) => item.key === "request.id")).toBe(false);
  });

  it("uses the p90 as the default limit of slow spans", async () => {
    answer = (sql) => (sql.includes("quantile(0.9)") ? [{ p90: 125000000 }] : sql.includes("countIf") ? [{ a: 10, b: 90 }] : []);
    const result = await analysis.readEventDeltas(EXPORTER, { range: RANGE });
    expect(result.thresholdMs).toBe(125);
    const sample = queries.find((query) => query.sql.includes("UNION ALL"));
    expect(sample.params.d_threshold).toBe(125000000);
    expect(sample.sql).toContain("LIMIT 20000");
  });

  it("gives no result when one group has no spans, for example a slow limit above every span", async () => {
    const pairs = [{ d_group: "b", d_scope: "field", d_key: "service", d_value: "shipping", d_count: 368 }];
    answer = (sql) => (sql.includes("countIf") ? [{ a: 0, b: 368 }] : sql.includes("UNION ALL") ? pairs : []);
    const result = await analysis.readEventDeltas(EXPORTER, { range: RANGE, thresholdMs: 999999 });
    expect(result.spans).toEqual({ a: 0, b: 368 });
    expect(result.results).toEqual([]);
  });

  it("compares spans with and without an error", async () => {
    answer = (sql) => (sql.includes("countIf") ? [{ a: 5, b: 95 }] : []);
    const result = await analysis.readEventDeltas(EXPORTER, { range: RANGE, mode: "errors" });
    expect(result.thresholdMs).toBeNull();
    expect(queries.some((query) => query.sql.includes("= 'error'"))).toBe(true);
    await expect(analysis.readEventDeltas(EXPORTER, { range: RANGE, mode: "loud" })).rejects.toThrow('"mode" must be duration or errors.');
  });
});
