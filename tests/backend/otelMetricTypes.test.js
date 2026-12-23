// SPDX-License-Identifier: Apache-2.0
// otelMetricTypes.test.js - Unit tests for exponential histograms and
// summaries on the Metrics page (otel/metrics.js).

import { beforeEach, describe, expect, it, mock } from "bun:test";

const queries = [];
let temporality = 2;

mock.module("../../src/backend/otel/clickhouse.js", () => ({
  runOtelQuery: async (clusterId, sql, params = {}) => {
    queries.push({ sql, params });
    if (sql.includes("count() AS points")) return [{ temporality, monotonic: 1, unit: "ms", points: 10 }];
    if (sql.includes("GROUP BY name")) {
      return [
        { name: "rpc.latency.quantile", temporality: "Unspecified", monotonic: 0, unit: "ms" },
        { name: "rpc.latency.count", temporality: "Cumulative", monotonic: 1, unit: "1" },
        { name: "rpc.latency.sum", temporality: "Cumulative", monotonic: 1, unit: "ms" },
      ];
    }
    return [];
  },
  tableReference: (source, mapping) => `\`${mapping.database}\`.\`${mapping.table}\``,
}));

const COMMON = [
  ["ServiceName", "LowCardinality(String)"],
  ["MetricName", "String"],
  ["MetricUnit", "String"],
  ["Attributes", "Map(LowCardinality(String), String)"],
  ["ResourceAttributes", "Map(LowCardinality(String), String)"],
  ["TimeUnix", "DateTime"],
  ["Count", "UInt64"],
  ["Sum", "Float64"],
];
const TABLES = {
  otel_metrics_exponential_histogram: new Map([
    ...COMMON,
    ["Scale", "Int32"],
    ["ZeroCount", "UInt64"],
    ["PositiveOffset", "Int32"],
    ["PositiveBucketCounts", "Array(UInt64)"],
    ["NegativeBucketCounts", "Array(UInt64)"],
    ["AggregationTemporality", "Int32"],
  ]),
  otel_metrics_summary: new Map([...COMMON, ["ValueAtQuantiles.Quantile", "Array(Float64)"], ["ValueAtQuantiles.Value", "Array(Float64)"]]),
  distributed_samples_v4: new Map([["metric_name", "String"], ["fingerprint", "UInt64"], ["unix_milli", "Int64"], ["value", "Float64"]]),
  distributed_time_series_v4: new Map([["metric_name", "String"], ["fingerprint", "UInt64"], ["unix_milli", "Int64"], ["labels", "String"], ["type", "String"]]),
};
mock.module("../../src/backend/otel/sources.js", () => ({ readColumns: async (clusterId, database, table) => TABLES[table] || new Map() }));

const metrics = await import("../../src/backend/otel/metrics.js");
const { forgetCachedColumns } = await import("../../src/backend/otel/sourceContext.js");

const common = {
  metricName: { column: "MetricName" },
  time: { column: "TimeUnix", unit: "auto" },
  service: { column: "ServiceName" },
  attributes: { column: "Attributes" },
  resource: { column: "ResourceAttributes" },
  unit: { column: "MetricUnit" },
  count: { column: "Count" },
  sum: { column: "Sum" },
};
const EXPORTER = {
  id: 1,
  name: "Exporter",
  clusterId: "c1",
  queryMode: "direct",
  mappings: [
    {
      part: "metrics.exponential_histogram",
      database: "otel",
      table: "otel_metrics_exponential_histogram",
      fields: {
        ...common,
        scale: { column: "Scale" },
        zeroCount: { column: "ZeroCount" },
        positiveOffset: { column: "PositiveOffset" },
        positiveBucketCounts: { column: "PositiveBucketCounts" },
        negativeBucketCounts: { column: "NegativeBucketCounts" },
        temporality: { column: "AggregationTemporality" },
      },
    },
    {
      part: "metrics.summary",
      database: "otel",
      table: "otel_metrics_summary",
      fields: { ...common, quantiles: { column: "ValueAtQuantiles.Quantile" }, quantileValues: { column: "ValueAtQuantiles.Value" } },
    },
  ],
};
const SIGNOZ = {
  id: 2,
  name: "SigNoz",
  clusterId: "c1",
  queryMode: "direct",
  mappings: [
    {
      part: "metrics.samples",
      database: "signoz",
      table: "distributed_samples_v4",
      fields: { metricName: { column: "metric_name" }, time: { column: "unix_milli", unit: "ms" }, value: { column: "value" }, seriesId: { column: "fingerprint" } },
    },
  ],
};
const RANGE = { from: "2026-12-01T00:00:00Z", to: "2026-12-01T06:00:00Z" };
const chartQuery = () => queries.find((query) => query.sql.includes("`m.value`"));

