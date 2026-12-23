// SPDX-License-Identifier: Apache-2.0
// otelTraces.test.js - Unit tests for the trace queries (otel/traces.js).
//
// ClickHouse is replaced by a fake runOtelQuery that keeps each query and
// answers from the SQL text.

import { beforeEach, describe, expect, it, mock } from "bun:test";
import { PARTS } from "../../src/backend/otel/model.js";
import { fieldExpression } from "../../src/backend/otel/expressions.js";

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
  ["ResourceAttributes", "Map(LowCardinality(String), String)"],
]);
const LOOKUP_COLUMNS = new Map([["TraceId", "String"], ["Start", "DateTime"], ["End", "DateTime"]]);

mock.module("../../src/backend/otel/sources.js", () => ({
  readColumns: async (clusterId, database, table) => {
    if (table === "otel_traces") return EXPORTER_COLUMNS;
    if (table === "otel_traces_trace_id_ts") return LOOKUP_COLUMNS;
    return new Map();
  },
}));

const traces = await import("../../src/backend/otel/traces.js");
const { inlineParams } = await import("../../src/backend/otel/sqlText.js");
const { forgetCachedColumns } = await import("../../src/backend/otel/sourceContext.js");

const EXPORTER_SOURCE = {
  id: 1,
  name: "Exporter",
  clusterId: "c1",
  queryMode: "direct",
  mappings: [
    {
      part: "traces",
      baseMappingId: "otel-exporter-traces",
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
        statusCode: { column: "StatusCode" },
        attributes: { column: "SpanAttributes" },
        resource: { column: "ResourceAttributes" },
      },
    },
  ],
};

// A context like partContext() gives, for tests of the SQL parts.
function contextFor(columns, fields) {
  return {
    columns: new Map(Object.entries(columns)),
    fields,
    timeBucket: null,
    has: (field) => Boolean(fields[field]),
    expr: (field) => fieldExpression(PARTS.traces.fields[field].kind, fields[field], new Map(Object.entries(columns))),
  };
}

const NOW = new Date("2026-12-01T12:00:00Z");

beforeEach(() => {
  queries.length = 0;
  answer = () => [];
  forgetCachedColumns();
});

describe("normalizeId", () => {
  it("accepts hex and UUID text", () => {
    expect(traces.normalizeId("ABCdef01", "traceId")).toBe("abcdef01");
    expect(traces.normalizeId("0b9e1a2c-1111-2222-3333-444455556666", "traceId")).toBe("0b9e1a2c111122223333444455556666");
  });

  it("refuses anything else", () => {
    expect(() => traces.normalizeId("x' OR 1=1", "traceId")).toThrow("hex id");
    expect(() => traces.normalizeId("", "traceId")).toThrow("hex id");
  });
});

describe("idCondition", () => {
  it("compares a String column as it is stored", () => {
    const context = contextFor({ TraceId: "String" }, { traceId: { column: "TraceId" } });
    expect(traces.idCondition(context, "traceId", "p", "ab12")).toEqual({ sql: "`TraceId` = {p:String}", params: { p: "ab12" } });
  });

  it("gives a UUID column the UUID text", () => {
    const context = contextFor({ trace_id: "UUID" }, { traceId: { column: "trace_id" } });
    const condition = traces.idCondition(context, "traceId", "p", "0b9e1a2c111122223333444455556666");
    expect(condition.sql).toBe("`trace_id` = toUUID({p:String})");
    expect(condition.params.p).toBe("0b9e1a2c-1111-2222-3333-444455556666");
  });

  it("gives a UInt64 column the number of the hex id", () => {
    const context = contextFor({ span_id: "UInt64" }, { spanId: { column: "span_id" } });
    const condition = traces.idCondition(context, "spanId", "p", "00000000000000ff");
    expect(condition).toEqual({ sql: "`span_id` = {p:UInt64}", params: { p: "255" } });
  });

  it("matches nothing when the id cannot fit the column", () => {
    const context = contextFor({ span_id: "UInt64" }, { spanId: { column: "span_id" } });
    expect(traces.idCondition(context, "spanId", "p", "f".repeat(32)).sql).toBe("0");
  });
});

