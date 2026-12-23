// SPDX-License-Identifier: Apache-2.0
// storage.js - the Storage view: what the OTel tables of a source cost on disk,
// and whether they are healthy.
//
// It reads only system tables (parts, columns, merges, part_log, tables), so it
// is fast on every source. A Distributed table has no parts of its own, so the
// view reads the local table behind it on every shard.

import { PARTS } from "./model.js";
import { quoteIdentifier, quoteString, timeAsDateTime64 } from "./expressions.js";
import { runOtelQuery, tableReference } from "./clickhouse.js";
import { readColumns } from "./sources.js";

const MAX_PARTITIONS = 400;
const MAX_COLUMNS = 20;

// Distributed('cluster', 'database', 'table', ...) gives the cluster and the
// local table behind a Distributed table.
export function parseDistributedEngine(engineFull) {
  const match = /^Distributed\(\s*'?([^',\s]+)'?\s*,\s*'?([^',\s]+)'?\s*,\s*'?([^',\s)]+)'?/.exec(engineFull || "");
  return match ? { cluster: match[1], database: match[2], table: match[3] } : null;
}

// A number setting of the SETTINGS clause of a CREATE TABLE statement, or null.
// A table setting such as parts_to_delay_insert replaces the server default.
export function tableSettingNumber(createTableQuery, settingName) {
  const text = String(createTableQuery ?? "");
  const settingsStart = text.lastIndexOf(" SETTINGS ");
  if (settingsStart < 0) return null;
  const match = text.slice(settingsStart).match(new RegExp(`\\b${settingName}\\s*=\\s*(\\d+)`));
  return match ? Number(match[1]) : null;
}

// The parts limits of one table: its own settings first, then the server defaults.
export function tablePartsLimits(createTableQuery, serverLimits) {
  return {
    delayInsert: tableSettingNumber(createTableQuery, "parts_to_delay_insert") ?? serverLimits?.delayInsert ?? null,
    throwInsert: tableSettingNumber(createTableQuery, "parts_to_throw_insert") ?? serverLimits?.throwInsert ?? null,
  };
}

// The TTL clause of a CREATE TABLE statement, and the days of data it keeps
// when it is a simple "time + interval" rule.
export function parseTtl(createTableQuery) {
  const match = /\bTTL\s+([\s\S]+?)(?:\s+SETTINGS\s|$)/.exec(createTableQuery || "");
  if (!match) return null;
  const text = match[1].trim();
  const days = (pattern, divisor) => {
    const found = pattern.exec(text);
    return found ? Number(found[1]) / divisor : null;
  };
  return {
    text,
    days:
      days(/toIntervalDay\((\d+)\)/, 1) ??
      days(/INTERVAL\s+(\d+)\s+DAY/i, 1) ??
      days(/toIntervalHour\((\d+)\)/, 24) ??
      days(/INTERVAL\s+(\d+)\s+HOUR/i, 24) ??
      days(/toIntervalSecond\((\d+)\)/, 86400),
  };
}

// The FROM part for a system table: on every shard, or on this server only.
function systemTable(name, cluster) {
  return cluster ? `cluster(${quoteString(cluster)}, system.${name})` : `system.${name}`;
}

async function readTableInfo(clusterId, database, table) {
  const rows = await runOtelQuery(
    clusterId,
    "SELECT engine, engine_full, create_table_query FROM system.tables WHERE database = {database:String} AND name = {table:String}",
    { database, table },
  );
  return rows[0] || null;
}

// Where the parts of a mapping's table are: { cluster, database, table }.
export async function findPhysicalTable(source, mapping) {
  const info = await readTableInfo(source.clusterId, mapping.database, mapping.table);
  if (!info) return null;
  const distributed = info.engine === "Distributed" ? parseDistributedEngine(info.engine_full) : null;
  if (distributed) {
    const local = await readTableInfo(source.clusterId, distributed.database, distributed.table);
    return { ...distributed, distributed: true, createTableQuery: local?.create_table_query ?? "" };
  }
  return {
    cluster: source.queryMode === "cluster" ? source.chClusterName : null,
    database: mapping.database,
    table: mapping.table,
    distributed: false,
    createTableQuery: info.create_table_query,
  };
}

async function optional(work) {
  try {
    return await work();
  } catch {
    return null;
  }
}

