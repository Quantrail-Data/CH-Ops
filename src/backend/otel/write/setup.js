// SPDX-License-Identifier: Apache-2.0
// setup.js - the OTel Setup page: create the OTel tables, make a collector
// config for them, and check that data arrives.

import { quoteIdentifier, quoteString } from "../expressions.js";
import { runOtelQuery } from "../clickhouse.js";
import { checkTableOptions, createStatements, supportsFullTextSearch, tableNames } from "./ddl.js";
import { WriteError, checkGrants, runStatements } from "./session.js";

async function readServer(clusterId, cluster) {
  const [row] = await runOtelQuery(clusterId, "SELECT version() AS version");
  if (!cluster) return { version: row?.version ?? "", clusterHosts: 0 };
  const [hosts] = await runOtelQuery(clusterId, "SELECT count() AS hosts FROM system.clusters WHERE cluster = {cluster:String}", { cluster });
  return { version: row?.version ?? "", clusterHosts: Number(hosts?.hosts ?? 0) };
}

async function databaseExists(clusterId, database) {
  const [row] = await runOtelQuery(clusterId, "SELECT count() AS found FROM system.databases WHERE name = {database:String}", { database });
  return Number(row?.found) > 0;
}

// The grants that the statements need.
function neededGrants(options, newDatabase) {
  const on = `${quoteIdentifier(options.database)}.*`;
  const grants = [];
  if (newDatabase) grants.push({ grant: "CREATE DATABASE", on });
  grants.push({ grant: "CREATE TABLE", on });
  if (options.signals.includes("traces")) grants.push({ grant: "CREATE VIEW", on });
  return grants;
}

// The statements and the grant check, without running anything (a dry run).
export async function planTables(clusterId, rawOptions, session) {
  const options = checkTableOptions(rawOptions);
  const server = await readServer(clusterId, options.cluster);
  if (options.cluster && !server.clusterHosts) throw new WriteError(`ClickHouse has no cluster "${options.cluster}". See system.clusters.`);
  const fullTextSearch = supportsFullTextSearch(server.version);
  const plan = createStatements(options, { fullTextSearch });
  const newDatabase = !(await databaseExists(clusterId, options.database));
  const grants = session ? await checkGrants(session, neededGrants(options, newDatabase)) : [];
  return { ...plan, serverVersion: server.version, fullTextSearch, grants };
}

export async function createTables(clusterId, rawOptions, session, { confirm } = {}) {
  if (confirm !== true) throw new WriteError("Confirm the statements first.");
  const plan = await planTables(clusterId, rawOptions, session);
  const missing = plan.grants.filter((item) => item.granted === false);
  if (missing.length) throw new WriteError(`Your ClickHouse user has no grant ${missing.map((item) => `${item.grant} ON ${item.on}`).join(", ")}.`, 403);
  const result = await runStatements(session, plan.statements);
  return { ...result, tables: plan.tables };
}

// --- Collector config ---------------------------------------------------------------------