describe("spanFilters", () => {
  const context = contextFor(Object.fromEntries(EXPORTER_COLUMNS), EXPORTER_SOURCE.mappings[0].fields);

  it("always filters on time", () => {
    const { where, params } = traces.spanFilters(context, {});
    expect(where).toContain("`Timestamp` >= {otel_from:DateTime64(9, 'UTC')}");
    expect(params).toEqual({});
  });

  it("sends every user value as a parameter", () => {
    const { where, params } = traces.spanFilters(context, {
      service: "pay'ment",
      status: "error",
      minDurationMs: 1.5,
      rootOnly: true,
      attributes: [{ key: "http.route", value: "/a" }, { key: "k8s.pod.name", value: "p-1", resource: true }],
    });
    expect(where).not.toContain("pay'ment");
    expect(where).toContain("`ServiceName` = {f_service:String}");
    expect(where).toContain("`ParentSpanId` = ''");
    expect(where).toContain("`SpanAttributes`[{f_key_0:String}] = {f_value_0:String}");
    expect(where).toContain("`ResourceAttributes`[{f_key_1:String}] = {f_value_1:String}");
    expect(params).toMatchObject({ f_service: "pay'ment", f_status: "error", f_min_duration: 1500000, f_key_1: "k8s.pod.name" });
  });

  it("refuses unknown values and too many filters", () => {
    expect(() => traces.spanFilters(context, { status: "bad" })).toThrow("status");
    expect(() => traces.spanFilters(context, { kind: "server" })).toThrow("no span kind");
    expect(() => traces.spanFilters(context, { minDurationMs: -1 })).toThrow("milliseconds");
    const six = Array.from({ length: 6 }, () => ({ key: "a", value: "b" }));
    expect(() => traces.spanFilters(context, { attributes: six })).toThrow("at most 5");
  });

  it("reads a key of a JSON column as a constant", () => {
    const json = contextFor({ Timestamp: "DateTime64(9)", attrs: "JSON" }, { startTime: { column: "Timestamp" }, attributes: { column: "attrs" } });
    const { where } = traces.spanFilters(json, { attributes: [{ key: "a'b", value: "1" }] });
    expect(where).toContain("toString(getSubcolumn(`attrs`, 'a\\'b')) = {f_value_0:String}");
  });
});

describe("RED buckets", () => {
  it("picks a step with at most 120 points", () => {
    const hour = 3600 * 1000;
    expect(traces.redStepSeconds(0, hour)).toBe(60);
    expect(traces.redStepSeconds(0, 6 * hour)).toBe(300);
    expect(traces.redStepSeconds(0, 24 * hour)).toBe(900);
    expect(traces.redStepSeconds(0, 7 * 24 * hour)).toBe(3 * 3600);
  });

  it("fills empty buckets with zero requests and no latency", () => {
    const points = traces.fillBuckets([{ bucket: "120", requests: "4", errors: "1", durations: [1, 2, 3] }], 60000, 240000, 60);
    expect(points.map((point) => point.time)).toEqual([60000, 120000, 180000]);
    expect(points[0]).toEqual({ time: 60000, requests: 0, errors: 0, p50: null, p90: null, p99: null });
    expect(points[1]).toEqual({ time: 120000, requests: 4, errors: 1, p50: 1, p90: 2, p99: 3 });
  });
});

describe("spanEvents", () => {
  it("joins the three exporter arrays", () => {
    expect(traces.spanEvents(["10"], ["exception"], [{ a: "1" }])).toEqual([{ name: "exception", timeNs: "10", attributes: { a: "1" } }]);
  });

  it("reads SigNoz JSON events and keeps the full nanosecond time", () => {
    const text = '{"name":"exception","timeUnixNano":1796134259968933150,"attributeMap":{"exception.type":"E"}}';
    expect(traces.spanEvents([], [text], [])).toEqual([
      { name: "exception", timeNs: "1796134259968933150", attributes: { "exception.type": "E" } },
    ]);
  });

  it("gives an empty list without events", () => {
    expect(traces.spanEvents(undefined, undefined, undefined)).toEqual([]);
  });
});

