// SPDX-License-Identifier: Apache-2.0
// otelMetricHelpers.test.js - helpers of the Metrics page.

import { describe, expect, it } from "vitest";
import {
  aggregationLabel,
  aggregationsFor,
  TIME_WINDOW_LABEL,
  dashboardChart,
  filtersWithTimeWindowLabel,
  formatMetricValue,
  freeGridPosition,
  keyLabel,
  lineName,
  metricChartOption,
  rangeMinutes,
  readMetricQuery,
  searchMetrics,
  writeMetricQuery,
} from "../../src/frontend/components/otel/metricHelpers.js";

describe("choices in the URL", () => {
  it("writes and reads the same query", () => {
    const query = {
      sourceId: 3,
      range: { preset: "6h" },
      metric: { name: "http.server.duration", type: "histogram" },
      aggregation: "p95",
      filters: [{ scope: "resource", key: "k8s.pod.name", value: "a=b" }],
      groupBy: [{ scope: "service", key: "service.name" }],
    };
    const params = writeMetricQuery(query);
    expect(params.toString()).toBe(
      "source=3&range=6h&metric=http.server.duration&type=histogram&agg=p95&f=resource%3Ak8s.pod.name%3Da%3Db&g=service%3Aservice.name",
    );
    expect(readMetricQuery(params)).toEqual(query);
  });

  it("ignores an unknown type, a bad scope and a third group", () => {
    const query = readMetricQuery(new URLSearchParams("metric=cpu&type=profile&f=bad:k=v&g=label:a&g=label:b&g=label:c"));
    expect(query.metric).toBeNull();
    expect(query.filters).toEqual([]);
    expect(query.groupBy).toHaveLength(2);
  });
});

describe("new metric types", () => {
  it("knows exponential histograms and summaries", () => {
    expect(readMetricQuery(new URLSearchParams("metric=lat&type=summary")).metric).toEqual({ name: "lat", type: "summary" });
    expect(aggregationsFor({ type: "exponential_histogram" })).toEqual(["p50", "p90", "p95", "p99", "avg", "rate"]);
    expect(aggregationLabel("p99", "summary")).toBe("p99, average of the series");
    expect(aggregationLabel("rate", "exponential_histogram")).toBe("Count per second");
  });
});

describe("metric list", () => {
  const metrics = [
    { name: "process.memory.usage", type: "gauge", unit: "By", description: "Memory used" },
    { name: "http.server.duration", type: "histogram", unit: "ms", description: "Time to serve a request" },
  ];

  it("finds metrics by all words, in the name, type, unit or description", () => {
    expect(searchMetrics(metrics, "memory").map((metric) => metric.type)).toEqual(["gauge"]);
    expect(searchMetrics(metrics, "serve histogram")).toHaveLength(1);
    expect(searchMetrics(metrics, "")).toHaveLength(2);
  });

  it("gives each kind of metric its aggregations", () => {
    expect(aggregationsFor({ type: "gauge" })).toEqual(["avg", "min", "max", "sum", "last"]);
    expect(aggregationsFor({ type: "sum", monotonic: true })).toEqual(["rate", "increase"]);
    expect(aggregationsFor({ type: "sum", monotonic: false })).toEqual(["avg", "min", "max", "sum", "last"]);
    expect(aggregationsFor({ type: "histogram" })[0]).toBe("p50");
    expect(aggregationLabel("rate", "histogram")).toBe("Count per second");
    expect(aggregationLabel("rate", "sum")).toBe("Rate per second");
  });

  it("names keys with their scope when it is not clear", () => {
    expect(keyLabel({ key: "service.name", scope: "service" })).toBe("service.name");
    expect(keyLabel({ key: "k8s.pod.name", scope: "resource" })).toBe("k8s.pod.name (resource)");
  });
});

