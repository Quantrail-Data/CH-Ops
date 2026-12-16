// SPDX-License-Identifier: Apache-2.0
// otelLogHelpers.test.js - helpers of the Logs page.

import { describe, expect, it } from "vitest";
import {
  MAX_KEPT_LINES,
  SEVERITIES,
  histogramOption,
  LIVE_MAX_FAILURES_IN_ROW,
  lineId,
  liveTailErrorAction,
  mergeTailLines,
  readLogQuery,
  rowKeys,
  severityColors,
  tailCursor,
  traceSourceFor,
  writeLogQuery,
} from "../../src/frontend/components/otel/logHelpers.js";

const line = (timeNs, key, extra = {}) => ({ timeNs, key, body: `${timeNs}:${key}`, ...extra });

describe("filters in the URL", () => {
  it("writes and reads the same query", () => {
    const query = {
      sourceId: 2,
      range: { from: "2026-12-01T00:00:00Z", to: "2026-12-01T01:00:00Z" },
      filters: {
        service: "payment",
        severities: ["error", "warn"],
        text: "timed out",
        traceId: "ab12",
        spanId: "",
        attributes: [{ key: "route", value: "GET /", resource: false }],
      },
      chart: { open: false, measure: "count", groupBy: null },
    };
    const params = writeLogQuery(query);
    expect(params.toString()).toBe(
      "source=2&from=2026-12-01T00%3A00%3A00Z&to=2026-12-01T01%3A00%3A00Z&service=payment&severity=error%2Cwarn&q=timed+out&trace=ab12&sa=route%3DGET+%2F",
    );
    expect(readLogQuery(params)).toEqual(query);
  });

  it("keeps the chart in the URL only when it is open", () => {
    const params = writeLogQuery({ sourceId: 1, chart: { open: true, measure: "rate", groupBy: { scope: "severity", key: "" } } });
    expect(params.toString()).toBe("source=1&chart=1&cm=rate&cg=severity");
    expect(readLogQuery(params).chart).toEqual({ open: true, measure: "rate", groupBy: { scope: "severity", key: "" } });
    expect(readLogQuery(new URLSearchParams("cm=p99")).chart).toEqual({ open: false, measure: "count", groupBy: null });
  });

  it("ignores an unknown severity and a bad source", () => {
    const query = readLogQuery(new URLSearchParams("source=x&severity=error,loud"));
    expect(query.sourceId).toBeNull();
    expect(query.filters.severities).toEqual(["error"]);
  });
});

describe("live tail lines", () => {
  it("puts new lines on top and does not add a line twice", () => {
    const lines = [line("20", "a"), line("10", "b")];
    const merged = mergeTailLines(lines, [line("30", "c"), line("20", "a")]);
    expect(merged.map(lineId)).toEqual(["30::c", "20::a", "10::b"]);
  });

  it("keeps a line of another service with the same time and text", () => {
    const lines = [line("20", "a", { service: "kafka" })];
    const merged = mergeTailLines(lines, [line("20", "a", { service: "cart" })]);
    expect(merged.map(lineId)).toEqual(["20:cart:a", "20:kafka:a"]);
  });

  it("keeps at most the newest lines", () => {
    const lines = Array.from({ length: MAX_KEPT_LINES }, (_, index) => line(String(index), "old"));
    const merged = mergeTailLines(lines, [line("x", "new")]);
    expect(merged).toHaveLength(MAX_KEPT_LINES);
    expect(merged[0].key).toBe("new");
  });

  it("starts the next refresh at the newest line, with the keys at that time", () => {
    expect(tailCursor([line("20", "a"), line("20", "b"), line("10", "c")])).toEqual({ afterNs: "20", afterKeys: ["a", "b"] });
    expect(tailCursor([])).toEqual({ afterNs: null, afterKeys: [] });
  });
});

describe("traceSourceFor", () => {
  const withParts = (id, parts) => ({ id, mappings: parts.map((part) => ({ part })) });

  it("uses the same source when it has traces, else the first one with traces", () => {
    const both = withParts(1, ["logs", "traces"]);
    const logsOnly = withParts(2, ["logs"]);
    const tracesOnly = withParts(3, ["traces"]);
    expect(traceSourceFor(both, [both, tracesOnly])).toBe(both);
    expect(traceSourceFor(logsOnly, [logsOnly, tracesOnly])).toBe(tracesOnly);
    expect(traceSourceFor(logsOnly, [logsOnly])).toBeNull();
  });
});

describe("histogram", () => {
  it("stacks only the severities that have lines, with their colors", () => {
    const colors = severityColors((name, fallback) => fallback);
    expect(Object.keys(colors)).toEqual(SEVERITIES);
    const option = histogramOption(
      [
        { time: 0, counts: { info: 2 } },
        { time: 60000, counts: { error: 1, info: 1 } },
      ],
      60,
      colors,
    );
    expect(option.series.map((series) => series.name)).toEqual(["error", "info"]);
    expect(option.series[1].data).toEqual([[30000, 2], [90000, 1]]);
    expect(option.series[0].itemStyle.color).toBe(colors.error);
    expect(option.xAxis.max).toBe(120000);
    expect(option.brush.brushType).toBe("lineX");
  });
});

describe("live tail after a failed refresh", () => {
  const serverError = Object.assign(new Error("Timeout exceeded"), { status: 502, data: {} });

  it("tries again after one or two failures, and stops after three in a row", () => {
    expect(LIVE_MAX_FAILURES_IN_ROW).toBe(3);
    expect(liveTailErrorAction(serverError, 1)).toBe("retry");
    expect(liveTailErrorAction(serverError, 2)).toBe("retry");
    expect(liveTailErrorAction(serverError, 3)).toBe("stop");
    expect(liveTailErrorAction(new Error("Failed to fetch"), 1)).toBe("retry");
  });

  it("ignores a refresh that came a little early", () => {
    const early = Object.assign(new Error("too often"), { status: 429, data: { reason: "live-tail-too-often" } });
    expect(liveTailErrorAction(early, 5)).toBe("ignore");
  });

  it("stops at once when a retry cannot help", () => {
    const limit = Object.assign(new Error("limit"), { status: 429, data: { reason: "live-tail-limit" } });
    const badRequest = Object.assign(new Error("bad"), { status: 400, data: {} });
    expect(liveTailErrorAction(limit, 1)).toBe("stop");
    expect(liveTailErrorAction(badRequest, 1)).toBe("stop");
  });
});

describe("row keys", () => {
  it("gives each row a different key, also for the same line twice", () => {
    const lines = [line("20", "a", { service: "kafka" }), line("20", "a", { service: "kafka" }), line("10", "b"), line("20", "a", { service: "kafka" })];
    expect(rowKeys(lines)).toEqual(["20:kafka:a", "20:kafka:a#2", "10::b", "20:kafka:a#3"]);
  });

  it("keeps the plain id when every line is different", () => {
    const lines = [line("20", "a"), line("10", "b")];
    expect(rowKeys(lines)).toEqual(lines.map(lineId));
  });
});
