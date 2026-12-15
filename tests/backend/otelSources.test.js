// SPDX-License-Identifier: Apache-2.0
// otelSources.test.js - Unit tests for the OTel source API (controllers/otel.js),
// its SQLite store (services/otelSources.js) and the OTel limits.
//
// The test uses its own temporary database. ClickHouse is replaced by a fake
// executeQuery that answers the few queries the source steps send.

import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Each file in tests/backend runs in its own process, so this DB_PATH is used
// only by this file. It must be set before the database module is loaded.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "chops-otel-sources-"));
process.env.DB_PATH = path.join(tempDir, "chops.db");
const migration = Bun.spawnSync([process.execPath, "src/backend/db/migrate.js"], {
  env: {
    ...process.env,
    SUPER_ADMIN_1: "otel-test-admin",
    SUPER_ADMIN_1_PASSWORD: "otel-test-password",
    SUPER_ADMIN_1_EMAIL: "otel-admin@example.com",
    ENCRYPTION_SECRET: "otel-test-encryption-secret-32-chars",
  },
});
if (migration.exitCode !== 0) throw new Error(`migrate.js failed: ${migration.stderr.toString()}`);

const { initCrypto } = await import("../../src/backend/services/crypto.js");
initCrypto("otel-test-encryption-secret-32-chars");

// The fake ClickHouse: one table, otel.otel_traces.
const TRACE_COLUMNS = [
  ["Timestamp", "DateTime64(9)"],
  ["TraceId", "String"],
  ["SpanId", "String"],
  ["ParentSpanId", "String"],
  ["SpanName", "LowCardinality(String)"],
  ["SpanKind", "LowCardinality(String)"],
  ["ServiceName", "LowCardinality(String)"],
  ["Duration", "UInt64"],
  ["StatusCode", "LowCardinality(String)"],
];
let traceColumns = [...TRACE_COLUMNS];
const queries = [];

function fakeRows(sql, params) {
  if (sql.includes("FROM system.columns AS c")) {
    return traceColumns.map(([name, type]) => ({ database: "otel", table: "otel_traces", engine: "MergeTree", name, type }));
  }
  if (sql.includes("FROM system.clusters")) return [{ name: "main", shards: "2" }];
  if (sql.includes("FROM system.columns WHERE database = {database:String}")) {
    return params.database === "otel" && params.table === "otel_traces" ? traceColumns.map(([name, type]) => ({ name, type })) : [];
  }
  // The storage view: no table info, so the table shows as missing.
  if (sql.includes("FROM system.tables WHERE database")) return [];
  if (sql.includes("LIMIT 3")) {
    return [{ "raw.name": "GET /", "value.name": "GET /", "raw.startTime": "2026-12-01 10:00:00", "value.startTime": "2026-12-01 10:00:00.000000000" }];
  }
  throw new Error(`The fake ClickHouse does not know this query: ${sql.slice(0, 60)}`);
}

mock.module("../../src/backend/services/clickhouse.js", () => ({
  executeQuery: async ({ sql, params, readOnly, settings }) => {
    queries.push({ sql, params, readOnly, settings });
    return { rows: fakeRows(sql, params || {}), columns: [], stats: {}, queryId: null };
  },
  executeQueryWithBody: async () => ({ rows: [] }),
}));

const { saveClusters } = await import("../../src/backend/services/clusterUtils.js");
const controller = await import("../../src/backend/controllers/otel.js");
const store = await import("../../src/backend/services/otelSources.js");
const { suggestMappings, groupColumns } = await import("../../src/backend/otel/detect.js");
const limits = await import("../../src/backend/otel/limits.js");
const { needsConfirmation } = await import("../../src/backend/services/appConfig.js");
const appConfigController = await import("../../src/backend/controllers/appConfig.js");

afterAll(() => fs.rmSync(tempDir, { recursive: true, force: true }));

const CLUSTER = { id: "cluster_otel", name: "Main", nodes: [{ name: "node-1", host: "localhost", port: 8123, user: "default", password: "" }] };
saveClusters([CLUSTER]);

