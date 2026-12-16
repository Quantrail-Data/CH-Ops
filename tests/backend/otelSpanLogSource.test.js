// SPDX-License-Identifier: Apache-2.0
// otelSpanLogSource.test.js - which sources count as the ClickHouse span log
// (isSpanLogSource in otel/model.js). The trace of a query is looked up in them.

import { describe, expect, it } from "bun:test";
import { isSpanLogSource } from "../../src/backend/otel/model.js";

const sourceWith = (mapping) => ({ mappings: [{ part: "traces", baseMappingId: null, database: "otel", table: "otel_traces", ...mapping }] });

describe("isSpanLogSource", () => {
  it("accepts a source made from the built-in span log mapping", () => {
    expect(isSpanLogSource(sourceWith({ baseMappingId: "clickhouse-span-log", database: "system", table: "opentelemetry_span_log" }))).toBe(true);
  });

  it("accepts a custom mapping on system.opentelemetry_span_log", () => {
    expect(isSpanLogSource(sourceWith({ database: "system", table: "opentelemetry_span_log" }))).toBe(true);
  });

  it("refuses other traces tables and other parts", () => {
    expect(isSpanLogSource(sourceWith({ baseMappingId: "otel-exporter-traces" }))).toBe(false);
    expect(isSpanLogSource({ mappings: [{ part: "logs", database: "system", table: "opentelemetry_span_log" }] })).toBe(false);
  });

  it("refuses a missing source", () => {
    expect(isSpanLogSource(null)).toBe(false);
    expect(isSpanLogSource({})).toBe(false);
  });
});
