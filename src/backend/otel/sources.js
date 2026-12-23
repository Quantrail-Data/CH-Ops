// SPDX-License-Identifier: Apache-2.0
// sources.js - the steps that add an OTel source: detect, preview, check, save.
//
// The admin's browser sends a draft. A draft is checked against the real
// columns of each table before CHOps saves it, so a saved mapping always fits
// its table at the time of saving.

import { PARTS, isKnownPart } from "./model.js";
import { findBuiltInMapping } from "./mappings/index.js";
import { tableListSql, groupColumns, suggestMappings, columnTypesOf, findChangedFields, resolveMapping } from "./detect.js";
import { findMappingProblems } from "./validate.js";
import { previewSql, previewByField, guessTimeUnit } from "./preview.js";
import { isIntegerType } from "./expressions.js";
import { runOtelQuery, tableReference } from "./clickhouse.js";
import { LimitError, getOtelLimits, timeRangeParams } from "./limits.js";

const MAX_NAME_LENGTH = 100;
const SCHEMA_CHECK_CACHE_MS = 5 * 60 * 1000;

// ClickHouse clusters of the server, with their number of shards.
export async function readClickHouseClusters(clusterId) {
  try {
    const rows = await runOtelQuery(
      clusterId,
      "SELECT cluster AS name, max(shard_num) AS shards FROM system.clusters GROUP BY cluster ORDER BY cluster",
    );
    return rows.map((row) => ({ name: row.name, shards: Number(row.shards) }));
  } catch {
    return [];
  }
}

export async function readColumns(clusterId, database, table) {
  const rows = await runOtelQuery(
    clusterId,
    "SELECT name, type FROM system.columns WHERE database = {database:String} AND table = {table:String} ORDER BY position",
    { database, table },
  );
  return new Map(rows.map((row) => [row.name, row.type]));
}

// Finds the OTel tables of a cluster. A local table on a server with more
// than one shard is read through cluster(), so that mode is suggested then.
export async function detectSources(clusterId) {
  const tables = groupColumns(await runOtelQuery(clusterId, tableListSql()));
  const clickHouseClusters = await readClickHouseClusters(clusterId);
  const shardedCluster = clickHouseClusters.find((cluster) => cluster.shards > 1) || null;
  const suggestions = suggestMappings(tables).map((suggestion) => ({
    ...suggestion,
    suggestedQueryMode: suggestion.engine !== "Distributed" && shardedCluster ? "cluster" : "direct",
  }));
  return { suggestions, clickHouseClusters, suggestedChClusterName: shardedCluster?.name ?? null };
}

// Applies the built-in mapping of a source type to a table that the admin
// chose: the fields that the table has, and the required fields it has not.
export async function applyBuiltInMapping(clusterId, mappingId, database, table) {
  const mapping = findBuiltInMapping(mappingId);
  if (!mapping) throw new LimitError(`Unknown mapping "${mappingId}".`);
  const columns = await readColumns(clusterId, database, table);
  if (columns.size === 0) throw new LimitError(`The table ${database}.${table} does not exist, or CHOps cannot read its columns.`);
  const { fields, missing } = resolveMapping(mapping, columns);
  const model = PARTS[mapping.part];
  return {
    part: mapping.part,
    baseMappingId: mapping.id,
    provider: mapping.provider,
    fits: mapping.fits,
    database,
    table,
    fields,
    missingRequired: missing.filter((field) => model.fields[field]?.required).map((field) => model.fields[field].label),
  };
}

export async function listTables(clusterId) {
  return runOtelQuery(
    clusterId,
    `SELECT database, name AS table, engine FROM system.tables
WHERE database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema') OR name = 'opentelemetry_span_log'
ORDER BY database, name`,
  );
}

function checkSourceSettings(draft, clickHouseClusters) {
  const problems = [];
  const name = typeof draft.name === "string" ? draft.name.trim() : "";
  if (!name) problems.push({ part: null, field: "name", message: "Give the source a name." });
  if (name.length > MAX_NAME_LENGTH) problems.push({ part: null, field: "name", message: `The name is longer than ${MAX_NAME_LENGTH} characters.` });
  if (!["direct", "cluster"].includes(draft.queryMode)) {
    problems.push({ part: null, field: "queryMode", message: 'The query mode must be "direct" or "cluster".' });
  }
  if (draft.queryMode === "cluster" && !clickHouseClusters.some((cluster) => cluster.name === draft.chClusterName)) {
    problems.push({ part: null, field: "chClusterName", message: "Choose a ClickHouse cluster from system.clusters." });
  }
  if (!Array.isArray(draft.mappings) || draft.mappings.length === 0) {
    problems.push({ part: null, field: "mappings", message: "Add at least one table." });
  }
  return problems;
}

