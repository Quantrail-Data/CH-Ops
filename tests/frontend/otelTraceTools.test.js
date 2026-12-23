// SPDX-License-Identifier: Apache-2.0
// otelTraceTools.test.js - collapse, error steps and the chart choices of the
// Traces and Logs pages.

import { describe, expect, it } from "vitest";
import { ancestorIds, criticalPath, errorSpanIds, visibleRows, waterfallOption, waterfallRows } from "../../src/frontend/components/otel/traceHelpers.js";
import { groupChoice, groupFromChoice, readChartQuery, SPAN_MEASURES, writeChartQuery } from "../../src/frontend/components/otel/signalChartHelpers.js";

// root
//   a
//     a1 (error)
//     a2
//   b (error)
const span = (spanId, parentSpanId, startNs, status = "ok") => ({ spanId, parentSpanId, startNs: String(startNs), durationNs: 1000, service: "s", name: spanId, status });
const rows = waterfallRows([span("root", "", 0), span("a", "root", 1), span("a1", "a", 2, "error"), span("a2", "a", 3), span("b", "root", 4, "error")]);

describe("collapse", () => {
  it("hides the spans under a collapsed span and counts them", () => {
    const shown = visibleRows(rows, new Set(["a"]));
    expect(shown.map((row) => row.span.spanId)).toEqual(["root", "a", "b"]);
    expect(shown[1]).toMatchObject({ collapsed: true, hiddenCount: 2 });
    expect(visibleRows(rows, new Set(["root"])).map((row) => row.span.spanId)).toEqual(["root"]);
    // A span without children cannot hide anything.
    expect(visibleRows(rows, new Set(["b"]))).toHaveLength(5);
    expect(visibleRows(rows, new Set())).toBe(rows);
  });

  it("marks a collapsed span in its label", () => {
    const option = waterfallOption(visibleRows(rows, new Set(["a"])), { palette: ["#111"], errorColor: "red", textColor: "#000", mutedColor: "#888" });
    expect(option.yAxis.data[1].trim()).toBe("▸ s: a (+2)");
  });

  it("finds the parents of a span, to open them", () => {
    expect(ancestorIds(rows, "a1")).toEqual(["a", "root"]);
    expect(ancestorIds(rows, "root")).toEqual([]);
  });

  it("lists the error spans in the order of the waterfall", () => {
    expect(errorSpanIds(rows)).toEqual(["a1", "b"]);
  });
});

describe("chart choices", () => {
  it("reads a group of an attribute, and ignores an attribute group with no key", () => {
    expect(readChartQuery(new URLSearchParams("chart=1&cm=p99&cg=attribute:http.route"), SPAN_MEASURES)).toEqual({
      open: true,
      measure: "p99",
      groupBy: { scope: "attribute", key: "http.route" },
    });
    expect(readChartQuery(new URLSearchParams("cg=attribute"), SPAN_MEASURES).groupBy).toBeNull();
    expect(readChartQuery(new URLSearchParams("cm=bad"), SPAN_MEASURES).measure).toBe("count");
  });

  it("writes nothing for a closed chart", () => {
    expect(writeChartQuery(new URLSearchParams("source=1"), { open: false, measure: "p99" }).toString()).toBe("source=1");
  });

  it("turns a group into a select value and back", () => {
    expect(groupChoice({ scope: "resource", key: "k8s.pod.name" })).toBe("resource:k8s.pod.name");
    expect(groupFromChoice("resource:k8s.pod.name")).toEqual({ scope: "resource", key: "k8s.pod.name" });
    expect(groupFromChoice("service")).toEqual({ scope: "service", key: "" });
    expect(groupFromChoice("")).toBeNull();
  });
});

describe("critical path", () => {
  // A span from "start" to "end" milliseconds.
  const timed = (spanId, parentSpanId, start, end) => ({ spanId, parentSpanId, startNs: String(start * 1e6), durationNs: (end - start) * 1e6, service: "s", name: spanId, status: "ok" });
  const path = (spans) => [...criticalPath(waterfallRows(spans))].sort();

  it("takes all calls that run one after another", () => {
    expect(path([timed("root", "", 0, 100), timed("a", "root", 0, 30), timed("b", "root", 30, 60), timed("c", "root", 60, 90)])).toEqual(["a", "b", "c", "root"]);
  });

  it("takes only the call that ends last of calls at the same time", () => {
    expect(path([timed("root", "", 0, 100), timed("long", "root", 10, 90), timed("short", "root", 10, 50)])).toEqual(["long", "root"]);
  });

  it("goes down into the children of a span on the path", () => {
    expect(path([timed("root", "", 0, 100), timed("a", "root", 0, 90), timed("a1", "a", 50, 85), timed("a2", "a", 0, 20)])).toEqual(["a", "a1", "a2", "root"]);
  });

  it("counts a child that ends after its parent only up to the end of the parent", () => {
    expect(path([timed("root", "", 0, 50), timed("late", "root", 10, 80), timed("early", "root", 0, 5)])).toEqual(["early", "late", "root"]);
  });

  it("dims the bars that are not on the path", () => {
    const rows = waterfallRows([timed("root", "", 0, 100), timed("long", "root", 10, 90), timed("short", "root", 10, 50)]);
    const option = waterfallOption(rows, { palette: ["#111"], errorColor: "red", textColor: "#000", mutedColor: "#888", criticalIds: criticalPath(rows) });
    const api = { value: (index) => [0, 10, 50][index], coord: ([x, y]) => [x, y], size: () => [0, 10] };
    const bar = option.series[0].renderItem({ dataIndex: rows.findIndex((row) => row.span.spanId === "short") }, api);
    expect(bar.children[0].style.opacity).toBe(0.25);
  });
});

