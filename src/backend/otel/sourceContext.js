// SPDX-License-Identifier: Apache-2.0
// sourceContext.js - what a query needs to know about one table of a source.
//
// The pages ask for fields of the common model (model.js). The context turns a
// field name into the SQL expression of its mapping, for the columns that the
// table has now.

import { PARTS } from "./model.js";
import { findBuiltInMapping } from "./mappings/index.js";
import { fieldExpression, resolveSpec } from "./expressions.js";
import { readColumns } from "./sources.js";
import { tableReference } from "./clickhouse.js";

// The column list of a table changes only when its schema changes, so a short
// cache saves one query on each page load.
const COLUMNS_CACHE_MS = 60 * 1000;
const columnsCache = new Map();

export class OtelRequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function cachedColumns(clusterId, database, table, now = Date.now()) {
  const key = `${clusterId}\u0000${database}\u0000${table}`;
  const cached = columnsCache.get(key);
  if (cached && now - cached.readAt < COLUMNS_CACHE_MS) return cached.columns;
  const columns = await readColumns(clusterId, database, table);
  columnsCache.set(key, { columns, readAt: now });
  return columns;
}

export function forgetCachedColumns() {
  columnsCache.clear();
}

// The optional fields that a newer version of the built-in mapping added after
// the source was saved, for example span links in version 2. A source keeps
// working without them, and gets them when its table has the columns.
export function newBuiltInFields(mapping, builtIn) {
  if (!builtIn?.addedFields) return {};
  const savedVersion = Number(mapping.baseMappingVersion) || 1;
  const added = {};
  for (const [version, names] of Object.entries(builtIn.addedFields)) {
    if (Number(version) <= savedVersion) continue;
    for (const name of names) {
      if (builtIn.fields[name]) added[name] = builtIn.fields[name];
    }
  }
  return added;
}

export async function partContext(source, part) {
  const model = PARTS[part];
  const mapping = source.mappings.find((item) => item.part === part);
  if (!mapping) {
    throw new OtelRequestError(`The source "${source.name}" has no ${model.label.toLowerCase()} table.`);
  }
  const columns = await cachedColumns(source.clusterId, mapping.database, mapping.table);
  if (columns.size === 0) {
    throw new OtelRequestError(`The table ${mapping.database}.${mapping.table} does not exist any more.`, 404);
  }

  const builtIn = findBuiltInMapping(mapping.baseMappingId);
  const fields = {};
  for (const [name, spec] of Object.entries({ ...newBuiltInFields(mapping, builtIn), ...mapping.fields })) {
    const resolved = model.fields[name] ? resolveSpec(spec, columns) : null;
    if (resolved) fields[name] = resolved;
  }

  return {
    source,
    mapping,
    columns,
    fields,
    builtIn,
    from: tableReference(source, mapping),
    timeBucket: builtIn?.timeBucket ?? null,
    has: (field) => Boolean(fields[field]),
    expr: (field) => fieldExpression(model.fields[field].kind, fields[field], columns),
  };
}