describe("service map sampling", () => {
  it("reads all traces below the limit", () => {
    expect(traces.sampleRatio(1000)).toBe(1);
    expect(traces.sampleCondition("`TraceId`", 1)).toBe("");
  });

  it("reads a share of the traces above the limit", () => {
    const ratio = traces.sampleRatio(traces.SERVICE_MAP_SPAN_LIMIT * 4);
    expect(ratio).toBe(0.25);
    expect(traces.sampleCondition("`TraceId`", ratio)).toBe(" AND cityHash64(`TraceId`) % 10000 < 2500");
  });
});

describe("inlineParams", () => {
  it("puts the values in the SQL for the SQL editor", () => {
    const sql = "SELECT 1 WHERE a = {name:String} AND t >= {otel_from:DateTime64(9, 'UTC')} AND b = {missing:String}";
    expect(inlineParams(sql, { name: "it's", otel_from: "2026-12-01 00:00:00.000000000" })).toBe(
      "SELECT 1 WHERE a = 'it\\'s' AND t >= CAST('2026-12-01 00:00:00.000000000' AS DateTime64(9, 'UTC')) AND b = {missing:String}",
    );
  });
});

describe("readTrace", () => {
  it("reads the time range from the lookup table, then the spans", async () => {
    answer = (sql) => (sql.includes("min(Start)") ? [{ start: 1796126400, end: 1796126402 }] : [{ "span.spanId": "a", "span.startNs": "1" }]);
    const result = await traces.readTrace(EXPORTER_SOURCE, "AB12", {}, NOW);
    expect(queries[0].sql).toContain("FROM `otel`.`otel_traces_trace_id_ts`");
    expect(queries[0].params).toEqual({ trace_id: "ab12" });
    expect(queries[1].params.otel_from).toBe("2026-12-01 11:59:59.000000000");
    expect(queries[1].params.otel_to).toBe("2026-12-01 12:00:04.000000000");
    expect(result.found).toBe(true);
    expect(result.spans).toHaveLength(1);
  });

  it("uses a window around a given time when the lookup table has no row", async () => {
    answer = (sql) => (sql.includes("min(Start)") ? [{ start: 0, end: 0 }] : []);
    await traces.readTrace(EXPORTER_SOURCE, "ab12", { around: "2026-12-01T10:00:00Z" }, NOW);
    expect(queries[1].params.otel_from).toBe("2026-12-01 09:00:00.000000000");
    expect(queries[1].params.otel_to).toBe("2026-12-01 11:00:00.000000000");
  });

  it("says when the trace is not found", async () => {
    answer = (sql) => (sql.includes("min(Start)") ? [{ start: 0, end: 0 }] : [{ spans: "0" }]);
    const result = await traces.readTrace(EXPORTER_SOURCE, "ab12", {}, NOW);
    expect(result).toEqual({ traceId: "ab12", spans: [], truncated: false, found: false });
  });

  it("shows the first 10000 spans of a very large trace", async () => {
    const rows = Array.from({ length: traces.MAX_TRACE_SPANS + 1 }, (_, index) => ({ "span.spanId": String(index) }));
    answer = (sql) => (sql.includes("min(Start)") ? [{ start: 1796126400, end: 1796126402 }] : rows);
    const result = await traces.readTrace(EXPORTER_SOURCE, "ab12", {}, NOW);
    expect(result.truncated).toBe(true);
    expect(result.spans).toHaveLength(traces.MAX_TRACE_SPANS);
  });
});