// A fake Express request and response.
async function call(handler, { role = "admin", body, query = {}, params = {} } = {}) {
  const response = { status: 200, body: undefined };
  const res = {
    status(code) {
      response.status = code;
      return res;
    },
    json(value) {
      response.body = value;
      return res;
    },
  };
  await handler({ user: { username: "tester", role }, body, query, params }, res);
  return response;
}

function exporterTraceMapping() {
  const tables = groupColumns(fakeRows("FROM system.columns AS c", {}));
  const suggestion = suggestMappings(tables)[0];
  return { part: "traces", baseMappingId: suggestion.mappingId, database: "otel", table: "otel_traces", fields: suggestion.fields };
}

function draft(name = "Exporter") {
  return { clusterId: CLUSTER.id, source: { name, queryMode: "direct", mappings: [exporterTraceMapping()] } };
}

beforeEach(() => {
  traceColumns = [...TRACE_COLUMNS];
  queries.length = 0;
  for (const source of store.listOtelSources(CLUSTER.id)) store.deleteOtelSource(source.id);
});

// The admin check of the changing routes is in routes/otel.js.
// tests/security/routeGuards.test.js tests it.
describe("reading sources", () => {
  it("lets every role read the sources", async () => {
    await call(controller.postSource, { body: draft() });
    const response = await call(controller.getSources, { role: "readonly", query: { clusterId: CLUSTER.id } });
    expect(response.status).toBe(200);
    expect(response.body.map((source) => source.name)).toEqual(["Exporter"]);
  });

  it("asks for a known cluster", async () => {
    expect((await call(controller.getSources, { query: { clusterId: "nope" } })).status).toBe(400);
  });
});

describe("choose a type and a table", () => {
  it("applies the mapping of the type to the chosen table", async () => {
    const response = await call(controller.postApplyMapping, {
      body: { clusterId: CLUSTER.id, mappingId: "otel-exporter-traces", database: "otel", table: "otel_traces" },
    });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ part: "traces", baseMappingId: "otel-exporter-traces", database: "otel", table: "otel_traces", missingRequired: [] });
    expect(response.body.fields.traceId).toEqual({ column: "TraceId" });
  });

  it("names the required fields that the table does not have", async () => {
    const response = await call(controller.postApplyMapping, {
      body: { clusterId: CLUSTER.id, mappingId: "signoz-traces-v3", database: "otel", table: "otel_traces" },
    });
    expect(response.status).toBe(200);
    expect(response.body.missingRequired).toContain("Trace id");
  });

  it("refuses an unknown mapping and a missing table", async () => {
    const unknown = await call(controller.postApplyMapping, { body: { clusterId: CLUSTER.id, mappingId: "nope", database: "otel", table: "otel_traces" } });
    expect(unknown.status).toBe(400);
    const missingTable = await call(controller.postApplyMapping, { body: { clusterId: CLUSTER.id, mappingId: "otel-exporter-traces", database: "otel", table: "gone" } });
    expect(missingTable.status).toBe(400);
  });

  it("lists the ClickHouse clusters", async () => {
    const response = await call(controller.getClickHouseClusters, { query: { clusterId: CLUSTER.id } });
    expect(response.body).toEqual([{ name: "main", shards: 2 }]);
  });
});