const ENDPOINT = /^(tcp|clickhouse|http|https):\/\/[A-Za-z0-9_.\-[\]:]+(\/[^\s'"]*)?$/;

function yamlLine(depth, text) {
  return `${"  ".repeat(depth)}${text}`;
}

// The collector config for the ClickHouse exporter. The password is never in
// it: the collector reads it from the environment variable CLICKHOUSE_PASSWORD.
// "createdByChops" turns off table creation in the exporter.
export function collectorConfig(rawOptions = {}) {
  const options = checkTableOptions(rawOptions);
  const endpoint = String(rawOptions.endpoint ?? "").trim();
  if (!ENDPOINT.test(endpoint)) throw new WriteError("The ClickHouse address must look like tcp://clickhouse:9000 or https://clickhouse:8443.");
  const names = tableNames(options);
  const createdByChops = rawOptions.createdByChops !== false;

  const lines = [
    "# OpenTelemetry Collector (contrib) config, made by CHOps.",
    "# Set the environment variables CLICKHOUSE_USER and CLICKHOUSE_PASSWORD.",
    "receivers:",
    "  otlp:",
    "    protocols:",
    "      grpc:",
    "        endpoint: 0.0.0.0:4317",
    "      http:",
    "        endpoint: 0.0.0.0:4318",
    "",
    "processors:",
    "  memory_limiter:",
    "    check_interval: 1s",
    "    limit_percentage: 80",
    "    spike_limit_percentage: 20",
    "",
    "exporters:",
    "  clickhouse:",
    yamlLine(2, `endpoint: ${endpoint}`),
    yamlLine(2, `database: ${options.database}`),
    yamlLine(2, "username: ${env:CLICKHOUSE_USER}"),
    yamlLine(2, "password: ${env:CLICKHOUSE_PASSWORD}"),
    yamlLine(2, `create_schema: ${createdByChops ? "false" : "true"}`),
  ];
  if (!createdByChops) {
    const days = Math.max(...Object.values(options.ttlDays));
    if (days > 0) lines.push(yamlLine(2, `ttl: ${days * 24}h`));
    if (options.cluster) lines.push(yamlLine(2, `cluster_name: ${options.cluster}`), yamlLine(2, "table_engine:"), yamlLine(3, "name: ReplicatedMergeTree"));
  }
  if (names.traces) lines.push(yamlLine(2, `traces_table_name: ${names.traces}`));
  if (names.logs) lines.push(yamlLine(2, `logs_table_name: ${names.logs}`));
  if (names.metrics) {
    lines.push(yamlLine(2, "metrics_tables:"));
    for (const [type, name] of Object.entries(names.metrics)) lines.push(yamlLine(3, `${type}:`), yamlLine(4, `name: ${name}`));
  }
  lines.push(
    yamlLine(2, "timeout: 10s"),
    yamlLine(2, "# Large inserts: at least 5000 rows, or one insert every 5 seconds."),
    yamlLine(2, "sending_queue:"),
    yamlLine(3, "num_consumers: 4"),
    yamlLine(3, "batch:"),
    yamlLine(4, "min_size: 5000"),
    yamlLine(4, "flush_timeout: 5s"),
    yamlLine(2, "retry_on_failure:"),
    yamlLine(3, "enabled: true"),
    yamlLine(3, "initial_interval: 5s"),
    yamlLine(3, "max_interval: 30s"),
    yamlLine(3, "max_elapsed_time: 300s"),
    "",
    "service:",
    "  pipelines:",
  );
  for (const signal of options.signals) {
    lines.push(yamlLine(2, `${signal}:`), yamlLine(3, "receivers: [otlp]"), yamlLine(3, "processors: [memory_limiter]"), yamlLine(3, "exporters: [clickhouse]"));
  }
  const config = `${lines.join("\n")}\n`;

  const docker = `docker run -d --name otel-collector \\
  -p 4317:4317 -p 4318:4318 \\
  -e CLICKHOUSE_USER=otel_writer \\
  -e CLICKHOUSE_PASSWORD='<password>' \\
  -v "$(pwd)/otel-collector.yaml:/etc/otelcol-contrib/config.yaml" \\
  otel/opentelemetry-collector-contrib:${String(rawOptions.collectorVersion || "0.166.0").replace(/^v/, "")}
`;

  const kubernetes = `# Kubernetes: keep the password in a Secret, and the config in a ConfigMap.
kubectl create secret generic otel-clickhouse \\
  --from-literal=CLICKHOUSE_USER=otel_writer \\
  --from-literal=CLICKHOUSE_PASSWORD='<password>'
kubectl create configmap otel-collector-config --from-file=config.yaml=otel-collector.yaml
# In the collector Deployment:
#   envFrom:
#     - secretRef:
#         name: otel-clickhouse
#   volumes:
#     - name: config
#       configMap:
#         name: otel-collector-config
#   (mount it at /etc/otelcol-contrib)
`;

  // The grants of the user that the collector writes with.
  const on = `${quoteIdentifier(options.database)}.*`;
  const grantsSql = `CREATE USER IF NOT EXISTS otel_writer IDENTIFIED BY '<password>'${options.cluster ? ` ON CLUSTER ${quoteIdentifier(options.cluster)}` : ""};
GRANT INSERT, SELECT ON ${on} TO otel_writer${options.cluster ? ` ON CLUSTER ${quoteIdentifier(options.cluster)}` : ""};${createdByChops ? "" : `\nGRANT CREATE DATABASE, CREATE TABLE, CREATE VIEW ON ${on} TO otel_writer;`}
`;
  return { config, docker, kubernetes, grantsSql, tables: names };
}

// --- Check data -----------------------------------------------------------------------------

// The new rows in each table since "since": the count and the newest rows.
export async function checkData(clusterId, rawOptions = {}, since) {
  const options = checkTableOptions(rawOptions);
  const names = tableNames(options);
  const sinceTime = new Date(since || Date.now() - 10 * 60000);
  if (Number.isNaN(sinceTime.getTime())) throw new WriteError('"since" must be a date and time.');
  const sinceText = sinceTime.toISOString().replace("T", " ").replace("Z", "");
  const tables = [];
  if (names.traces) tables.push({ signal: "traces", table: names.traces, time: "Timestamp", show: "ServiceName AS service, SpanName AS text" });
  if (names.logs) tables.push({ signal: "logs", table: names.logs, time: "Timestamp", show: "ServiceName AS service, substring(Body, 1, 200) AS text" });
  for (const [type, table] of Object.entries(names.metrics || {})) tables.push({ signal: `metrics ${type}`, table, time: "TimeUnix", show: "ServiceName AS service, MetricName AS text" });

  const results = [];
  for (const item of tables) {
    const from = `${quoteIdentifier(options.database)}.${quoteIdentifier(item.table)}`;
    const where = `${item.time} >= toDateTime64(${quoteString(sinceText)}, 3, 'UTC')`;
    try {
      const [count] = await runOtelQuery(clusterId, `SELECT count() AS rows FROM ${from} WHERE ${where}`);
      const newest = await runOtelQuery(clusterId, `SELECT toString(${item.time}) AS time, ${item.show} FROM ${from} WHERE ${where} ORDER BY ${item.time} DESC LIMIT 5`);
      results.push({ ...item, rows: Number(count?.rows ?? 0), newest });
    } catch (error) {
      results.push({ ...item, rows: 0, newest: [], error: error.message.slice(0, 300) });
    }
  }
  return { since: sinceTime.toISOString(), tables: results.map(({ show: _show, time: _time, ...rest }) => rest) };
}
