// SPDX-License-Identifier: Apache-2.0
// otelLogs.test.js - Unit tests for the log queries (otel/logs.js) and the
// live tail count (otel/liveTail.js).
//
// ClickHouse is replaced by a fake runOtelQuery that keeps each query and
// answers from the SQL text.

import { beforeEach, describe, expect, it, mock } from "bun:test";
import { PARTS } from "../../src/backend/otel/model.js";
import { fieldExpression } from "../../src/backend/otel/expressions.js";

const queries = [];
let answer = () => [];
let indexes = [{ type: "tokenbf_v1(32768, 3, 0)", expr: "lower(Body)" }];

mock.module("../../src/backend/otel/clickhouse.js", () => ({
  runOtelQuery: async (clusterId, sql, params = {}) => {
    queries.push({ sql, params });
    if (sql.includes("system.data_skipping_indices")) return indexes;
    if (sql.includes("engine_full")) return [];
    return answer(sql, params);
  },
  tableReference: (source, mapping) => `\`${mapping.database}\`.\`${mapping.table}\``,
}));

const LOG_COLUMNS = new Map([
  ["Timestamp", "DateTime64(9)"],
  ["Body", "String"],
  ["ServiceName", "LowCardinality(String)"],
  ["SeverityText", "LowCardinality(String)"],
  ["SeverityNumber", "UInt8"],
  ["TraceId", "String"],
  ["SpanId", "String"],
  ["LogAttributes", "Map(LowCardinality(String), String)"],
  ["ResourceAttributes", "Map(LowCardinality(String), String)"],
]);

mock.module("../../src/backend/otel/sources.js", () => ({
  readColumns: async (clusterId, database, table) => (table === "otel_logs" ? LOG_COLUMNS : new Map()),
}));

const logs = await import("../../src/backend/otel/logs.js");
const liveTail = await import("../../src/backend/otel/liveTail.js");
const { forgetCachedColumns } = await import("../../src/backend/otel/sourceContext.js");

const SOURCE = {
  id: 1,
  name: "Exporter",
  clusterId: "c1",
  queryMode: "direct",
  mappings: [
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
        traceId: { column: "TraceId" },
        spanId: { column: "SpanId" },
        attributes: { column: "LogAttributes" },
        resource: { column: "ResourceAttributes" },
      },
    },
  ],
};

function contextFor(columns, fields) {
  const map = new Map(Object.entries(columns));
  return {
    columns: map,
    fields,
    has: (field) => Boolean(fields[field]),
    expr: (field) => fieldExpression(PARTS.logs.fields[field].kind, fields[field], map),
  };
}

const NOW = new Date("2026-12-01T12:00:00Z");
const ms = (iso) => BigInt(Date.parse(iso)) * 1000000n;

beforeEach(() => {
  queries.length = 0;
  answer = () => [];
  indexes = [{ type: "tokenbf_v1(32768, 3, 0)", expr: "lower(Body)" }];
  forgetCachedColumns();
  liveTail.forgetAllTails();
});

describe("severityExpression", () => {
  it("uses the severity number first, then the text", () => {
    const context = contextFor({ n: "UInt8", t: "String" }, { severityNumber: { column: "n" }, severityText: { column: "t" } });
    const sql = logs.severityExpression(context);
    expect(sql.startsWith("multiIf(`n` >= 21, 'fatal'")).toBe(true);
    expect(sql).toContain("'^WARN'), 'warn'");
  });

  it("is unset without severity fields", () => {
    expect(logs.severityExpression(contextFor({}, {}))).toBe("'unset'");
  });
});

describe("text search", () => {
  it("finds the index on lower(body)", () => {
    expect(logs.pickBodyIndex([{ type: "tokenbf_v1(32768, 3, 0)", expr: "lower(`Body`)" }], "Body")).toBe("token");
    expect(logs.pickBodyIndex([{ type: "text(tokenizer = 'default')", expr: "lower(Body)" }], "Body")).toBe("token");
    expect(logs.pickBodyIndex([{ type: "ngrambf_v1(4, 60000, 5, 0)", expr: "lower(body)" }], "body")).toBe("ngram");
    expect(logs.pickBodyIndex([{ type: "minmax", expr: "lower(Body)" }, { type: "tokenbf_v1", expr: "Body" }], "Body")).toBeNull();
  });

  it("uses hasToken with a token index, and keeps the exact text", () => {
    const condition = logs.bodyCondition("`Body`", "Upstream 503!", "token");
    expect(condition.usesIndex).toBe(true);
    expect(condition.sql).toBe(
      "hasToken(lower(`Body`), {f_token_0:String}) AND hasToken(lower(`Body`), {f_token_1:String}) AND positionCaseInsensitive(`Body`, {f_text:String}) > 0",
    );
    expect(condition.params).toEqual({ f_text: "Upstream 503!", f_token_0: "upstream", f_token_1: "503" });
  });

  it("uses LIKE with an n-gram index, with % and _ escaped", () => {
    const condition = logs.bodyCondition("`body`", "50%_off", "ngram");
    expect(condition).toEqual({ sql: "lower(`body`) LIKE {f_like:String}", params: { f_like: "%50\\%\\_off%" }, usesIndex: true });
  });

  it("searches without an index and says so", () => {
    expect(logs.bodyCondition("`Body`", "x", null).usesIndex).toBe(false);
    expect(logs.bodyCondition("`Body`", "---", "token").usesIndex).toBe(false);
  });

  it("does not use an index for a text with letters that are not ASCII", () => {
    // hasToken('caf') would not find "café", and lower() keeps "É".
    for (const index of ["token", "ngram"]) {
      const condition = logs.bodyCondition("`Body`", "Café É", index);
      expect(condition).toEqual({ sql: "positionCaseInsensitive(`Body`, {f_text:String}) > 0", params: { f_text: "Café É" }, usesIndex: false });
    }
  });
});