beforeEach(() => {
  queries.length = 0;
  temporality = 2;
  forgetCachedColumns();
});

describe("kinds and lists", () => {
  it("has the aggregations of the new types", () => {
    expect(metrics.chartKind({ type: "exponential_histogram" })).toBe("exp_histogram");
    expect(metrics.chartKind({ type: "summary" })).toBe("summary");
    expect(metrics.AGGREGATIONS.summary).toEqual(["p50", "p90", "p95", "p99", "avg", "rate"]);
  });

  it("lists a SigNoz summary once, by its name without the suffix", () => {
    const list = metrics.signozMetricList([
      { name: "rpc.latency.quantile", type: "Summary" },
      { name: "old_summary", type: "Summary" },
      { name: "rpc.latency.count", type: "Sum", monotonic: 1 },
    ]);
    expect(list.metrics.map((metric) => `${metric.name}:${metric.type}`)).toEqual(["old_summary:summary", "rpc.latency:summary", "rpc.latency.count:sum"]);
    expect(list.unsupported).toBe(0);
  });
});

describe("exponential histograms", () => {
  it("puts every series on the smallest scale and adds the buckets with sumMap", async () => {
    await metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "rpc.duration", type: "exponential_histogram" }, aggregation: "p90" });
    const { sql } = chartQuery();
    expect(sql).toContain("WITH (SELECT min(`Scale`)");
    expect(sql).toContain("floor((`PositiveOffset` + position) / exp2(`Scale` - m_scale))");
    expect(sql).toContain("arraySum(`NegativeBucketCounts`)");
    expect(sql).toContain("arrayReduce('sumMap'");
    expect(sql).toContain("sumMap(m_map.1, m_map.2) AS h_map");
  });

  it("adds up delta points with no window, and has no aggregate in an aggregate", async () => {
    temporality = 1;
    await metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "rpc.duration", type: "exponential_histogram" }, aggregation: "rate" });
    const { sql } = chartQuery();
    expect(sql).not.toContain("lagInFrame");
    expect(sql).not.toMatch(/sum\(m_count\) \/ \d/);
    expect(sql).toContain("sumMap(m_keys, m_values) AS m_map");
  });

  it("makes bounds that leave the gaps between buckets empty", () => {
    const buckets = metrics.expHistogramBucketsSql("h", "s");
    expect(buckets.bounds).toContain("[exp2(key * exp2(-s)), exp2((key + 1) * exp2(-s))]");
    expect(buckets.counts).toContain("arrayMap(count -> [0., count]");
  });
});

describe("summaries", () => {
  it("averages the quantile of the series for a percentile", async () => {
    await metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "rpc.latency", type: "summary" }, aggregation: "p99" });
    const { sql, params } = chartQuery();
    expect(params.m_quantile).toBe(0.99);
    expect(sql).toContain("has(`ValueAtQuantiles.Quantile`, {m_quantile:Float64})");
    expect(sql).toContain("avg(s_last) AS `m.value`");
    expect(sql).not.toContain("m_has_before");
  });

  it("reads the count and the sum as two counters for the average", async () => {
    await metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "rpc.latency", type: "summary" }, aggregation: "avg" });
    const { sql } = chartQuery();
    expect(sql).toContain("UNION ALL");
    expect(sql).toContain("sumIf(m_increase, m_name = 'sum') / sumIf(m_increase, m_name = 'count')");
    expect(sql).toContain("lagInFrame");
  });

  it("reads the series of one quantile label in SigNoz", async () => {
    const result = await metrics.queryMetric(SIGNOZ, { range: RANGE, metric: { name: "rpc.latency", type: "summary" }, aggregation: "p90" });
    const { sql, params } = chartQuery();
    expect(params.m_quantile).toBe("0.9");
    expect(params.m_names).toBe("['rpc.latency.quantile']");
    expect(sql).toContain("JSONExtractString(labels, 'quantile') = {m_quantile:String}");
    expect(result.metric.unit).toBe("ms");
  });

  it("uses the SigNoz count and sum for the rate", async () => {
    await metrics.queryMetric(SIGNOZ, { range: RANGE, metric: { name: "rpc.latency", type: "summary" }, aggregation: "rate" });
    const { sql, params } = chartQuery();
    expect(params.m_names).toBe("['rpc.latency.count']");
    expect(sql).toContain("sumIf(m_rate, m_name = 'rpc.latency.count')");
  });
});
