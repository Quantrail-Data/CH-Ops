// SPDX-License-Identifier: Apache-2.0
// otelMetrics.test.js - Unit tests for the metric queries (otel/metrics.js)
// and the histogram percentiles (otel/histogram.js).
//
// ClickHouse is replaced by a fake runOtelQuery that keeps each query and
// answers from the SQL text.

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

const METRIC_COMMON = [
  ["ServiceName", "LowCardinality(String)"],
  ["MetricName", "String"],
  ["MetricUnit", "String"],
  ["MetricDescription", "String"],
  ["Attributes", "Map(LowCardinality(String), String)"],
  ["ResourceAttributes", "Map(LowCardinality(String), String)"],
  ["TimeUnix", "DateTime"],
];
const TABLES = {
  otel_metrics_gauge: new Map([...METRIC_COMMON, ["Value", "Float64"]]),
  otel_metrics_sum: new Map([...METRIC_COMMON, ["Value", "Float64"], ["AggregationTemporality", "Int32"], ["IsMonotonic", "Bool"]]),
  otel_metrics_histogram: new Map([
    ...METRIC_COMMON,
    ["Count", "UInt64"],
    ["Sum", "Float64"],
    ["BucketCounts", "Array(UInt64)"],
    ["ExplicitBounds", "Array(Float64)"],
    ["AggregationTemporality", "Int32"],
  ]),
  distributed_samples_v4: new Map([
    ["metric_name", "LowCardinality(String)"],
    ["fingerprint", "UInt64"],
    ["unix_milli", "Int64"],
    ["value", "Float64"],
    ["temporality", "LowCardinality(String)"],
  ]),
  distributed_time_series_v4: new Map([
    ["metric_name", "LowCardinality(String)"],
    ["fingerprint", "UInt64"],
    ["unix_milli", "Int64"],
    ["labels", "String"],
    ["type", "LowCardinality(String)"],
    ["unit", "LowCardinality(String)"],
    ["temporality", "LowCardinality(String)"],
    ["is_monotonic", "Bool"],
  ]),
};
const seenTables = [];

mock.module("../../src/backend/otel/sources.js", () => ({
  readColumns: async (clusterId, database, table) => {
    seenTables.push(`${database}.${table}`);
    return TABLES[table] || new Map();
  },
}));

const metrics = await import("../../src/backend/otel/metrics.js");
const histogram = await import("../../src/backend/otel/histogram.js");
const { forgetCachedColumns } = await import("../../src/backend/otel/sourceContext.js");

const exporterFields = (extra) => ({
  metricName: { column: "MetricName" },
  time: { column: "TimeUnix", unit: "auto" },
  service: { column: "ServiceName" },
  attributes: { column: "Attributes" },
  resource: { column: "ResourceAttributes" },
  unit: { column: "MetricUnit" },
  description: { column: "MetricDescription" },
  ...extra,
});

const EXPORTER = {
  id: 1,
  name: "Exporter",
  clusterId: "c1",
  queryMode: "direct",
  mappings: [
    { part: "metrics.gauge", baseMappingId: "otel-exporter-metrics-gauge", database: "otel", table: "otel_metrics_gauge", fields: exporterFields({ value: { column: "Value" } }) },
    {
      part: "metrics.sum",
      baseMappingId: "otel-exporter-metrics-sum",
      database: "otel",
      table: "otel_metrics_sum",
      fields: exporterFields({ value: { column: "Value" }, temporality: { column: "AggregationTemporality" }, isMonotonic: { column: "IsMonotonic" } }),
    },
    {
      part: "metrics.histogram",
      baseMappingId: "otel-exporter-metrics-histogram",
      database: "otel",
      table: "otel_metrics_histogram",
      fields: exporterFields({
        count: { column: "Count" },
        sum: { column: "Sum" },
        bucketCounts: { column: "BucketCounts" },
        bounds: { column: "ExplicitBounds" },
        temporality: { column: "AggregationTemporality" },
      }),
    },
  ],
};

// All SigNoz tables in one database, as some installs have them.
const SIGNOZ = {
  id: 2,
  name: "SigNoz",
  clusterId: "c1",
  queryMode: "direct",
  mappings: [
    {
      part: "metrics.samples",
      baseMappingId: "signoz-metrics-v4",
      database: "signoz",
      table: "distributed_samples_v4",
      fields: {
        metricName: { column: "metric_name" },
        time: { column: "unix_milli", unit: "ms" },
        value: { column: "value" },
        seriesId: { column: "fingerprint" },
        temporality: { column: "temporality" },
      },
    },
  ],
};

