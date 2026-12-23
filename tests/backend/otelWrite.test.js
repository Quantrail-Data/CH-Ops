// SPDX-License-Identifier: Apache-2.0
// otelWrite.test.js - Unit tests for the OTel write actions: the table DDL
// from the exporter templates, the collector config, and the table actions
// of the Storage page (otel/write/).

import { beforeEach, describe, expect, it, mock } from "bun:test";

const otelQueries = [];
let otelAnswer = () => [];
mock.module("../../src/backend/otel/clickhouse.js", () => ({
  runOtelQuery: async (clusterId, sql, params = {}) => {
    otelQueries.push({ sql, params });
    return otelAnswer(sql, params);
  },
  tableReference: (source, mapping) => `\`${mapping.database}\`.\`${mapping.table}\``,
}));

mock.module("../../src/backend/otel/sources.js", () => ({
  readColumns: async () => new Map([["Timestamp", "DateTime64(9)"], ["Body", "String"], ["ServiceName", "LowCardinality(String)"]]),
}));

// What the connected ClickHouse user runs.
const userQueries = [];
let grantAnswer = "1";
mock.module("../../src/backend/services/clickhouse.js", () => ({
  executeQuery: async () => ({ rows: [] }),
  executeQueryWithBody: async ({ query }) => {
    userQueries.push(query);
    return { rows: [], text: query.startsWith("CHECK GRANT") ? `${grantAnswer}\n` : "" };
  },
}));
mock.module("../../src/backend/services/clusterUtils.js", () => ({
  resolveTargetNode: () => ({ name: "node-1", host: "h1", port: 8123 }),
  getClusterById: () => ({ id: "c1" }),
}));

const ddl = await import("../../src/backend/otel/write/ddl.js");
const setup = await import("../../src/backend/otel/write/setup.js");
const actions = await import("../../src/backend/otel/write/actions.js");

const SESSION = { clusterId: "c1", node: "node-1", chUser: "alice", password: "secret" };
const SOURCE = {
  id: 1,
  clusterId: "c1",
  queryMode: "direct",
  mappings: [{ part: "logs", baseMappingId: "otel-exporter-logs", database: "otel", table: "otel_logs", fields: { time: { column: "Timestamp" } } }],
};

// system.tables of a single node table with a TTL of "days" days.
function tableWithTtl(days) {
  return (sql) => {
    if (sql.includes("FROM system.tables")) return [{ engine: "MergeTree", engine_full: "MergeTree", create_table_query: `CREATE TABLE otel.otel_logs (x UInt8) ENGINE = MergeTree ORDER BY x TTL toDateTime(Timestamp) + toIntervalDay(${days}) SETTINGS index_granularity = 8192` }];
    if (sql.includes("version()")) return [{ version: "26.3.1.1" }];
    if (sql.includes("data_skipping_indices")) return [{ name: "idx_trace_id" }];
    return [];
  };
}

beforeEach(() => {
  otelQueries.length = 0;
  userQueries.length = 0;
  otelAnswer = () => [];
  grantAnswer = "1";
});

describe("templates", () => {
  it("fills if, else, ident and values, and trims before {{-", () => {
    const text = "CREATE {{ident .Name}} (\n  a,\n{{- if .Big}}\n  big{{- else}}\n  small{{- end}}\n) {{.Engine}}";
    expect(ddl.fillGoTemplate(text, { Name: "t`x", Big: true, Engine: "MergeTree()" })).toBe("CREATE `t\\`x` (\n  a,\n  big\n) MergeTree()");
    expect(ddl.fillGoTemplate(text, { Name: "t", Big: false, Engine: "" })).toBe("CREATE `t` (\n  a,\n  small\n) ");
  });

  it("fills the five values of a metric template in order", () => {
    expect(ddl.fillMetricTemplate('"%s"."%s" %s ENGINE = %s %s', ["d", "t", "ON CLUSTER c", "MergeTree()", "TTL x"])).toBe('"d"."t" ON CLUSTER c ENGINE = MergeTree() TTL x');
  });

  it("uses text indexes from ClickHouse 26.2", () => {
    expect(ddl.supportsFullTextSearch("26.2.1.1")).toBe(true);
    expect(ddl.supportsFullTextSearch("27.1")).toBe(true);
    expect(ddl.supportsFullTextSearch("26.1.9")).toBe(false);
    expect(ddl.supportsFullTextSearch("")).toBe(false);
    expect(ddl.exporterIndexes("logs", { fullTextSearch: true }).find((index) => index.name === "idx_lower_body").type).toBe("text(tokenizer = 'splitByNonAlpha')");
    expect(ddl.exporterIndexes("logs").find((index) => index.name === "idx_lower_body")).toMatchObject({ type: "tokenbf_v1(32768, 3, 0)", granularity: 8 });
  });
});