async function readMappingStorage(source, mapping, partsLimits) {
  const target = await findPhysicalTable(source, mapping);
  if (!target) return { part: mapping.part, database: mapping.database, table: mapping.table, missing: true };

  const run = (sql) => runOtelQuery(source.clusterId, sql, { database: target.database, table: target.table });
  const where = "database = {database:String} AND table = {table:String}";
  const parts = systemTable("parts", target.cluster);

  const [totals] = await run(`SELECT sum(rows) AS rows, sum(bytes_on_disk) AS bytesOnDisk,
  sum(data_compressed_bytes) AS compressedBytes, sum(data_uncompressed_bytes) AS uncompressedBytes,
  count() AS parts, uniqExact(partition) AS partitions
FROM ${parts} WHERE active AND ${where}`);

  const partitions = await run(`SELECT partition, sum(rows) AS rows, sum(bytes_on_disk) AS bytesOnDisk, count() AS parts
FROM ${parts} WHERE active AND ${where}
GROUP BY partition ORDER BY partition DESC LIMIT ${MAX_PARTITIONS}`);

  const [partsPerPartition] = await run(`SELECT max(parts) AS maxParts FROM (
  SELECT hostName() AS host, partition, count() AS parts FROM ${parts} WHERE active AND ${where} GROUP BY host, partition)`);

  const hosts = await run(`SELECT hostName() AS host, sum(rows) AS rows, sum(bytes_on_disk) AS bytesOnDisk, count() AS parts
FROM ${parts} WHERE active AND ${where} GROUP BY host ORDER BY host`);

  const columns = await run(`SELECT name, any(type) AS type, any(compression_codec) AS codec, sum(data_compressed_bytes) AS compressedBytes,
  sum(data_uncompressed_bytes) AS uncompressedBytes
FROM ${systemTable("columns", target.cluster)} WHERE ${where}
GROUP BY name ORDER BY compressedBytes DESC LIMIT ${MAX_COLUMNS}`);

  const [merges] = await run(`SELECT count() AS running, sum(total_size_bytes_compressed) AS bytes
FROM ${systemTable("merges", target.cluster)} WHERE ${where}`);

  // system.part_log exists only when the server turns it on.
  const writesPerHour = await optional(() => run(`SELECT toStartOfHour(event_time) AS hour, sum(rows) AS rows
FROM ${systemTable("part_log", target.cluster)}
WHERE event_type = 'NewPart' AND ${where} AND event_time > now() - INTERVAL 24 HOUR
GROUP BY hour ORDER BY hour`));

  return {
    part: mapping.part,
    database: mapping.database,
    table: mapping.table,
    physical: { cluster: target.cluster, database: target.database, table: target.table, distributed: target.distributed },
    totals,
    partitions,
    maxPartsInPartition: Number(partsPerPartition?.maxParts ?? 0),
    partsLimits: tablePartsLimits(target.createTableQuery, partsLimits),
    hosts,
    columns,
    merges,
    writesPerHour,
    ttl: parseTtl(target.createTableQuery),
    dataRange: await optional(() => readDataRange(source, mapping)),
  };
}

// The oldest and the newest time in the table. On a time column that is in
// the partition key, ClickHouse answers this from part metadata, not data.
async function readDataRange(source, mapping) {
  const spec = mapping.fields[PARTS[mapping.part].timeField];
  if (!spec?.column || spec.key !== undefined) return null;
  const columns = await readColumns(source.clusterId, mapping.database, mapping.table);
  const type = columns.get(spec.column);
  if (!type) return null;
  const column = quoteIdentifier(spec.column);
  const [row] = await runOtelQuery(
    source.clusterId,
    `SELECT ${timeAsDateTime64(`min(${column})`, type, spec.unit)} AS oldest, ${timeAsDateTime64(`max(${column})`, type, spec.unit)} AS newest
FROM ${tableReference(source, mapping)}`,
  );
  return row || null;
}

async function readPartsLimits(clusterId) {
  const rows = await optional(() => runOtelQuery(
    clusterId,
    "SELECT name, value FROM system.merge_tree_settings WHERE name IN ('parts_to_delay_insert', 'parts_to_throw_insert')",
  ));
  const value = (name) => Number(rows?.find((row) => row.name === name)?.value) || null;
  return { delayInsert: value("parts_to_delay_insert"), throwInsert: value("parts_to_throw_insert") };
}

export async function readSourceStorage(source) {
  const partsLimits = await readPartsLimits(source.clusterId);
  const mappings = [];
  for (const mapping of source.mappings) mappings.push(await readMappingStorage(source, mapping, partsLimits));
  return { mappings };
}
