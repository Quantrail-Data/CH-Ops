// SPDX-License-Identifier: Apache-2.0
// otelExpressions.test.js - Unit tests for src/backend/otel/expressions.js:
// the SQL of one mapped field, and the time filter.

import { describe, expect, it } from "bun:test";
import {
  quoteIdentifier,
  quoteString,
  baseType,
  resolveSpec,
  usedColumns,
  rawExpression,
  fieldExpression,
  timeFilter,
} from "../../src/backend/otel/expressions.js";

const columns = new Map([
  ["TraceId", "String"],
  ["Timestamp", "DateTime64(9)"],
  ["TimeUnix", "DateTime"],
  ["ns", "UInt64"],
  ["ms", "Int64"],
  ["trace_uuid", "UUID"],
  ["span_number", "UInt64"],
  ["kind_enum", "Enum8('INTERNAL' = 0, 'SERVER' = 1)"],
  ["kind_number", "Int8"],
  ["status_text", "LowCardinality(String)"],
  ["status_number", "Int16"],
  ["text_map", "Map(LowCardinality(String), String)"],
  ["number_map", "Map(LowCardinality(String), Float64)"],
  ["bool_map", "Map(LowCardinality(String), Bool)"],
  ["json", "JSON(max_dynamic_paths = 100)"],
  ["flag", "Bool"],
  ["ts_bucket_start", "UInt64"],
  ["start_us", "UInt64"],
  ["end_us", "UInt64"],
]);

describe("quoting", () => {
  it("quotes names and escapes backticks and backslashes", () => {
    expect(quoteIdentifier("resource_string_service$$name")).toBe("`resource_string_service$$name`");
    expect(quoteIdentifier("a`b\\c")).toBe("`a\\`b\\\\c`");
  });

  it("quotes text and escapes quotes and backslashes", () => {
    expect(quoteString("it's")).toBe("'it\\'s'");
    expect(quoteString("a\\b")).toBe("'a\\\\b'");
  });

  it("removes LowCardinality and Nullable from a type", () => {
    expect(baseType("LowCardinality(Nullable(String))")).toBe("String");
    expect(baseType("Map(LowCardinality(String), String)")).toBe("Map(LowCardinality(String), String)");
  });
});

describe("resolveSpec", () => {
  it("takes the first choice of anyOf that the table has", () => {
    const spec = { anyOf: [{ column: "missing" }, { column: "json", key: "service.name" }] };
    expect(resolveSpec(spec, columns)).toEqual({ column: "json", key: "service.name" });
  });

  it("keeps only the map columns that exist", () => {
    expect(resolveSpec({ columns: ["text_map", "missing"] }, columns)).toEqual({ columns: ["text_map"] });
    expect(resolveSpec({ columns: ["missing"] }, columns)).toBeNull();
  });

  it("needs both columns of a start and end duration", () => {
    expect(resolveSpec({ start: "start_us", end: "end_us", unit: "us" }, columns)).toEqual({ start: "start_us", end: "end_us", unit: "us" });
    expect(resolveSpec({ start: "start_us", end: "missing", unit: "us" }, columns)).toBeNull();
  });

  it("always resolves a constant, and lists the columns that a spec reads", () => {
    expect(resolveSpec({ constant: "clickhouse" }, columns)).toEqual({ constant: "clickhouse" });
    expect(usedColumns({ constant: "x" })).toEqual([]);
    expect(usedColumns({ start: "start_us", end: "end_us" })).toEqual(["start_us", "end_us"]);
  });
});

