// SPDX-License-Identifier: Apache-2.0
// otelTraceHelpers.test.js - helpers of the Traces pages.

import { describe, expect, it } from "vitest";
import {
  formatDurationMs,
  formatPercent,
  formatRate,
  hasLonePoints,
  rangeForRequest,
  rangeLabel,
  rateUnit,
  readTraceQuery,
  redOptions,
  traceSummary,
  waterfallHeight,
  waterfallOption,
  waterfallRows,
  writeTraceQuery,
} from "../../src/frontend/components/otel/traceHelpers.js";

function span(spanId, parentSpanId, startMs, durationMs, extra = {}) {
  return {
    spanId,
    parentSpanId,
    startNs: String(BigInt(startMs) * 1000000n),
    durationNs: durationMs * 1e6,
    service: "svc",
    name: spanId,
    status: "unset",
    ...extra,
  };
}

describe("filters in the URL", () => {
  it("writes and reads the same query", () => {
    const query = {
      sourceId: 3,
      range: { preset: "6h" },
      filters: {
        service: "payment",
        name: "Charge",
        kind: "server",
        status: "error",
        minDurationMs: 50,
        maxDurationMs: null,
        rootOnly: true,
        attributes: [
          { key: "http.route", value: "/a=b", resource: false },
          { key: "k8s.pod.name", value: "p-1", resource: true },
        ],
      },
      chart: { open: true, measure: "p95", groupBy: { scope: "attribute", key: "http.route" } },
    };
    const params = writeTraceQuery(query);
    expect(params.toString()).toBe(
      "source=3&range=6h&service=payment&name=Charge&kind=server&status=error&min=50&root=1&sa=http.route%3D%2Fa%3Db&ra=k8s.pod.name%3Dp-1&chart=1&cm=p95&cg=attribute%3Ahttp.route",
    );
    expect(readTraceQuery(params)).toEqual({ ...query, filters: { ...query.filters, maxDurationMs: null } });
  });

  it("prefers a custom range to a preset", () => {
    const params = new URLSearchParams("range=1h&from=2026-12-01T00:00:00Z&to=2026-12-01T01:00:00Z");
    expect(readTraceQuery(params).range).toEqual({ from: "2026-12-01T00:00:00Z", to: "2026-12-01T01:00:00Z" });
  });

  it("ignores an unknown preset and bad attribute text", () => {
    const query = readTraceQuery(new URLSearchParams("range=99y&sa=novalue&sa==x"));
    expect(query.range).toEqual({});
    expect(query.filters.attributes).toEqual([]);
  });
});

describe("time range", () => {
  const now = new Date("2026-12-01T12:00:00Z");

  it("ends a preset now", () => {
    expect(rangeForRequest({ preset: "15m" }, now)).toEqual({ from: "2026-12-01T11:45:00.000Z", to: "2026-12-01T12:00:00.000Z" });
  });

  it("gives no range for the default", () => {
    expect(rangeForRequest({}, now)).toEqual({});
  });

  it("names the range", () => {
    expect(rangeLabel({ preset: "24h" }, 60)).toBe("Last 24 hours");
    expect(rangeLabel({}, 60)).toBe("Last 1 hour");
    expect(rangeLabel({}, 45)).toBe("Last 45 minutes");
    expect(rangeLabel({ from: "a", to: "b" }, 60)).toBe("Custom range");
  });
});

describe("numbers as text", () => {
  it("shows durations in a short unit", () => {
    expect(formatDurationMs(0)).toBe("0");
    expect(formatDurationMs(0.25)).toBe("250 µs");
    expect(formatDurationMs(12.345)).toBe("12.3 ms");
    expect(formatDurationMs(1534)).toBe("1.53 s");
    expect(formatDurationMs(125000)).toBe("2 min 5 s");
    expect(formatDurationMs(null)).toBe("-");
  });

  it("shows percentages", () => {
    expect(formatPercent(1, 3)).toBe("33%");
    expect(formatPercent(0, 3)).toBe("0%");
    expect(formatPercent(1, 10000)).toBe("<0.1%");
    expect(formatPercent(1, 0)).toBe("-");
  });

  it("uses one rate unit for all values", () => {
    expect(rateUnit([0.2, 0.5])).toBe("min");
    expect(rateUnit([0.2, 3])).toBe("s");
    expect(formatRate(0.5, "min")).toBe("30/min");
    expect(formatRate(12.345, "s")).toBe("12.3/s");
    expect(formatRate(0.0001, "s")).toBe("<0.01/s");
    expect(formatRate(0, "min")).toBe("0/min");
  });
});

