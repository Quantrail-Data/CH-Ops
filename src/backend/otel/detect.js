// SPDX-License-Identifier: Apache-2.0
// detect.js - finds OTel tables on a cluster and suggests a mapping for each.
//
// Detection reads columns, not table names: users can rename the tables, and
// the OTel Collector exporter can write to any database.

import { BUILT_IN_MAPPINGS } from "./mappings/index.js";
import { PARTS } from "./model.js";
import { resolveSpec, usedColumns, quoteString } from "./expressions.js";

// Only tables that have at least one detection column are read, so a cluster
// with many tables does not send its whole column list.
function detectionColumnNames() {
  const names = new Set();
  for (const mapping of BUILT_IN_MAPPINGS) for (const name of mapping.detectColumns) names.add(name);
  return [...names].sort();
}

export function tableListSql() {
  const names = detectionColumnNames().map(quoteString).join(", ");
  return `SELECT c.database AS database, c.table AS table, t.engine AS engine, c.name AS name, c.type AS type
FROM system.columns AS c
INNER JOIN system.tables AS t ON t.database = c.database AND t.name = c.table
WHERE (c.database, c.table) IN (SELECT database, table FROM system.columns WHERE name IN (${names}))
  AND (c.database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema') OR c.table = 'opentelemetry_span_log')
ORDER BY c.database, c.table, c.position`;
}

// Rows of tableListSql() become [{ database, table, engine, columns: Map }].
export function groupColumns(rows) {
  const tables = new Map();
  for (const row of rows) {
    const id = `${row.database}.${row.table}`;
    if (!tables.has(id)) tables.set(id, { database: row.database, table: row.table, engine: row.engine, columns: new Map() });
    tables.get(id).columns.set(row.name, row.type);
  }
  return [...tables.values()];
}

// Resolves every field of a built-in mapping against one table.
export function resolveMapping(mapping, columns) {
  const fields = {};
  const missing = [];
  for (const [field, spec] of Object.entries(mapping.fields)) {
    const resolved = resolveSpec(spec, columns);
    if (resolved) fields[field] = resolved;
    else missing.push(field);
  }
  return { fields, missing };
}

// SigNoz has a Distributed table "distributed_x" over a local table "x".
// When both match, only the Distributed table is suggested.
function isCoveredByDistributedTable(table, tables) {
  return tables.some(
    (other) => other.engine === "Distributed" && other.database === table.database && other.table === `distributed_${table.table}`,
  );
}

// Gives the suggestions, best first: one entry for each table and built-in
// mapping whose detection columns the table has.
export function suggestMappings(tables) {
  const suggestions = [];
  for (const table of tables) {
    if (isCoveredByDistributedTable(table, tables)) continue;
    for (const mapping of BUILT_IN_MAPPINGS) {
      if (!mapping.detectColumns.every((name) => table.columns.has(name))) continue;
      if ((mapping.rejectColumns || []).some((name) => table.columns.has(name))) continue;
      const { fields, missing } = resolveMapping(mapping, table.columns);
      const requiredMissing = missing.filter((field) => PARTS[mapping.part].fields[field]?.required);
      suggestions.push({
        part: mapping.part,
        mappingId: mapping.id,
        mappingVersion: mapping.version,
        provider: mapping.provider,
        fits: mapping.fits,
        database: table.database,
        table: table.table,
        engine: table.engine,
        fields,
        missingFields: missing,
        complete: requiredMissing.length === 0,
      });
    }
  }
  return suggestions.sort(
    (a, b) => Number(b.complete) - Number(a.complete) || a.missingFields.length - b.missingFields.length,
  );
}

// Compares a saved mapping with the columns that the table has now.
// Gives the fields that read a column that is gone or has a new type.
// A new column in the table is not a change.
export function findChangedFields(fields, savedColumnTypes, columns) {
  const changed = [];
  for (const [field, spec] of Object.entries(fields)) {
    for (const name of usedColumns(spec)) {
      if (columns.get(name) !== savedColumnTypes[name]) {
        changed.push(field);
        break;
      }
    }
  }
  return changed;
}

// The name and type of each column that the mapping reads, to save with it.
export function columnTypesOf(fields, columns) {
  const types = {};
  for (const spec of Object.values(fields)) {
    for (const name of usedColumns(spec)) if (columns.has(name)) types[name] = columns.get(name);
  }
  return types;
}
