// SPDX-License-Identifier: Apache-2.0
// otelStorage.test.js - Unit tests for the OTel Storage view (otel/storage.js).
//
// ClickHouse is replaced by a fake runOtelQuery that answers from the SQL text.

import { beforeEach, describe, expect, it, mock } from "bun:test";

const queries = [];
let partLogOn = true;

const TABLES = {
  "otel.otel_traces": {
    engine: "Distributed",
    engine_full: "Distributed('main', 'otel', 'otel_traces_local', rand())",
    create_table_query: "",
  },
  "otel.otel_traces_local": {
    engine: "MergeTree",
    engine_full: "MergeTree",
    create_table_query:
      "CREATE TABLE otel.otel_traces_local (...) ENGINE = MergeTree ORDER BY x TTL toDateTime(Timestamp) + toIntervalDay(3) SETTINGS index_granularity = 8192",
  },
};

function fakeRows(sql, params) {
  if (sql.includes("FROM system.tables")) {
    const table = TABLES[`${params.database}.${params.table}`];
    return table ? [table] : [];
  }
  if (sql.includes("system.merge_tree_settings")) {
    return [{ name: "parts_to_delay_insert", value: "1000" }, { name: "parts_to_throw_insert", value: "3000" }];
  }
  if (sql.includes("part_log")) {
    if (!partLogOn) throw new Error("Table system.part_log does not exist");
    return [{ hour: "2026-12-01 10:00:00", rows: "100" }];
  }
  if (sql.includes("uniqExact(partition)")) {
    return [{ rows: "10", bytesOnDisk: "100", compressedBytes: "90", uncompressedBytes: "900", parts: "4", partitions: "2" }];
  }
  if (sql.includes("max(parts) AS maxParts")) return [{ maxParts: "3" }];
  if (sql.includes("GROUP BY partition")) return [{ partition: "2026-12-01", rows: "10", bytesOnDisk: "100", parts: "2" }];
  if (sql.includes("GROUP BY host")) return [{ host: "a", rows: "5" }, { host: "b", rows: "5" }];
  if (sql.includes("system.columns") && sql.includes("GROUP BY name")) return [{ name: "SpanId", compressedBytes: "50" }];
  if (sql.includes("FROM system.columns WHERE")) return [{ name: "Timestamp", type: "DateTime64(9)" }];
  if (sql.includes("system.merges")) return [{ running: "0", bytes: "0" }];
  if (sql.includes("AS oldest")) return [{ oldest: "2026-11-28 00:00:00", newest: "2026-12-01 10:00:00" }];
  throw new Error(`The fake ClickHouse does not know this query: ${sql.slice(0, 60)}`);
}

mock.module("../../src/backend/otel/clickhouse.js", () => ({
  runOtelQuery: async (clusterId, sql, params = {}) => {
    queries.push(sql);
    return fakeRows(sql, params);
  },
  tableReference: (source, mapping) => `${mapping.database}.${mapping.table}`,
}));

const { parseDistributedEngine, parseTtl, readSourceStorage, tablePartsLimits, tableSettingNumber } = await import("../../src/backend/otel/storage.js");

const SOURCE = {
  clusterId: "cluster_1",
  queryMode: "direct",
  chClusterName: null,
  mappings: [{ part: "traces", database: "otel", table: "otel_traces", fields: { startTime: { column: "Timestamp" } } }],
};

beforeEach(() => {
  queries.length = 0;
  partLogOn = true;
});

describe("parseDistributedEngine", () => {
  it("reads the cluster and the local table", () => {
    expect(parseDistributedEngine("Distributed('main', 'otel', 'traces_local', rand())")).toEqual({
      cluster: "main",
      database: "otel",
      table: "traces_local",
    });
    expect(parseDistributedEngine("Distributed(main, otel, traces_local)")).toEqual({
      cluster: "main",
      database: "otel",
      table: "traces_local",
    });
  });

  it("gives null for other engines", () => {
    expect(parseDistributedEngine("MergeTree")).toBeNull();
    expect(parseDistributedEngine(undefined)).toBeNull();
  });
});

describe("parseTtl", () => {
  it("reads days from the exporter TTL", () => {
    expect(parseTtl("ENGINE = MergeTree TTL toDateTime(Timestamp) + toIntervalDay(3) SETTINGS ttl_only_drop_parts = 1")).toEqual({
      text: "toDateTime(Timestamp) + toIntervalDay(3)",
      days: 3,
    });
  });

  it("reads hours and seconds as days", () => {
    expect(parseTtl("TTL ts + INTERVAL 12 HOUR").days).toBe(0.5);
    expect(parseTtl("TTL ts + toIntervalSecond(1296000)").days).toBe(15);
  });

  it("keeps the text of a rule it cannot read", () => {
    expect(parseTtl("TTL ts + toIntervalMonth(1) DELETE")).toEqual({ text: "ts + toIntervalMonth(1) DELETE", days: null });
  });

  it("gives null without a TTL", () => {
    expect(parseTtl("CREATE TABLE t (a UInt8) ENGINE = MergeTree ORDER BY a")).toBeNull();
  });
});

describe("tablePartsLimits", () => {
  const CREATE = "CREATE TABLE otel.otel_logs_local (`Timestamp` DateTime64(9)) ENGINE = ReplicatedMergeTree ORDER BY Timestamp SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1, parts_to_delay_insert = 100";

  it("takes parts_to_delay_insert from the table settings", () => {
    expect(tableSettingNumber(CREATE, "parts_to_delay_insert")).toBe(100);
    expect(tablePartsLimits(CREATE, { delayInsert: 1000, throwInsert: 3000 })).toEqual({ delayInsert: 100, throwInsert: 3000 });
  });

  it("uses the server defaults when the table does not set them", () => {
    const plain = "CREATE TABLE t (a UInt8) ENGINE = MergeTree ORDER BY a SETTINGS index_granularity = 8192";
    expect(tableSettingNumber(plain, "parts_to_delay_insert")).toBeNull();
    expect(tablePartsLimits(plain, { delayInsert: 1000, throwInsert: 3000 })).toEqual({ delayInsert: 1000, throwInsert: 3000 });
    expect(tablePartsLimits("", null)).toEqual({ delayInsert: null, throwInsert: null });
  });
});

describe("readSourceStorage", () => {
  it("reads the local table behind a Distributed table on every shard", async () => {
    const { mappings } = await readSourceStorage(SOURCE);
    const [traces] = mappings;
    expect(traces.physical).toEqual({ cluster: "main", database: "otel", table: "otel_traces_local", distributed: true });
    expect(queries.some((sql) => sql.includes("cluster('main', system.parts)"))).toBe(true);
    expect(traces.ttl.days).toBe(3);
    expect(traces.maxPartsInPartition).toBe(3);
    expect(traces.partsLimits).toEqual({ delayInsert: 1000, throwInsert: 3000 });
    expect(traces.writesPerHour).toHaveLength(1);
    expect(traces.dataRange.oldest).toBe("2026-11-28 00:00:00");
  });

  it("works without system.part_log", async () => {
    partLogOn = false;
    const [traces] = (await readSourceStorage(SOURCE)).mappings;
    expect(traces.writesPerHour).toBeNull();
    expect(traces.totals.rows).toBe("10");
  });

  it("marks a table that does not exist any more", async () => {
    const source = { ...SOURCE, mappings: [{ ...SOURCE.mappings[0], table: "gone" }] };
    const [traces] = (await readSourceStorage(source)).mappings;
    expect(traces).toEqual({ part: "traces", database: "otel", table: "gone", missing: true });
  });
});