// Checks a whole draft source. Gives { problems, source }: "source" is ready
// to save when "problems" is empty.
export async function checkDraftSource(clusterId, draft) {
  const clickHouseClusters = await readClickHouseClusters(clusterId);
  const problems = checkSourceSettings(draft, clickHouseClusters);
  const mappings = [];
  const seenParts = new Set();

  for (const mapping of Array.isArray(draft.mappings) ? draft.mappings : []) {
    const part = mapping?.part;
    if (!isKnownPart(part)) {
      problems.push({ part, field: null, message: `Unknown part: ${part}.` });
      continue;
    }
    if (seenParts.has(part)) {
      problems.push({ part, field: null, message: `${PARTS[part].label} is in the source more than once.` });
      continue;
    }
    seenParts.add(part);

    const builtIn = mapping.baseMappingId ? findBuiltInMapping(mapping.baseMappingId) : null;
    if (mapping.baseMappingId && !builtIn) {
      problems.push({ part, field: null, message: `Unknown built-in mapping: ${mapping.baseMappingId}.` });
      continue;
    }
    const columns = await readColumns(clusterId, String(mapping.database ?? ""), String(mapping.table ?? ""));
    if (columns.size === 0) {
      problems.push({ part, field: null, message: `The table ${mapping.database}.${mapping.table} does not exist.` });
      continue;
    }
    for (const problem of findMappingProblems(part, mapping.fields, columns)) problems.push({ part, ...problem });
    mappings.push({
      part,
      baseMappingId: builtIn?.id ?? null,
      baseMappingVersion: builtIn?.version ?? null,
      database: mapping.database,
      table: mapping.table,
      fields: mapping.fields,
      columnTypes: columnTypesOf(mapping.fields || {}, columns),
    });
  }

  const source = {
    clusterId,
    name: typeof draft.name === "string" ? draft.name.trim() : "",
    queryMode: draft.queryMode,
    chClusterName: draft.queryMode === "cluster" ? draft.chClusterName : null,
    mappings,
  };
  return { problems, source };
}

// Splits the fields of a draft mapping: fields without problems are
// converted. A field with a problem whose column exists (for example, a time
// column without a unit) is shown as stored, so the admin can see its values.
function splitFieldsForPreview(part, fields, columns) {
  const problemFields = new Set(findMappingProblems(part, fields, columns).map((problem) => problem.field));
  const ready = {};
  const rawOnly = {};
  for (const [field, spec] of Object.entries(fields || {})) {
    if (!PARTS[part].fields[field]) continue;
    if (!problemFields.has(field)) ready[field] = spec;
    else if (typeof spec?.column === "string" && columns.has(spec.column)) rawOnly[field] = { column: spec.column };
  }
  return { ready, rawOnly };
}

// Sample rows of one draft mapping, before and after conversion. Reads the
// last 24 hours first, then the longest range that App Config allows.
export async function previewDraftMapping(clusterId, draft) {
  const { part, database, table, fields, baseMappingId } = draft.mapping || {};
  if (!isKnownPart(part)) return { problems: [{ field: null, message: `Unknown part: ${part}.` }], fields: [] };
  const columns = await readColumns(clusterId, String(database ?? ""), String(table ?? ""));
  if (columns.size === 0) {
    return { problems: [{ field: null, message: `The table ${database}.${table} does not exist.` }], fields: [] };
  }

  const problems = findMappingProblems(part, fields, columns);
  const { ready, rawOnly } = splitFieldsForPreview(part, fields, columns);
  const timeBucket = baseMappingId ? findBuiltInMapping(baseMappingId)?.timeBucket : undefined;
  const from = tableReference({ queryMode: draft.queryMode, chClusterName: draft.chClusterName }, { database, table });
  const now = new Date();
  const maxMinutes = getOtelLimits().maxRangeMinutes;
  let rows = [];
  let rangeMinutes = 0;
  // With no mapped field there is nothing to show, and the SQL would have no columns.
  const hasFieldsToShow = Object.keys(ready).length > 0 || Object.keys(rawOnly).length > 0;
  const sql = hasFieldsToShow ? previewSql({ part, from, fields: ready, rawOnly, columns, timeBucket }) : null;
  for (const minutes of sql ? [Math.min(24 * 60, maxMinutes), maxMinutes] : []) {
    rangeMinutes = minutes;
    rows = await runOtelQuery(clusterId, sql, timeRangeParams({ from: new Date(now - minutes * 60000), to: now }));
    if (rows.length) break;
  }

  const guessedUnits = {};
  for (const [field, spec] of Object.entries(rawOnly)) {
    if (PARTS[part].fields[field].kind === "time" && isIntegerType(columns.get(spec.column))) {
      const unit = guessTimeUnit(rows[0]?.[`raw.${field}`]);
      if (unit) guessedUnits[field] = unit;
    }
  }

  return {
    problems,
    rangeMinutes,
    fields: previewByField(part, ready, rawOnly, columns, rows),
    guessedUnits,
    columns: [...columns].map(([name, type]) => ({ name, type })),
  };
}

// Which fields of each mapping read a column that is gone or has a new type.
// The result is kept for 5 minutes, because the OTel pages ask for it often.
const schemaChecks = new Map();

export async function checkSourceSchema(source, { useCache = true } = {}) {
  const cached = schemaChecks.get(source.id);
  if (useCache && cached && Date.now() - cached.at < SCHEMA_CHECK_CACHE_MS && cached.updatedAt === source.updatedAt) {
    return cached.result;
  }
  const result = {};
  for (const mapping of source.mappings) {
    const columns = await readColumns(source.clusterId, mapping.database, mapping.table);
    result[mapping.part] = findChangedFields(mapping.fields, mapping.columnTypes, columns);
  }
  schemaChecks.set(source.id, { at: Date.now(), updatedAt: source.updatedAt, result });
  return result;
}

export function forgetSchemaCheck(sourceId) {
  schemaChecks.delete(sourceId);
}