describe("logFilters", () => {
  const context = { ...contextFor(Object.fromEntries(LOG_COLUMNS), SOURCE.mappings[0].fields), source: SOURCE, mapping: SOURCE.mappings[0], timeBucket: null };

  it("sends the severities as an array literal", async () => {
    const { where, params } = await logs.logFilters(context, { severities: ["error", "warn"] });
    expect(where).toContain("IN {f_severities:Array(String)}");
    expect(params.f_severities).toBe("['error','warn']");
  });

  it("refuses an unknown severity and too many attribute filters", async () => {
    await expect(logs.logFilters(context, { severities: ["loud"] })).rejects.toThrow("severities");
    const six = Array.from({ length: 6 }, () => ({ key: "a", value: "b" }));
    await expect(logs.logFilters(context, { attributes: six })).rejects.toThrow("at most 5");
  });

  it("filters on the trace id as stored, and on attributes with parameters", async () => {
    const { where, params, textUsesIndex } = await logs.logFilters(context, {
      traceId: "AB12",
      attributes: [{ key: "route", value: "GET /" }],
      text: "failed",
    });
    expect(where).toContain("`TraceId` = {f_trace_id:String}");
    expect(where).toContain("`LogAttributes`[{f_key_0:String}] = {f_value_0:String}");
    expect(params).toMatchObject({ f_trace_id: "ab12", f_key_0: "route", f_value_0: "GET /" });
    expect(textUsesIndex).toBe(true);
  });
});

describe("histogram", () => {
  it("gives every bucket, with the count of each severity", () => {
    const bars = logs.fillHistogram(
      [
        { bucket: "60", severity: "info", lines: "3" },
        { bucket: "60", severity: "error", lines: "1" },
      ],
      0,
      180000,
      60,
    );
    expect(bars).toEqual([
      { time: 0, counts: {} },
      { time: 60000, counts: { info: 3, error: 1 } },
      { time: 120000, counts: {} },
    ]);
  });
});

describe("live tail", () => {
  it("removes the lines that the browser has", () => {
    const rows = [
      { timeNs: "20", key: "a" },
      { timeNs: "10", key: "b" },
      { timeNs: "10", key: "c" },
    ];
    expect(logs.newTailLines(rows, "10", ["b"]).map((row) => row.key)).toEqual(["a", "c"]);
  });

  it("asks for lines at the newest time and later, and says when there are too many", async () => {
    const after = ms("2026-12-01T11:59:00Z").toString();
    answer = () =>
      Array.from({ length: 502 }, (_, index) => ({ "log.timeNs": String(BigInt(after) + BigInt(502 - index)), "log.key": String(index) }));
    const result = await logs.tailLogs(SOURCE, { tailId: "tail-aaaa", afterNs: after, afterKeys: ["x"] }, NOW);
    const sql = queries.at(-1);
    expect(sql.sql).toContain(">= {after_ns:Int64}");
    expect(sql.sql).toContain("LIMIT 502");
    expect(sql.params.after_ns).toBe(after);
    expect(result.lines).toHaveLength(500);
    expect(result.tooMany).toBe(true);
    expect(result.skipped).toBe(false);
  });

  it("starts from one hour back after a long pause", async () => {
    const result = await logs.tailLogs(SOURCE, { tailId: "tail-bbbb", afterNs: ms("2026-12-01T08:00:00Z").toString() }, NOW);
    expect(result.skipped).toBe(true);
    expect(queries.at(-1).params.after_ns).toBe(ms("2026-12-01T11:00:00Z").toString());
  });
});

describe("live tail count", () => {
  const limits = { maxTails: 2, minIntervalSeconds: 5 };

  it("refuses a new tail above the limit, with a reason", () => {
    liveTail.claimTailRefresh("c1", "tail-0001", limits, 0);
    liveTail.claimTailRefresh("c1", "tail-0002", limits, 0);
    expect(() => liveTail.claimTailRefresh("c1", "tail-0003", limits, 0)).toThrow("maximum");
    try {
      liveTail.claimTailRefresh("c1", "tail-0003", limits, 0);
    } catch (error) {
      expect(error.status).toBe(429);
      expect(error.reason).toBe("live-tail-limit");
    }
    // Another cluster has its own count.
    liveTail.claimTailRefresh("c2", "tail-0003", limits, 0);
  });

  it("frees the place of a stopped tail and of a tail with no refresh for 30 s", () => {
    liveTail.claimTailRefresh("c1", "tail-0001", limits, 0);
    liveTail.claimTailRefresh("c1", "tail-0002", limits, 0);
    liveTail.releaseTail("c1", "tail-0001");
    liveTail.claimTailRefresh("c1", "tail-0003", limits, 0);
    expect(liveTail.countOpenTails("c1", 0)).toBe(2);
    expect(liveTail.countOpenTails("c1", liveTail.TAIL_IDLE_MS + 1)).toBe(0);
  });

  it("refuses a refresh sooner than the shortest interval", () => {
    liveTail.claimTailRefresh("c1", "tail-0001", limits, 0);
    expect(() => liveTail.claimTailRefresh("c1", "tail-0001", limits, 3000)).toThrow("every 5 seconds");
    liveTail.claimTailRefresh("c1", "tail-0001", limits, 4500);
  });

  it("refuses a bad tail id", () => {
    expect(() => liveTail.claimTailRefresh("c1", "x", limits, 0)).toThrow("tailId");
  });
});