describe("detect and preview", () => {
  it("suggests the exporter mapping, and cluster() because the server has 2 shards", async () => {
    const response = await call(controller.postDetect, { body: { clusterId: CLUSTER.id } });
    expect(response.status).toBe(200);
    expect(response.body.suggestions[0].mappingId).toBe("otel-exporter-traces");
    expect(response.body.suggestions[0].suggestedQueryMode).toBe("cluster");
    expect(response.body.suggestedChClusterName).toBe("main");
  });

  it("runs every query read-only with the time limit of App Config", async () => {
    await call(controller.postDetect, { body: { clusterId: CLUSTER.id } });
    expect(queries.length).toBeGreaterThan(0);
    for (const query of queries) {
      expect(query.readOnly).toBe(true);
      expect(query.settings.max_execution_time).toBe(30);
    }
  });

  it("previews a mapping with the time range as query parameters", async () => {
    const response = await call(controller.postPreview, { body: { clusterId: CLUSTER.id, queryMode: "direct", mapping: exporterTraceMapping() } });
    expect(response.status).toBe(200);
    expect(response.body.problems).toEqual([]);
    expect(response.body.fields.find((field) => field.field === "name")).toEqual({ field: "name", raw: ["GET /"], value: ["GET /"] });
    const preview = queries.find((query) => query.sql.includes("LIMIT 3"));
    expect(preview.sql).toContain("FROM `otel`.`otel_traces`");
    expect(preview.params.otel_from).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{9}$/);
  });

  it("reads through cluster() in cluster mode", async () => {
    await call(controller.postPreview, {
      body: { clusterId: CLUSTER.id, queryMode: "cluster", chClusterName: "main", mapping: exporterTraceMapping() },
    });
    expect(queries.find((query) => query.sql.includes("LIMIT 3")).sql).toContain("FROM cluster('main', 'otel', 'otel_traces')");
  });

  it("sends no sample query when no field is mapped yet, and names the missing fields", async () => {
    queries.length = 0;
    const mapping = { part: "traces", database: "otel", table: "otel_traces", fields: {} };
    const response = await call(controller.postPreview, { body: { clusterId: CLUSTER.id, queryMode: "direct", mapping } });
    expect(response.status).toBe(200);
    expect(response.body.fields).toEqual([]);
    expect(response.body.problems.length).toBeGreaterThan(0);
    expect(queries.some((query) => query.sql.includes("LIMIT 3"))).toBe(false);
  });

  it("says when the table does not exist", async () => {
    const mapping = { ...exporterTraceMapping(), table: "missing" };
    const response = await call(controller.postPreview, { body: { clusterId: CLUSTER.id, mapping } });
    expect(response.body.problems[0].message).toBe("The table otel.missing does not exist.");
  });
});

describe("saving sources", () => {
  it("saves a checked source with the column types of its mapping", async () => {
    const response = await call(controller.postSource, { body: draft() });
    expect(response.status).toBe(201);
    const mapping = response.body.mappings[0];
    expect(mapping.baseMappingId).toBe("otel-exporter-traces");
    expect(mapping.baseMappingVersion).toBe(2);
    expect(mapping.columnTypes.TraceId).toBe("String");
    expect(response.body.createdBy).toBe("tester");
  });

  it("refuses a second source with the same name", async () => {
    await call(controller.postSource, { body: draft() });
    const response = await call(controller.postSource, { body: draft() });
    expect(response.status).toBe(409);
  });

  it("refuses a draft with problems, and saves nothing", async () => {
    const bad = draft("Bad");
    bad.source.mappings[0].fields.traceId = { column: "TraceId; DROP TABLE x" };
    bad.source.queryMode = "cluster";
    const response = await call(controller.postSource, { body: bad });
    expect(response.status).toBe(422);
    const messages = response.body.problems.map((problem) => problem.message);
    expect(messages).toContain("Choose a ClickHouse cluster from system.clusters.");
    expect(messages).toContain('The table has no column "TraceId; DROP TABLE x".');
    expect(store.listOtelSources(CLUSTER.id)).toEqual([]);
  });

  it("refuses the same part twice and an unknown built-in mapping", async () => {
    const twice = draft();
    twice.source.mappings.push(exporterTraceMapping());
    expect((await call(controller.postSource, { body: twice })).body.problems[0].message).toBe("Traces is in the source more than once.");
    const unknown = draft();
    unknown.source.mappings[0].baseMappingId = "made-up";
    expect((await call(controller.postSource, { body: unknown })).body.problems[0].message).toBe("Unknown built-in mapping: made-up.");
  });

  it("changes and deletes a source", async () => {
    const created = (await call(controller.postSource, { body: draft() })).body;
    const renamed = await call(controller.putSource, { params: { id: String(created.id) }, body: draft("Renamed") });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe("Renamed");
    expect(renamed.body.mappings).toHaveLength(1);
    expect((await call(controller.removeSource, { params: { id: String(created.id) } })).body).toEqual({ deleted: true });
    expect(store.getOtelSource(created.id)).toBeNull();
    expect((await call(controller.removeSource, { params: { id: String(created.id) } })).status).toBe(404);
  });
});