const RANGE = { from: "2026-12-01T00:00:00Z", to: "2026-12-01T06:00:00Z" };

beforeEach(() => {
  queries.length = 0;
  seenTables.length = 0;
  answer = () => [];
  forgetCachedColumns();
});

describe("percentileFromBuckets", () => {
  const bounds = [10, 20, 50];

  it("interpolates inside the bucket that holds the percentile", () => {
    // 10 values up to 10, 10 up to 20, 20 up to 50, none above.
    expect(histogram.percentileFromBuckets(bounds, [10, 10, 20, 0], 0.5)).toEqual({ value: 20, above: false });
    expect(histogram.percentileFromBuckets(bounds, [10, 10, 20, 0], 0.75)).toEqual({ value: 35, above: false });
    expect(histogram.percentileFromBuckets(bounds, [10, 10, 20, 0], 0.1)).toEqual({ value: 4, above: false });
  });

  it("says when the percentile is above the last bound", () => {
    expect(histogram.percentileFromBuckets(bounds, [1, 1, 1, 7], 0.9)).toEqual({ value: 50, above: true });
  });

  it("skips empty buckets and gives null with no counts", () => {
    expect(histogram.percentileFromBuckets(bounds, [0, 0, 4, 0], 0.5)).toEqual({ value: 35, above: false });
    expect(histogram.percentileFromBuckets(bounds, [0, 0, 0, 0], 0.5)).toBeNull();
    expect(histogram.percentileFromBuckets([], [5], 0.5)).toBeNull();
  });

  it("starts the first bucket at 0, or at its bound when that is below 0", () => {
    expect(histogram.percentileFromBuckets([100], [10, 0], 0.5)).toEqual({ value: 50, above: false });
    expect(histogram.percentileFromBuckets([-5, 5], [10, 0, 0], 0.5)).toEqual({ value: -5, above: false });
  });

  it("turns Prometheus le counts into counts for each bucket", () => {
    expect(histogram.countsFromCumulative([5, 20, 45, 45, 50])).toEqual([5, 15, 25, 0, 5]);
  });

  it("builds one SQL expression that uses the same rule", () => {
    const sql = histogram.percentileSql("b", "c", 0.95);
    expect(sql.value).toContain("arrayCumSum(c) AS h_cumulative");
    expect(sql.value).toContain("* 0.95");
    expect(sql.above).toBe("(length(b) > 0 AND h_index > length(b))");
  });
});