describe("waterfallRows", () => {
  it("puts each span under its parent, children in start order", () => {
    const rows = waterfallRows([span("root", "", 100, 50), span("b", "root", 120, 10), span("a", "root", 110, 5), span("a1", "a", 111, 1)]);
    expect(rows.map((row) => [row.span.spanId, row.depth])).toEqual([["root", 0], ["b", 1], ["a", 1], ["a1", 2]]);
  });

  it("measures offsets from the first span", () => {
    const rows = waterfallRows([span("root", "", 100, 50), span("child", "root", 125, 10)]);
    expect(rows[1].offsetMs).toBe(25);
    expect(rows[1].durationMs).toBe(10);
  });

  it("shows a span with a missing parent as a root", () => {
    const rows = waterfallRows([span("x", "gone", 100, 1), span("y", "", 101, 1)]);
    expect(rows.map((row) => row.depth)).toEqual([0, 0]);
  });

  it("does not loop on spans that are their own ancestors", () => {
    const rows = waterfallRows([span("a", "b", 100, 1), span("b", "a", 101, 1)]);
    expect(rows).toHaveLength(2);
  });

  it("handles a chain deeper than the call stack", () => {
    const spans = Array.from({ length: 20000 }, (_, index) => span(`s${index}`, index ? `s${index - 1}` : "", 100 + index, 1));
    const rows = waterfallRows(spans);
    expect(rows).toHaveLength(20000);
    expect(rows.at(-1).depth).toBe(19999);
  });

  it("sums up the trace", () => {
    const rows = waterfallRows([span("root", "", 100, 50, { service: "a" }), span("c", "root", 140, 30, { service: "b", status: "error" })]);
    expect(traceSummary(rows)).toEqual({ spans: 2, durationMs: 70, services: 2, errors: 1 });
  });
});

describe("waterfall chart", () => {
  const colors = { palette: ["#111", "#222"], errorColor: "#f00", textColor: "#000", mutedColor: "#888" };

  it("shows a scroll bar only for many rows", () => {
    const few = waterfallRows([span("root", "", 100, 50)]);
    const many = waterfallRows(Array.from({ length: 100 }, (_, index) => span(`s${index}`, index ? "s0" : "", 100 + index, 1)));
    expect(waterfallOption(few, colors).dataZoom).toEqual([]);
    expect(waterfallOption(many, colors).dataZoom[0].endValue).toBe(29);
    expect(waterfallHeight(100)).toBe(30 * 22 + 48);
    expect(waterfallHeight(1)).toBe(3 * 22 + 48);
  });
});

describe("RED charts", () => {
  it("shows a dot only when a point has no neighbours", () => {
    expect(hasLonePoints([1, 2, 3])).toBe(false);
    expect(hasLonePoints([null, 2, null])).toBe(true);
    expect(hasLonePoints([2, null, null])).toBe(true);
  });

  it("gives rates per step and the error rate in percent", () => {
    const points = [
      { time: 0, requests: 120, errors: 6, p50: 1, p90: 2, p99: 3 },
      { time: 60000, requests: 0, errors: 0, p50: null, p90: null, p99: null },
    ];
    const options = redOptions(points, 60, ["#1", "#2", "#3", "#4"], "#f00");
    expect(options.requests.series[0].data).toEqual([[0, 2], [60000, 0]]);
    expect(options.errors.series[0].data).toEqual([[0, 5], [60000, null]]);
    expect(options.durations.series.map((series) => series.name)).toEqual(["p50", "p90", "p99"]);
  });
});
