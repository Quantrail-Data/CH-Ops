// SPDX-License-Identifier: Apache-2.0
// actions.js - the write actions of the Storage page: change the TTL, add a
// skip index of the exporter, build an index for the old data, and change the
// codec of a column.
//
// Each action has two steps. planAction() makes the SQL and checks nothing in
// ClickHouse changes; the page shows it (a dry run). runAction() makes the
// same SQL again and runs it as the connected ClickHouse user. CHOps never
// drops a table or a column.

import { PARTS } from "../model.js";
import { quoteIdentifier, quoteString } from "../expressions.js";
import { runOtelQuery } from "../clickhouse.js";
import { readColumns } from "../sources.js";
import { findPhysicalTable, parseTtl } from "../storage.js";
import { exporterIndexes, supportsFullTextSearch } from "./ddl.js";
import { WriteError, checkGrants, runStatements } from "./session.js";

export const CODECS = ["ZSTD(1)", "ZSTD(3)", "ZSTD(6)", "LZ4", "LZ4HC(9)", "Delta, ZSTD(3)", "DoubleDelta, ZSTD(3)", "T64, ZSTD(3)", "Gorilla, ZSTD(3)", "Default"];
const ACTION_KINDS = ["ttl", "index", "materialize", "codec"];

// "time + interval" with an optional DELETE. Other TTL rules (moves to a
// volume, GROUP BY, more than one rule) are changed in the SQL editor.
const SIMPLE_TTL = /^(.+?)\s*\+\s*(?:toInterval(?:Day|Hour|Minute|Second)\(\d+\)|INTERVAL\s+\d+\s+(?:DAY|HOUR|MINUTE|SECOND))(\s+DELETE)?$/i;

function tableText(target) {
  return `${quoteIdentifier(target.database)}.${quoteIdentifier(target.table)}`;
}

function onCluster(target) {
  return target.cluster ? ` ON CLUSTER ${quoteIdentifier(target.cluster)}` : "";
}

function findMapping(source, part) {
  const mapping = source.mappings.find((item) => item.part === part);
  if (!mapping) throw new WriteError(`This source has no ${part} table.`, 404);
  return mapping;
}

async function serverVersion(clusterId) {
  const [row] = await runOtelQuery(clusterId, "SELECT version() AS version");
  return row?.version ?? "";
}

// The new TTL expression, from the current rule or from the time column.
async function ttlExpression(source, mapping, target, days) {
  const current = parseTtl(target.createTableQuery);
  if (current) {
    const match = SIMPLE_TTL.exec(current.text);
    if (!match) throw new WriteError(`The TTL of this table is "${current.text}". CHOps changes only a TTL of the form "time + interval". Change this one in the SQL editor.`);
    return { current, expression: `${match[1]} + toIntervalDay(${days})` };
  }
  const spec = mapping.fields[PARTS[mapping.part].timeField];
  const columns = await readColumns(source.clusterId, mapping.database, mapping.table);
  const type = columns.get(spec?.column) || "";
  if (!spec?.column || spec.key !== undefined || !/^DateTime/.test(type)) {
    throw new WriteError("This table has no TTL, and its time column is not a DateTime column. Set the TTL in the SQL editor.");
  }
  return { current: null, expression: `toDateTime(${quoteIdentifier(spec.column)}) + toIntervalDay(${days})` };
}

async function existingIndexes(source, target) {
  const rows = await runOtelQuery(
    source.clusterId,
    "SELECT name FROM system.data_skipping_indices WHERE database = {database:String} AND table = {table:String}",
    { database: target.database, table: target.table },
  );
  return new Set(rows.map((row) => row.name));
}

// The indexes of the exporter that the table does not have yet.
export async function missingIndexes(source, part) {
  const mapping = findMapping(source, part);
  if (!String(mapping.baseMappingId || "").startsWith("otel-exporter")) return { indexes: [], reason: "Only tables of the OpenTelemetry Collector exporter get the exporter indexes." };
  const target = await findPhysicalTable(source, mapping);
  if (!target) throw new WriteError("The table is not found.", 404);
  const fullTextSearch = supportsFullTextSearch(await serverVersion(source.clusterId));
  const have = await existingIndexes(source, target);
  const all = exporterIndexes(part, { fullTextSearch });
  return { indexes: all.filter((index) => !have.has(index.name)), present: all.filter((index) => have.has(index.name)).map((index) => index.name) };
}