describe("readServiceMap", () => {
  it("scales the counts when it reads a sample", async () => {
    answer = (sql) => {
      if (sql.startsWith("SELECT count() AS spans")) return [{ spans: String(traces.SERVICE_MAP_SPAN_LIMIT * 2) }];
      if (sql.includes("INNER JOIN")) return [{ "map.source": "a", "map.target": "b", calls: "10", errors: "1", p95: 5 }];
      return [{ "map.service": "a", spans: "100", errors: "0", p95: 1 }];
    };
    const result = await traces.readServiceMap(EXPORTER_SOURCE, {}, NOW);
    expect(result.sampleRatio).toBe(0.5);
    expect(result.edges[0]).toEqual({ source: "a", target: "b", calls: 20, errors: 2, p95: 5 });
    expect(result.nodes[0].spans).toBe(200);
    expect(queries[1].sql).toContain("cityHash64(`TraceId`) % 10000 < 5000");
  });

  it("ends the window at the newest span when the end of the range has none", async () => {
    // The data stopped at 02:00. The range is the last 24 hours, up to 12:00.
    const newest = Date.parse("2026-12-01T02:00:00Z");
    answer = (sql, params) => {
      if (sql.includes("AS newest")) return [{ spans: "500", newest: String(newest) }];
      if (sql.startsWith("SELECT count() AS spans")) return [{ spans: params.otel_to.startsWith("2026-12-01 12") ? "0" : "500" }];
      if (sql.includes("INNER JOIN")) return [{ "map.source": "a", "map.target": "b", calls: "10", errors: "0", p95: 5 }];
      return [{ "map.service": "a", spans: "100", errors: "0", p95: 1 }];
    };
    const result = await traces.readServiceMap(EXPORTER_SOURCE, { range: { from: "2026-11-30T12:00:00Z", to: "2026-12-01T12:00:00Z" } }, NOW);
    expect(result.window.movedToNewestSpan).toBe(true);
    expect(result.window.to).toBe("2026-12-01T02:00:00.001Z");
    expect(result.window.from).toBe("2026-12-01T01:00:00.001Z");
    expect(result.edges).toHaveLength(1);
  });

  it("gives the newest span when the range has no spans at all", async () => {
    const newest = Date.parse("2026-11-29T08:00:00Z");
    answer = (sql, params) => {
      if (sql.includes("AS newest")) return params.otel_from.startsWith("2026-11-24") ? [{ spans: "9", newest: String(newest) }] : [{ spans: "0", newest: "0" }];
      if (sql.startsWith("SELECT count() AS spans")) return [{ spans: "0" }];
      return [];
    };
    const result = await traces.readServiceMap(EXPORTER_SOURCE, {}, NOW);
    expect(result.nodes).toEqual([]);
    expect(result.window.newestSpan).toBe("2026-11-29T08:00:00.000Z");
  });

  it("keeps the end of the range when it has spans", async () => {
    answer = (sql) => (sql.startsWith("SELECT count() AS spans") ? [{ spans: "5" }] : []);
    const result = await traces.readServiceMap(EXPORTER_SOURCE, { range: { from: "2026-11-30T12:00:00Z", to: "2026-12-01T12:00:00Z" } }, NOW);
    expect(result.window.movedToNewestSpan).toBe(false);
    expect(queries.some((query) => query.sql.includes("AS newest"))).toBe(false);
  });

  it("refuses the ClickHouse span log", async () => {
    const spanLog = { ...EXPORTER_SOURCE, mappings: [{ ...EXPORTER_SOURCE.mappings[0], baseMappingId: "clickhouse-span-log" }] };
    await expect(traces.readServiceMap(spanLog, {}, NOW)).rejects.toThrow("no service map");
  });
});

describe("findQueryTrace", () => {
  it("looks for the query id in the span attributes", async () => {
    answer = () => [{ "span.traceId": "abc", "span.startNs": "5" }];
    const found = await traces.findQueryTrace(EXPORTER_SOURCE, "q-1", NOW);
    expect(found).toEqual({ traceId: "abc", startNs: "5" });
    expect(queries[0].sql).toContain("`SpanAttributes`[{query_id_key:String}] = {query_id:String}");
    expect(queries[0].params).toMatchObject({ query_id_key: "clickhouse.query_id", query_id: "q-1" });
  });

  it("gives null when no span has the query id", async () => {
    expect(await traces.findQueryTrace(EXPORTER_SOURCE, "q-1", NOW)).toBeNull();
  });

  it("needs a query id", async () => {
    await expect(traces.findQueryTrace(EXPORTER_SOURCE, "", NOW)).rejects.toThrow("queryId");
  });
});