describe("values with units", () => {
  it("shows bytes, time, plain numbers and counts", () => {
    expect(formatMetricValue(1536, "By")).toBe("1.5 KiB");
    expect(formatMetricValue(3 * 1024 ** 3, "By")).toBe("3 GiB");
    expect(formatMetricValue(250, "ms")).toBe("250 ms");
    expect(formatMetricValue(1.5, "s")).toBe("1.5 s");
    expect(formatMetricValue(0.002, "s")).toBe("2 ms");
    expect(formatMetricValue(12345, "1")).toBe("12.3 k");
    expect(formatMetricValue(27.96, "{request}", true)).toBe("28 request/s");
    expect(formatMetricValue(null, "By")).toBe("-");
    expect(formatMetricValue(0, "ms")).toBe("0");
  });
});

describe("chart option", () => {
  const result = {
    metric: { name: "latency", type: "histogram", unit: "ms" },
    aggregation: "p99",
    groupBy: [{ scope: "label", key: "service.name" }],
    range: { from: "2026-12-01T00:00:00.000Z", to: "2026-12-01T00:03:00.000Z" },
    lines: [
      { groups: ["checkout", ""], points: [[1796083200000, 100], [1796083260000, null], [1796083320000, 500]], above: [1796083320000] },
      { groups: ["", ""], points: [[1796083200000, 50], [1796083260000, 60], [1796083320000, 70]], above: [] },
    ],
  };

  it("draws one line for each group, with a legend and the time range on the axis", () => {
    const option = metricChartOption(result, ["#111", "#222"], "#999");
    expect(option.series.map((series) => series.name)).toEqual(["checkout", "(empty)"]);
    expect(option.legend.type).toBe("scroll");
    expect(option.xAxis.min).toBe(Date.parse(result.range.from));
    expect(option.series[0].connectNulls).toBe(true);
    expect(option.yAxis.axisLabel.formatter(250)).toBe("250 ms");
  });

  it("says 'above' in the tooltip for a percentile in the last bucket", () => {
    const option = metricChartOption(result, ["#111"], "#999");
    const text = option.tooltip.formatter([
      { seriesIndex: 0, seriesName: "checkout", marker: "", value: [1796083320000, 500] },
      { seriesIndex: 1, seriesName: "(empty)", marker: "", value: [1796083320000, 70] },
    ]);
    expect(text).toContain("checkout: <b>above 500 ms</b>");
    expect(text).toContain("(empty): <b>70 ms</b>");
  });

  it("names a line without a group by the metric", () => {
    expect(lineName({ groups: ["", ""] }, [], "cpu")).toBe("cpu");
    expect(lineName({ groups: ["a", "b"] }, [{}, {}], "cpu")).toBe("a / b");
  });
});

describe("add to dashboard", () => {
  it("saves a multi line chart for the minutes of the page range, on a free place", () => {
    expect(rangeMinutes({ preset: "6h" })).toBe(360);
    expect(rangeMinutes({ from: "2026-12-01T00:00:00Z", to: "2026-12-01T02:00:00Z" })).toBe(120);
    expect(freeGridPosition([{ gridRow: 0, gridCol: 0 }, { gridRow: 0, gridCol: 1 }], 2)).toEqual({ row: 1, col: 0 });
    const chart = dashboardChart({
      result: { dashboardSql: "SELECT 1", metric: { unit: "By" } },
      name: "Memory",
      dashboardId: 4,
      minutes: 360,
      position: { row: 1, col: 0 },
    });
    expect(chart).toMatchObject({ chartType: "line", chartSubtype: "multi_line", gridRow: 1, sqlQuery: "SELECT 1" });
    expect(chart.config).toMatchObject({ time: "time", series: "series", value: "value", paramDefaults: { minutes: "360" } });
  });
});

describe("filtersWithTimeWindowLabel", () => {
  it("gives the minutes filter a clear label and keeps the other settings", () => {
    const result = filtersWithTimeWindowLabel({ region: { order: 1 }, minutes: { order: 2 } });
    expect(result).toEqual({ region: { order: 1 }, minutes: { order: 2, label: TIME_WINDOW_LABEL } });
  });

  it("works on a dashboard with no filter settings", () => {
    expect(filtersWithTimeWindowLabel(null)).toEqual({ minutes: { label: TIME_WINDOW_LABEL } });
  });

  it("keeps a label that is already there", () => {
    expect(filtersWithTimeWindowLabel({ minutes: { label: "Window" } })).toBeNull();
  });
});