// Makes the SQL of an action. Gives { target, sql, grants, deletesData, note }.
export async function planAction(source, part, action = {}) {
  if (!ACTION_KINDS.includes(action.kind)) throw new WriteError(`"kind" must be one of ${ACTION_KINDS.join(", ")}.`);
  const mapping = findMapping(source, part);
  const target = await findPhysicalTable(source, mapping);
  if (!target) throw new WriteError("The table is not found.", 404);
  const table = tableText(target);
  const on = `${target.database}.${target.table}`;

  if (action.kind === "ttl") {
    const days = Number(action.days);
    if (!Number.isInteger(days) || days < 1 || days > 3650) throw new WriteError("The TTL must be a number of days from 1 to 3650.");
    const { current, expression } = await ttlExpression(source, mapping, target, days);
    const shorter = !current || current.days === null || days < current.days;
    return {
      target,
      sql: `ALTER TABLE ${table}${onCluster(target)} MODIFY TTL ${expression}`,
      grants: [{ grant: "ALTER MODIFY TTL", on }],
      deletesData: shorter,
      note: shorter
        ? `Data older than ${days} days is deleted at the next merges. This cannot be undone.`
        : `ClickHouse keeps data for ${days} days from now on. Data that is already deleted does not come back.`,
    };
  }

  if (action.kind === "index" || action.kind === "materialize") {
    const known = exporterIndexes(part, { fullTextSearch: supportsFullTextSearch(await serverVersion(source.clusterId)) });
    const index = known.find((item) => item.name === action.name);
    if (!index) throw new WriteError("Choose one of the exporter indexes of this table.");
    if (action.kind === "index") {
      const granularity = index.granularity ? ` GRANULARITY ${index.granularity}` : "";
      return {
        target,
        sql: `ALTER TABLE ${table}${onCluster(target)} ADD INDEX IF NOT EXISTS ${quoteIdentifier(index.name)} ${index.expression} TYPE ${index.type}${granularity}`,
        grants: [{ grant: "ALTER ADD INDEX", on }],
        deletesData: false,
        note: "The index applies to new parts. Click Build for old data after it is added to build it for the parts that are already there.",
      };
    }
    return {
      target,
      sql: `ALTER TABLE ${table}${onCluster(target)} MATERIALIZE INDEX ${quoteIdentifier(index.name)}`,
      grants: [{ grant: "ALTER MATERIALIZE INDEX", on }],
      deletesData: false,
      note: "This is a mutation: ClickHouse rewrites the index of every part in the background. It uses disk and CPU while it runs. The Mutations list shows its progress.",
    };
  }

  // Codec.
  if (!CODECS.includes(action.codec)) throw new WriteError(`The codec must be one of ${CODECS.join("; ")}.`);
  const columns = await readColumns(source.clusterId, target.database, target.table);
  if (!columns.has(action.column)) throw new WriteError("Choose a column of this table.");
  return {
    target,
    sql: `ALTER TABLE ${table}${onCluster(target)} MODIFY COLUMN ${quoteIdentifier(action.column)} CODEC(${action.codec})`,
    grants: [{ grant: "ALTER MODIFY COLUMN", on }],
    deletesData: false,
    note: "The new codec applies to new parts only. Old parts keep their codec until a merge writes them again.",
  };
}

// Runs an action. "confirm" must be true, and an action that deletes data
// also needs the table name, typed by the person.
export async function runAction(source, part, action, session, { confirm, confirmTable } = {}) {
  const plan = await planAction(source, part, action);
  if (confirm !== true) throw new WriteError("Confirm the action first.");
  if (plan.deletesData && confirmTable !== plan.target.table) throw new WriteError(`Type the table name "${plan.target.table}" to confirm.`);
  const grants = await checkGrants(session, plan.grants);
  const missing = grants.filter((item) => item.granted === false);
  if (missing.length) throw new WriteError(`Your ClickHouse user has no grant ${missing.map((item) => `${item.grant} ON ${item.on}`).join(", ")}.`, 403);
  const result = await runStatements(session, [{ name: action.kind, sql: plan.sql }]);
  return { ...result, sql: plan.sql };
}

// The mutations of the table, newest first, on every shard.
export async function readMutations(source, part) {
  const mapping = findMapping(source, part);
  const target = await findPhysicalTable(source, mapping);
  if (!target) throw new WriteError("The table is not found.", 404);
  const from = target.cluster ? `cluster(${quoteString(target.cluster)}, system.mutations)` : "system.mutations";
  const rows = await runOtelQuery(
    source.clusterId,
    `SELECT hostName() AS host, mutation_id AS id, command, toString(create_time) AS created, is_done AS done,
  parts_to_do AS partsToDo, latest_fail_reason AS failReason
FROM ${from}
WHERE database = {database:String} AND table = {table:String}
ORDER BY create_time DESC LIMIT 50`,
    { database: target.database, table: target.table },
  );
  return { mutations: rows.map((row) => ({ ...row, done: Boolean(Number(row.done)), partsToDo: Number(row.partsToDo) })) };
}
