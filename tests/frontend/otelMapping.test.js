// SPDX-License-Identifier: Apache-2.0
// otelMapping.test.js - helpers of the OTel source screens.

import { describe, it, expect } from "vitest";
import {
  NOT_MAPPED,
  FIXED_VALUE,
  COMBINED,
  CUSTOM_TYPE,
  databasesOf,
  guessTable,
  sourceTypes,
  choiceOf,
  cleanFields,
  describeCombined,
  isMapOrJsonType,
  isNumberType,
  previewText,
  problemsByPart,
  tableKey,
  uniqueName,
  specForChoice,
  withKey,
} from "../../src/frontend/components/otel/otelMapping.js";

describe("column types", () => {
  it("finds Map and JSON columns inside wrappers", () => {
    expect(isMapOrJsonType("Map(LowCardinality(String), String)")).toBe(true);
    expect(isMapOrJsonType("JSON")).toBe(true);
    expect(isMapOrJsonType("LowCardinality(String)")).toBe(false);
  });

  it("finds number columns inside wrappers", () => {
    expect(isNumberType("Nullable(UInt64)")).toBe(true);
    expect(isNumberType("Float64")).toBe(true);
    expect(isNumberType("DateTime64(9)")).toBe(false);
  });
});

describe("choiceOf and describeCombined", () => {
  it("gives the dropdown value of each spec shape", () => {
    expect(choiceOf(null)).toBe(NOT_MAPPED);
    expect(choiceOf({ constant: "x" })).toBe(FIXED_VALUE);
    expect(choiceOf({ columns: ["a", "b"] })).toBe(COMBINED);
    expect(choiceOf({ start: "a", end: "b" })).toBe(COMBINED);
    expect(choiceOf({ column: "Timestamp" })).toBe("Timestamp");
  });

  it("describes combined specs", () => {
    expect(describeCombined({ columns: ["a", "b"] })).toBe("a + b");
    expect(describeCombined({ start: "s", end: "e", unit: "us" })).toBe("e - s (us)");
  });
});

describe("specForChoice", () => {
  it("clears the field for Not mapped", () => {
    expect(specForChoice(NOT_MAPPED, { column: "a" }, "text")).toBeNull();
  });

  it("keeps the old fixed value", () => {
    expect(specForChoice(FIXED_VALUE, { constant: "svc" }, "text")).toEqual({ constant: "svc" });
    expect(specForChoice(FIXED_VALUE, { column: "a" }, "text")).toEqual({ constant: "" });
  });

  it("keeps a combined spec as it is", () => {
    const spec = { columns: ["a", "b"] };
    expect(specForChoice(COMBINED, spec, "attributes")).toBe(spec);
  });

  it("gives a default unit to time and duration fields", () => {
    expect(specForChoice("Timestamp", null, "time")).toEqual({ column: "Timestamp", unit: "auto" });
    expect(specForChoice("Duration", null, "duration")).toEqual({ column: "Duration", unit: "ns" });
    expect(specForChoice("Name", null, "text")).toEqual({ column: "Name" });
  });

  it("keeps the unit when the same column is picked again", () => {
    expect(specForChoice("Duration", { column: "Duration", unit: "us" }, "duration")).toEqual({ column: "Duration", unit: "us" });
    expect(specForChoice("Other", { column: "Duration", unit: "us" }, "duration")).toEqual({ column: "Other", unit: "ns" });
  });
});

describe("withKey and cleanFields", () => {
  it("sets and clears the key", () => {
    expect(withKey({ column: "Attrs", unit: "ns" }, "service.name")).toEqual({ column: "Attrs", unit: "ns", key: "service.name" });
    expect(withKey({ column: "Attrs", key: "old" }, "")).toEqual({ column: "Attrs" });
  });

  it("removes fields that are not mapped", () => {
    expect(cleanFields({ a: { column: "a" }, b: null })).toEqual({ a: { column: "a" } });
  });
});

describe("sourceTypes", () => {
  const mappings = [
    { id: "exporter-traces", provider: "Exporter", part: "traces", defaultTable: "otel_traces" },
    { id: "exporter-logs", provider: "Exporter", part: "logs", defaultTable: "otel_logs" },
    { id: "signoz-traces", provider: "SigNoz", part: "traces", defaultTable: "signoz_traces.distributed_signoz_index_v3" },
  ];

  it("makes one type for each provider, then Custom with all parts", () => {
    const types = sourceTypes(mappings, { traces: {}, logs: {}, "metrics.sum": {} });
    expect(types.map((type) => type.name)).toEqual(["Exporter", "SigNoz", CUSTOM_TYPE]);
    expect(types[0].parts).toEqual([
      { part: "traces", mappingId: "exporter-traces", defaultTable: "otel_traces" },
      { part: "logs", mappingId: "exporter-logs", defaultTable: "otel_logs" },
    ]);
    expect(types[2].parts.map((part) => [part.part, part.mappingId])).toEqual([["traces", null], ["logs", null], ["metrics.sum", null]]);
  });
});

describe("guessTable", () => {
  const tables = [
    { database: "otel", table: "otel_traces" },
    { database: "otel_test", table: "otel_traces" },
    { database: "signoz", table: "distributed_signoz_index_v3" },
    { database: "signoz_local", table: "signoz_index_v3" },
  ];

  it("prefers the chosen database", () => {
    expect(guessTable("otel_traces", tables, "otel_test")).toEqual({ database: "otel_test", table: "otel_traces" });
  });

  it("gives nothing when two databases have the name and none is chosen", () => {
    expect(guessTable("otel_traces", tables, null)).toBeNull();
  });

  it("finds a SigNoz table in another database than the usual one", () => {
    expect(guessTable("signoz_traces.distributed_signoz_index_v3", tables, null)).toEqual({ database: "signoz", table: "distributed_signoz_index_v3" });
  });

  it("takes the local SigNoz table when there is no Distributed table", () => {
    const local = [{ database: "signoz_local", table: "signoz_index_v3" }];
    expect(guessTable("signoz_traces.distributed_signoz_index_v3", local, null)).toEqual({ database: "signoz_local", table: "signoz_index_v3" });
  });

  it("gives nothing without a usual name or a match", () => {
    expect(guessTable(null, tables, "otel")).toBeNull();
    expect(guessTable("otel_logs", tables, "otel")).toBeNull();
  });

  it("lists the databases once each", () => {
    expect(databasesOf(tables)).toEqual(["otel", "otel_test", "signoz", "signoz_local"]);
    expect(tableKey(tables[0])).toBe("otel.otel_traces");
  });
});

describe("problemsByPart", () => {
  it("groups the messages by part and field", () => {
    const result = problemsByPart([
      { part: "traces", field: "traceId", message: "m1" },
      { part: "traces", field: "traceId", message: "m2" },
      { part: "logs", field: null, message: "m3" },
      { message: "m4" },
    ]);
    expect(result).toEqual({
      traces: { traceId: ["m1", "m2"] },
      logs: { table: ["m3"] },
      source: { table: ["m4"] },
    });
  });
});

describe("previewText", () => {
  it("shows values as short text", () => {
    expect(previewText(null)).toBe("");
    expect(previewText({ a: 1 })).toBe('{"a":1}');
    expect(previewText(12)).toBe("12");
  });
});

describe("uniqueName", () => {
  it("adds a number when another source has the name", () => {
    expect(uniqueName("SigNoz", [])).toBe("SigNoz");
    expect(uniqueName("SigNoz", ["SigNoz"])).toBe("SigNoz 2");
    expect(uniqueName("SigNoz", ["SigNoz", "SigNoz 2"])).toBe("SigNoz 3");
  });
});

