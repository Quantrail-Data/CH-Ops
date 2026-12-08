// SPDX-License-Identifier: Apache-2.0
// otelAlertSql.test.js - Unit tests for "Create alert" on the OTel pages
// (otel/alertSql.js).

import { beforeEach, describe, expect, it, mock } from "bun:test";

const queries = [];
let answer = () => [{ value: 42 }];

mock.module("../../src/backend/otel/clickhouse.js", () => ({
  runOtelQuery: async (clusterId, sql, params = {}) => {
    queries.push({ sql, params });
    return answer(sql, params);
  },
  tableReference: (source, mapping) => `\`${mapping.database}\`.\`${mapping.table}\``,
}));

mock.module("../../src/backend/otel/sources.js", () => ({
  readColumns: async () =>
    new Map([
      ["Timestamp", "DateTime64(9)"],
      ["TraceId", "String"],
      ["SpanId", "String"],
      ["SpanName", "LowCardinality(String)"],
      ["ServiceName", "LowCardinality(String)"],
      ["Duration", "UInt64"],
      ["StatusCode", "LowCardinality(String)"],
      ["SpanAttributes", "Map(LowCardinality(String), String)"],
    ]),
}));

const alertSql = await import("../../src/backend/otel/alertSql.js");
const { forgetCachedColumns } = await import("../../src/backend/otel/sourceContext.js");

const SOURCE = {
  id: 1,
  name: "Exporter",
  clusterId: "c1",
  queryMode: "direct",
  mappings: [
    {
      part: "traces",
      database: "otel",
      table: "otel_traces",
      fields: {
        traceId: { column: "TraceId" },
        spanId: { column: "SpanId" },
        name: { column: "SpanName" },
        service: { column: "ServiceName" },
        startTime: { column: "Timestamp", unit: "auto" },
        duration: { column: "Duration", unit: "ns" },
        statusCode: { column: "StatusCode" },
        attributes: { column: "SpanAttributes" },
      },
    },
  ],
};

beforeEach(() => {
  queries.length = 0;
  answer = () => [{ value: 42 }];
  forgetCachedColumns();
});

describe("schedule and window", () => {
  it("runs the rule as often as the minutes it reads", () => {
    expect(alertSql.scheduleFor(5)).toBe("*/5 * * * *");
    expect(alertSql.scheduleFor(30)).toBe("*/30 * * * *");
    expect(alertSql.scheduleFor(60)).toBe("0 * * * *");
  });

  it("refuses other minutes", async () => {
    await expect(alertSql.buildAlertRule(SOURCE, { signal: "traces", minutes: 7 })).rejects.toThrow('"minutes" must be one of 5, 10, 15, 30, 60.');
  });

  it("refuses an unknown signal", async () => {
    await expect(alertSql.buildAlertRule(SOURCE, { signal: "profiles", minutes: 5 })).rejects.toThrow('"signal" must be traces, logs or metrics.');
  });
});

describe("relative SQL", () => {
  const sql = "SELECT count() FROM t WHERE a >= {otel_from:DateTime64(9, 'UTC')} AND a < {otel_to:DateTime64(9, 'UTC')} AND b >= {m_from:DateTime64(9, 'UTC')} AND s = {f_service:String}";

  it("puts a moving time range and the values in the text", () => {
    const result = alertSql.relativeSql(sql, { otel_from: "x", otel_to: "y", m_from: "z", f_service: "cart's" }, 5, 60);
    expect(result).not.toContain("{");
    expect(result).toContain("a >= (toDateTime64(toStartOfMinute(now()), 9, 'UTC') - toIntervalSecond(360))");
    expect(result).toContain("a < toDateTime64(toStartOfMinute(now()), 9, 'UTC')");
    expect(result).toContain("b >= (toDateTime64(toStartOfMinute(now()), 9, 'UTC') - toIntervalSecond(300))");
    expect(result).toContain("s = 'cart\\'s'");
    expect(result).toMatch(/SETTINGS max_execution_time = \d+$/);
  });
});

describe("metric reducers", () => {
  it("adds up increases, keeps the last value and averages the rest", () => {
    expect(alertSql.metricReducer("increase")).toBe("sum(`m.value`)");
    expect(alertSql.metricReducer("last")).toBe("argMax(`m.value`, `m.time`)");
    expect(alertSql.metricReducer("max")).toBe("max(`m.value`)");
    expect(alertSql.metricReducer("rate")).toBe("avg(`m.value`)");
    expect(alertSql.metricReducer("p99")).toBe("avg(`m.value`)");
  });
});

describe("span alerts", () => {
  it("gives one number for the highest group, and the value now", async () => {
    const rule = await alertSql.buildAlertRule(SOURCE, { signal: "traces", minutes: 15, measure: "p99", groupBy: { scope: "service" }, filters: { name: "GET /cart" } });
    expect(rule.schedule).toBe("*/15 * * * *");
    expect(rule.value).toBe(42);
    expect(rule.unit).toBe("ms");
    expect(rule.sql).toContain("SELECT ifNotFinite(max(c_value), 0) AS value");
    expect(rule.sql).toContain("quantile(0.99)");
    expect(rule.sql).toContain("toIntervalSecond(900)");
    expect(rule.sql).toContain("= 'GET /cart'");
    expect(rule.description).toContain("the highest group of p99 duration in the last 15 minutes");
    // The value comes from the same SQL that the rule runs.
    expect(queries.at(-1).sql).toBe(rule.sql);
  });

  it("gives a rate per second of the whole window", async () => {
    const rule = await alertSql.buildAlertRule(SOURCE, { signal: "traces", minutes: 10, measure: "rate" });
    expect(rule.sql).toContain("count() / 600");
    expect(rule.perSecond).toBe(true);
  });

  it("gives 0 when the SQL has no finite value", async () => {
    answer = () => [{ value: null }];
    const rule = await alertSql.buildAlertRule(SOURCE, { signal: "traces", minutes: 5 });
    expect(rule.value).toBe(0);
  });
});