describe("create statements", () => {
  it("makes the exporter tables on one server", () => {
    const { statements, tables } = ddl.createStatements({ signals: ["traces", "logs", "metrics"], ttlDays: { traces: 3, logs: 0, metrics: 30 } });
    expect(statements.map((item) => item.name)).toEqual([
      "database otel", "otel_traces", "otel_traces_trace_id_ts", "otel_traces_trace_id_ts_mv", "otel_logs",
      "otel_metrics_gauge", "otel_metrics_sum", "otel_metrics_histogram", "otel_metrics_exponential_histogram", "otel_metrics_summary",
    ]);
    const sql = statements.map((item) => item.sql).join("\n");
    expect(sql).not.toContain("ON CLUSTER");
    expect(sql).not.toContain("Distributed");
    expect(sql).not.toMatch(/\{\{|%s/);
    expect(statements[1].sql).toContain("TTL toDateTime(Timestamp) + toIntervalDay(3)");
    expect(statements[4].sql).not.toContain("TTL");
    expect(statements[5].sql).toContain("TTL toDateTime(TimeUnix) + toIntervalDay(30)");
    expect(statements[2].sql).toContain("ENGINE = AggregatingMergeTree()");
    expect(tables.metrics.exponential_histogram).toBe("otel_metrics_exponential_histogram");
  });

  it("makes Replicated local tables and Distributed tables on a cluster", () => {
    const { statements } = ddl.createStatements({ signals: ["traces", "logs"], cluster: "prod" });
    expect(statements.map((item) => item.name)).toEqual([
      "database otel", "otel_traces_local", "otel_traces (Distributed)", "otel_traces_trace_id_ts_local", "otel_traces_trace_id_ts (Distributed)",
      "otel_traces_trace_id_ts_mv", "otel_logs_local", "otel_logs (Distributed)",
    ]);
    for (const statement of statements) expect(statement.sql).toContain("ON CLUSTER `prod`");
    expect(statements[1].sql).toContain("ENGINE = ReplicatedMergeTree()");
    expect(statements[3].sql).toContain("ENGINE = ReplicatedAggregatingMergeTree()");
    expect(statements[2].sql).toContain("ENGINE = Distributed('prod', 'otel', 'otel_traces_local', cityHash64(TraceId))");
    expect(statements[7].sql).toContain("Distributed('prod', 'otel', 'otel_logs_local', rand())");
    // The view reads the local table, where the inserts land.
    expect(statements[5].sql).toContain("FROM `otel`.`otel_traces_local`");
    expect(statements[5].sql).toContain("TO `otel`.`otel_traces_trace_id_ts_local`");
  });

  it("refuses names and options that are not safe", () => {
    expect(() => ddl.checkTableOptions({ signals: [] })).toThrow("Choose at least one signal.");
    expect(() => ddl.checkTableOptions({ signals: ["logs"], database: "otel; DROP" })).toThrow("The database name must start");
    expect(() => ddl.checkTableOptions({ signals: ["logs"], names: { logs: "1abc" } })).toThrow("The table name of logs must start");
    expect(() => ddl.checkTableOptions({ signals: ["logs"], cluster: "a`b" })).toThrow("The cluster name has characters");
    expect(() => ddl.checkTableOptions({ signals: ["logs"], ttlDays: { logs: -1 } })).toThrow("The TTL of logs must be");
  });
});

describe("collector config", () => {
  it("reads the password from the environment and turns off table creation", () => {
    const result = setup.collectorConfig({ signals: ["traces", "metrics"], endpoint: "tcp://ch:9000", database: "obs" });
    expect(result.config).toContain("password: ${env:CLICKHOUSE_PASSWORD}");
    expect(result.config).toContain("create_schema: false");
    expect(result.config).toContain("database: obs");
    expect(result.config).toContain("name: otel_metrics_exponential_histogram");
    expect(result.config).not.toContain("logs_table_name");
    expect(result.config).toContain("    traces:\n      receivers: [otlp]");
    expect(result.grantsSql).toContain("GRANT INSERT, SELECT ON `obs`.* TO otel_writer");
  });

  it("lets the exporter create the tables when asked, with ON CLUSTER", () => {
    const result = setup.collectorConfig({ signals: ["logs"], endpoint: "https://ch:8443", cluster: "prod", ttlDays: { logs: 3 }, createdByChops: false });
    expect(result.config).toContain("create_schema: true");
    expect(result.config).toContain("ttl: 72h");
    expect(result.config).toContain("cluster_name: prod");
    expect(result.grantsSql).toContain("ON CLUSTER `prod`");
  });

  it("refuses an address that is not a URL", () => {
    expect(() => setup.collectorConfig({ signals: ["logs"], endpoint: "ch:9000; rm -rf" })).toThrow("The ClickHouse address must look like");
  });
});

describe("create tables", () => {
  it("needs a confirmation, checks grants, and stops at the first error", async () => {
    otelAnswer = (sql) => (sql.includes("version()") ? [{ version: "26.9.1.1" }] : sql.includes("system.databases") ? [{ found: 0 }] : []);
    await expect(setup.createTables("c1", { signals: ["logs"] }, SESSION, {})).rejects.toThrow("Confirm the statements first.");
    grantAnswer = "0";
    await expect(setup.createTables("c1", { signals: ["logs"] }, SESSION, { confirm: true })).rejects.toThrow("Your ClickHouse user has no grant CREATE DATABASE ON `otel`.*");
    expect(userQueries.some((query) => query.startsWith("CREATE"))).toBe(false);
    grantAnswer = "1";
    const result = await setup.createTables("c1", { signals: ["logs"] }, SESSION, { confirm: true });
    expect(result).toMatchObject({ ok: true, ran: ["database otel", "otel_logs"] });
  });

  it("refuses a cluster that ClickHouse does not have", async () => {
    otelAnswer = (sql) => (sql.includes("version()") ? [{ version: "26.9.1.1" }] : sql.includes("system.clusters") ? [{ hosts: 0 }] : []);
    await expect(setup.planTables("c1", { signals: ["logs"], cluster: "nope" }, null)).rejects.toThrow('ClickHouse has no cluster "nope".');
  });
});

describe("table actions", () => {
  it("asks for the table name when a TTL deletes data", async () => {
    otelAnswer = tableWithTtl(30);
    const shorter = await actions.planAction(SOURCE, "logs", { kind: "ttl", days: 7 });
    expect(shorter.sql).toBe("ALTER TABLE `otel`.`otel_logs` MODIFY TTL toDateTime(Timestamp) + toIntervalDay(7)");
    expect(shorter.deletesData).toBe(true);
    const longer = await actions.planAction(SOURCE, "logs", { kind: "ttl", days: 60 });
    expect(longer.deletesData).toBe(false);
    await expect(actions.runAction(SOURCE, "logs", { kind: "ttl", days: 7 }, SESSION, { confirm: true, confirmTable: "otel_traces" })).rejects.toThrow('Type the table name "otel_logs" to confirm.');
    const result = await actions.runAction(SOURCE, "logs", { kind: "ttl", days: 7 }, SESSION, { confirm: true, confirmTable: "otel_logs" });
    expect(result.ok).toBe(true);
    expect(userQueries.at(-1)).toBe(shorter.sql);
  });

  it("does not change a TTL that is not time + interval", async () => {
    otelAnswer = (sql) => (sql.includes("FROM system.tables") ? [{ engine: "MergeTree", create_table_query: "CREATE TABLE t (x UInt8) ENGINE = MergeTree ORDER BY x TTL d + toIntervalDay(1) TO VOLUME 'cold'" }] : []);
    await expect(actions.planAction(SOURCE, "logs", { kind: "ttl", days: 7 })).rejects.toThrow("CHOps changes only a TTL of the form");
  });

  it("runs ON CLUSTER on the local table behind a Distributed table", async () => {
    otelAnswer = (sql, params) => {
      if (sql.includes("FROM system.tables") && params.table === "otel_logs") return [{ engine: "Distributed", engine_full: "Distributed('prod', 'otel', 'otel_logs_local', rand())", create_table_query: "" }];
      if (sql.includes("FROM system.tables")) return [{ engine: "ReplicatedMergeTree", create_table_query: "CREATE TABLE otel.otel_logs_local (x UInt8) TTL toDateTime(Timestamp) + toIntervalDay(3)" }];
      if (sql.includes("version()")) return [{ version: "26.1.1.1" }];
      return [];
    };
    const plan = await actions.planAction(SOURCE, "logs", { kind: "index", name: "idx_lower_body" });
    expect(plan.sql).toBe("ALTER TABLE `otel`.`otel_logs_local` ON CLUSTER `prod` ADD INDEX IF NOT EXISTS `idx_lower_body` lower(Body) TYPE tokenbf_v1(32768, 3, 0) GRANULARITY 8");
  });

  it("offers only exporter indexes and codecs from the list", async () => {
    otelAnswer = tableWithTtl(30);
    const missing = await actions.missingIndexes(SOURCE, "logs");
    expect(missing.present).toEqual(["idx_trace_id"]);
    expect(missing.indexes.some((index) => index.name === "idx_trace_id")).toBe(false);
    await expect(actions.planAction(SOURCE, "logs", { kind: "index", name: "my_index" })).rejects.toThrow("Choose one of the exporter indexes");
    await expect(actions.planAction(SOURCE, "logs", { kind: "codec", column: "Body", codec: "ZSTD(1)) DROP" })).rejects.toThrow("The codec must be one of");
    await expect(actions.planAction(SOURCE, "logs", { kind: "codec", column: "Nope", codec: "ZSTD(1)" })).rejects.toThrow("Choose a column of this table.");
    await expect(actions.planAction(SOURCE, "logs", { kind: "drop" })).rejects.toThrow('"kind" must be one of');
  });

  it("stops before the change when a grant is missing", async () => {
    otelAnswer = tableWithTtl(30);
    grantAnswer = "0";
    await expect(actions.runAction(SOURCE, "logs", { kind: "codec", column: "Body", codec: "ZSTD(1)" }, SESSION, { confirm: true })).rejects.toThrow("no grant ALTER MODIFY COLUMN ON otel.otel_logs");
    expect(userQueries.some((query) => query.startsWith("ALTER"))).toBe(false);
  });
});