describe("fieldExpression", () => {
  it("shows ids as hex text", () => {
    expect(fieldExpression("id", { column: "TraceId" }, columns)).toBe("`TraceId`");
    expect(fieldExpression("id", { column: "trace_uuid" }, columns)).toBe("lower(replaceAll(toString(`trace_uuid`), '-', ''))");
    expect(fieldExpression("id", { column: "span_number" }, columns)).toContain("leftPad(lower(hex(`span_number`)), 16, '0')");
  });

  it("turns every time into DateTime64(9)", () => {
    expect(fieldExpression("time", { column: "Timestamp" }, columns)).toBe("toDateTime64(`Timestamp`, 9)");
    expect(fieldExpression("time", { column: "TimeUnix", unit: "auto" }, columns)).toBe("toDateTime64(`TimeUnix`, 9)");
    expect(fieldExpression("time", { column: "ns", unit: "ns" }, columns)).toBe("fromUnixTimestamp64Nano(toInt64(`ns`))");
    expect(fieldExpression("time", { column: "ms", unit: "ms" }, columns)).toBe("toDateTime64(fromUnixTimestamp64Milli(toInt64(`ms`)), 9)");
  });

  it("refuses a time stored as a number without a unit", () => {
    expect(() => fieldExpression("time", { column: "ns", unit: "auto" }, columns)).toThrow("needs a unit");
  });

  it("turns durations into nanoseconds", () => {
    expect(fieldExpression("duration", { column: "ns", unit: "ns" }, columns)).toBe("toUInt64(`ns`)");
    expect(fieldExpression("duration", { column: "ms", unit: "ms" }, columns)).toBe("toUInt64(`ms` * 1000000)");
    expect(fieldExpression("duration", { start: "start_us", end: "end_us", unit: "us" }, columns))
      .toBe("toUInt64((toInt64(`end_us`) - toInt64(`start_us`)) * 1000)");
  });

  it("gives status and span kind the same words for every schema", () => {
    expect(fieldExpression("status", { column: "status_number" }, columns)).toBe("multiIf(`status_number` = 2, 'error', `status_number` = 1, 'ok', 'unset')");
    expect(fieldExpression("status", { column: "status_text" }, columns)).toContain("positionCaseInsensitive(toString(`status_text`), 'error')");
    expect(fieldExpression("spanKind", { column: "kind_enum" }, columns)).toBe("lower(replaceRegexpOne(toString(`kind_enum`), '^SPAN_KIND_', ''))");
    expect(fieldExpression("spanKind", { column: "kind_number" }, columns)).toContain("arrayElement(['unspecified'");
  });

  it("reads attributes from Map and JSON columns", () => {
    expect(fieldExpression("attributes", { column: "text_map" }, columns)).toBe("`text_map`");
    expect(fieldExpression("attributes", { column: "json" }, columns)).toBe("toString(`json`)");
    expect(fieldExpression("attributes", { columns: ["text_map", "number_map", "bool_map"] }, columns)).toBe(
      "mapConcat(`text_map`, mapApply((key, item) -> (key, toString(item)), `number_map`), mapApply((key, item) -> (key, toString(item)), `bool_map`))",
    );
  });

  it("reads one key of a Map or JSON column, with the key quoted", () => {
    expect(fieldExpression("text", { column: "text_map", key: "service.name" }, columns)).toBe("`text_map`['service.name']");
    expect(fieldExpression("text", { column: "json", key: "service.name" }, columns)).toBe("toString(getSubcolumn(`json`, 'service.name'))");
    expect(fieldExpression("text", { column: "text_map", key: "x'] OR 1=1 --" }, columns)).toBe("`text_map`['x\\'] OR 1=1 --']");
  });

  it("gives a constant as quoted text, and a Bool number as 0 or 1", () => {
    expect(fieldExpression("text", { constant: "click'house" }, columns)).toBe("'click\\'house'");
    expect(fieldExpression("number", { column: "flag" }, columns)).toBe("toUInt8(`flag`)");
  });

  it("shows the stored value as text in the review screen", () => {
    expect(rawExpression({ column: "ns" }, columns)).toBe("toString(`ns`)");
    expect(rawExpression({ column: "json", key: "a.b" }, columns)).toBe("toString(getSubcolumn(`json`, 'a.b'))");
  });
});

describe("timeFilter", () => {
  it("compares a DateTime column with the range directly", () => {
    expect(timeFilter({ column: "Timestamp" }, columns)).toBe(
      "`Timestamp` >= {otel_from:DateTime64(9, 'UTC')} AND `Timestamp` < {otel_to:DateTime64(9, 'UTC')}",
    );
  });

  it("turns the range into the unit of a number column, so the column stays on the left", () => {
    expect(timeFilter({ column: "ns", unit: "ns" }, columns)).toBe(
      "`ns` >= toUnixTimestamp64Nano({otel_from:DateTime64(9, 'UTC')}) AND `ns` < toUnixTimestamp64Nano({otel_to:DateTime64(9, 'UTC')})",
    );
  });

  it("adds the SigNoz time bucket", () => {
    const filter = timeFilter({ column: "ns", unit: "ns" }, columns, { column: "ts_bucket_start", seconds: 1800 });
    expect(filter).toContain("`ts_bucket_start` >= toUInt64(toUnixTimestamp({otel_from:DateTime64(9, 'UTC')})) - 1800");
    expect(filter).toContain("`ts_bucket_start` <= toUInt64(toUnixTimestamp({otel_to:DateTime64(9, 'UTC')}))");
  });
});