describe("storage", () => {
  it("lets every role read the storage of a source", async () => {
    const created = (await call(controller.postSource, { body: draft() })).body;
    const response = await call(controller.getStorage, { role: "readonly", params: { id: String(created.id) } });
    expect(response.status).toBe(200);
    expect(response.body.mappings[0]).toMatchObject({ part: "traces", missing: true });
    expect(response.body.highLimitsInUse).toEqual([]);
  });

  it("answers 404 for an unknown source", async () => {
    expect((await call(controller.getStorage, { params: { id: "999" } })).status).toBe(404);
    expect((await call(controller.getStorage, { params: { id: "abc" } })).status).toBe(404);
  });
});

describe("schema change watch", () => {
  it("lists the fields whose column changed type, and keeps the result for 5 minutes", async () => {
    await call(controller.postSource, { body: draft() });
    traceColumns = traceColumns.map(([name, type]) => [name, name === "Duration" ? "Int64" : type]);
    const sources = (await call(controller.getSources, { query: { clusterId: CLUSTER.id } })).body;
    expect(sources[0].changedFields.traces).toEqual(["duration"]);

    traceColumns = [...TRACE_COLUMNS];
    const cached = (await call(controller.getSources, { query: { clusterId: CLUSTER.id } })).body;
    expect(cached[0].changedFields.traces).toEqual(["duration"]);
    const { checkSourceSchema } = await import("../../src/backend/otel/sources.js");
    expect((await checkSourceSchema(store.getOtelSource(sources[0].id), { useCache: false })).traces).toEqual([]);
  });
});

describe("removed clusters", () => {
  it("deletes the sources of a cluster that no longer exists", async () => {
    const created = (await call(controller.postSource, { body: draft() })).body;
    saveClusters([]);
    expect(store.listOtelSources(CLUSTER.id)).toEqual([]);
    expect(store.getOtelSource(created.id)).toBeNull();
    saveClusters([CLUSTER]);
  });

  it("deletes the sources of a cluster when the admin deletes the cluster", async () => {
    const created = (await call(controller.postSource, { body: draft() })).body;
    expect(store.deleteOtelSourcesOfCluster(CLUSTER.id)).toBe(1);
    expect(store.getOtelSource(created.id)).toBeNull();
    expect(store.deleteOtelSourcesOfCluster("other")).toBe(0);
  });
});

describe("limits", () => {
  it("uses the default range up to now when the request has none", () => {
    const now = new Date("2026-12-01T10:00:00.000Z");
    expect(limits.timeRangeParams({}, now)).toEqual({
      otel_from: "2026-12-01 09:00:00.000000000",
      otel_to: "2026-12-01 10:00:00.000000000",
    });
  });

  it("refuses a range above the maximum, a reversed range and a bad date", () => {
    expect(() => limits.timeRangeParams({ from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" })).toThrow("maximum of 168 hours");
    expect(() => limits.timeRangeParams({ from: "2026-12-01T10:00:00Z", to: "2026-12-01T09:00:00Z" })).toThrow('"from" must be before "to"');
    expect(() => limits.timeRangeParams({ from: "yesterday" })).toThrow('"from" must be a date and time.');
  });

  it("never gives more rows than the row limit", () => {
    expect(limits.rowLimit(50)).toBe(50);
    expect(limits.rowLimit(5000)).toBe(1000);
    expect(limits.rowLimit("bad")).toBe(1000);
  });

  it("asks the admin to confirm a value above the safe value", async () => {
    expect(needsConfirmation("otel.rowLimit", 10000)).toBe(false);
    expect(needsConfirmation("otel.rowLimit", 10001)).toBe(true);
    expect(needsConfirmation("export.maxConcurrent", 100)).toBe(false);
    const refused = await call(appConfigController.putAppConfig, { body: { key: "otel.rowLimit", value: 20000 } });
    expect(refused.status).toBe(409);
    expect(refused.body.needsConfirmation).toBe(true);
    const saved = await call(appConfigController.putAppConfig, { body: { key: "otel.rowLimit", value: 20000, confirmed: true } });
    expect(saved.status).toBe(200);
    expect(limits.rowLimit(15000)).toBe(15000);
    await call(appConfigController.deleteAppConfig, { params: { key: "otel.rowLimit" } });
    expect(limits.rowLimit(15000)).toBe(1000);
  });
});