describe("chart helpers", () => {
  it("chooses at most 500 points: 10 s for 15 minutes, 30 minutes for 7 days", () => {
    expect(metrics.metricStepSeconds(0, 15 * 60 * 1000)).toBe(10);
    expect(metrics.metricStepSeconds(0, 6 * 3600 * 1000)).toBe(60);
    expect(metrics.metricStepSeconds(0, 7 * 24 * 3600 * 1000)).toBe(1800);
  });

  it("knows delta temporality in the words of both schemas", () => {
    expect(metrics.isDeltaTemporality(1)).toBe(true);
    expect(metrics.isDeltaTemporality("Delta")).toBe(true);
    expect(metrics.isDeltaTemporality("2")).toBe(false);
    expect(metrics.isDeltaTemporality("Cumulative")).toBe(false);
  });

  it("shows a sum that is not monotonic like a gauge", () => {
    expect(metrics.chartKind({ type: "sum", monotonic: true })).toBe("counter");
    expect(metrics.chartKind({ type: "sum", monotonic: false })).toBe("gauge");
    expect(metrics.chartKind({ type: "histogram" })).toBe("histogram");
  });

  it("finds the SigNoz series table next to the samples table", () => {
    expect(metrics.seriesTableName("distributed_samples_v4")).toBe("distributed_time_series_v4");
    expect(metrics.seriesTableName("samples_v4")).toBe("time_series_v4");
    expect(metrics.seriesTableName("my_samples", "signoz_metrics.distributed_time_series_v4")).toBe("distributed_time_series_v4");
  });

  it("makes one SigNoz histogram from its _bucket, _count and _sum metrics", () => {
    const list = metrics.signozMetricList([
      { name: "latency_bucket", type: "Histogram", unit: "ms" },
      { name: "latency_count", type: "Histogram" },
      { name: "latency_sum", type: "Histogram" },
      { name: "memory", type: "Gauge", unit: "By" },
      { name: "requests", type: "Sum", monotonic: 1 },
      { name: "sizes", type: "ExponentialHistogram" },
    ]);
    expect(list.metrics.map((metric) => [metric.name, metric.type])).toEqual([
      ["latency", "histogram"],
      ["memory", "gauge"],
      ["requests", "sum"],
    ]);
    expect(list.unsupported).toBe(1);
  });

  it("gives each line a point for every step, null where there is no data", () => {
    const rows = [
      { "m.time": 60, "m.g0": "a", "m.g1": "", "m.value": 1, "m.above": 0 },
      { "m.time": 180, "m.g0": "a", "m.g1": "", "m.value": 3, "m.above": 1 },
      { "m.time": 60, "m.g0": "b", "m.g1": "", "m.value": null, "m.above": 0 },
    ];
    const lines = metrics.chartLines(rows, 60000, 240000, 60);
    expect(lines[0]).toEqual({ groups: ["a", ""], points: [[60000, 1], [120000, null], [180000, 3]], above: [180000] });
    expect(lines[1].points).toEqual([[60000, null], [120000, null], [180000, null]]);
  });

  it("makes the dashboard SQL follow the time: the last {minutes} minutes", () => {
    const sql = metrics.dashboardSql(
      "SELECT 1 FROM t WHERE x >= {otel_from:DateTime64(9, 'UTC')} AND x < {otel_to:DateTime64(9, 'UTC')} AND b >= {m_from:DateTime64(9, 'UTC')} AND n = {m_name:String}",
      { otel_from: "a", otel_to: "b", m_from: "c", m_name: "cpu" },
      60,
    );
    expect(sql).toContain("(now64(9) - toIntervalSecond({minutes:UInt32} * 60 + 60))");
    expect(sql).toContain("x < now64(9)");
    expect(sql).toContain("(now64(9) - toIntervalMinute({minutes:UInt32}))");
    expect(sql).toContain("n = 'cpu'");
    expect(sql).toContain("AS series");
  });
});

describe("listMetrics", () => {
  it("reads each exporter table and sorts the metrics by name", async () => {
    answer = (sql) => {
      if (sql.includes("otel_metrics_gauge")) return [{ "m.name": "memory", unit: "By", description: "Memory" }];
      if (sql.includes("otel_metrics_sum")) return [{ "m.name": "requests", unit: "1", temporality: "2", monotonic: 1 }];
      return [{ "m.name": "latency", unit: "ms" }];
    };
    const result = await metrics.listMetrics(EXPORTER, { range: RANGE });
    expect(result.metrics.map((metric) => `${metric.name}:${metric.type}`)).toEqual(["latency:histogram", "memory:gauge", "requests:sum"]);
    expect(result.metrics[2].monotonic).toBe(true);
    // The time filter is on the column as stored, so ClickHouse can use the sort key.
    expect(queries[0].sql).toContain("`TimeUnix` >= ");
  });

  it("reads the SigNoz series table from the database of the samples table", async () => {
    answer = () => [{ "m.name": "memory", type: "Gauge", unit: "By" }];
    const result = await metrics.listMetrics(SIGNOZ, { range: RANGE });
    expect(result.metrics).toHaveLength(1);
    expect(seenTables).toContain("signoz.distributed_time_series_v4");
    expect(queries[0].sql).toContain("`signoz`.`distributed_time_series_v4`");
  });
});

describe("queryMetric", () => {
  const timeAnswer = (describeRow) => (sql) => {
    if (sql.includes("count() AS points") || sql.includes("GROUP BY name")) return [describeRow];
    return [{ "m.time": Date.parse(RANGE.from) / 1000, "m.g0": "", "m.g1": "", "m.value": 5, "m.above": 0 }];
  };

  it("draws a gauge with the chosen aggregation and sends values as parameters", async () => {
    answer = timeAnswer({ temporality: "", monotonic: 1, unit: "By", points: 10 });
    const result = await metrics.queryMetric(EXPORTER, {
      range: RANGE,
      metric: { name: "memory", type: "gauge" },
      aggregation: "max",
      filters: [{ key: "pod", scope: "resource", value: "a'b" }],
    });
    const chart = queries.at(-1);
    expect(chart.sql).toContain("max(s_max)");
    expect(chart.sql).not.toContain("a'b");
    expect(Object.values(chart.params)).toContain("a'b");
    expect(result.stepSeconds).toBe(60);
    expect(result.lines[0].points[0]).toEqual([Date.parse(RANGE.from), 5]);
    expect(result.aggregations).toEqual(["avg", "min", "max", "sum", "last"]);
  });

  it("reads one more step for a cumulative counter, to know the first increase", async () => {
    answer = timeAnswer({ temporality: "2", monotonic: 1, unit: "1", points: 10 });
    await metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "requests", type: "sum" } });
    const chart = queries.at(-1);
    expect(chart.sql).toContain("lagInFrame(s_last)");
    expect(chart.sql).toContain("sum(m_rate)");
    expect(chart.params.otel_from).toBe("2026-11-30 23:59:00.000000000");
    expect(chart.params.m_from).toBe("2026-12-01 00:00:00.000000000");
  });

  it("adds up a delta counter without a window", async () => {
    answer = timeAnswer({ temporality: "1", monotonic: 1, unit: "1", points: 10 });
    await metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "requests", type: "sum" }, aggregation: "increase" });
    expect(queries.at(-1).sql).not.toContain("lagInFrame");
    expect(queries.at(-1).params.otel_from).toBe("2026-12-01 00:00:00.000000000");
  });

  it("computes a histogram percentile in SQL", async () => {
    answer = timeAnswer({ temporality: "2", monotonic: 1, unit: "ms", points: 10 });
    await metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "latency", type: "histogram" }, aggregation: "p95" });
    expect(queries.at(-1).sql).toContain("sumForEach(m_counts)");
    expect(queries.at(-1).sql).toContain("* 0.95");
  });

  it("adds up a delta histogram with no aggregate inside an aggregate", async () => {
    answer = timeAnswer({ temporality: "1", monotonic: 1, unit: "ms", points: 10 });
    await metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "latency", type: "histogram" }, aggregation: "rate" });
    // "sum(m_count) / step" after "sum(m_count) AS m_count" is an error in ClickHouse.
    expect(queries.at(-1).sql).not.toMatch(/sum\(m_count\) \/ \d/);
    expect(queries.at(-1).sql).toMatch(/m_count \/ \d+ AS m_rate/);
  });

  it("reads the SigNoz _bucket metric for a percentile, with the le label", async () => {
    answer = (sql) => {
      if (sql.includes("GROUP BY name")) return [{ name: "latency_bucket", temporality: "Cumulative", monotonic: 1, unit: "ms" }];
      return [];
    };
    await metrics.queryMetric(SIGNOZ, {
      range: RANGE,
      metric: { name: "latency", type: "histogram" },
      aggregation: "p50",
      groupBy: [{ key: "service.name", scope: "label" }],
    });
    const chart = queries.at(-1);
    expect(chart.params.m_names).toBe("['latency_bucket']");
    expect(chart.sql).toContain("JSONExtractString(labels, 'le')");
    expect(chart.sql).toContain(`LIMIT 51`);
  });

  it("joins two subqueries, because ClickHouse refuses a Distributed table joined to a Distributed subquery", async () => {
    answer = (sql) => (sql.includes("GROUP BY name") ? [{ name: "memory", temporality: "Unspecified", monotonic: 0, unit: "By" }] : []);
    await metrics.queryMetric(SIGNOZ, { range: RANGE, metric: { name: "memory", type: "gauge" } });
    const chart = queries.at(-1).sql;
    expect(chart).toMatch(/\) AS samples\s+INNER JOIN \(/);
    expect(chart).not.toMatch(/FROM `signoz`\.`distributed_samples_v4`\s+INNER JOIN/);
  });

  it("refuses an aggregation that does not fit the metric, and a wrong scope", async () => {
    answer = timeAnswer({ temporality: "", monotonic: 1, unit: "", points: 10 });
    await expect(metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "memory", type: "gauge" }, aggregation: "p99" })).rejects.toThrow(
      "the aggregation must be one of avg, min, max, sum, last",
    );
    await expect(
      metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "memory", type: "gauge" }, filters: [{ key: "a", scope: "label", value: "b" }] }),
    ).rejects.toThrow("The scope of a filter must be one of service, attribute, resource");
  });

  it("says when the metric has no data in the time range", async () => {
    answer = () => [{ points: 0 }];
    await expect(metrics.queryMetric(EXPORTER, { range: RANGE, metric: { name: "gone", type: "gauge" } })).rejects.toThrow("has no data in this time range");
  });
});
