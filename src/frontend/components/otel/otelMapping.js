// SPDX-License-Identifier: Apache-2.0
// otelMapping.js - helpers for the OTel source screens. No React here, so the
// rules are easy to test.
//
// A field spec has the shapes of src/backend/otel/expressions.js. The review
// screen edits the simple shapes (a column, a column with a key or a unit, a
// fixed value). Other shapes (merged maps, a duration from two columns) are
// shown as "Combined" and kept as they are unless the admin picks a column.

// The drawer of the source screens is drawn at z-index 10001. A Select draws
// its open list at 4000 unless told otherwise, which is behind the drawer.
export const DRAWER_MENU_Z_INDEX = 10050;

export const NOT_MAPPED = "";
export const FIXED_VALUE = "__fixed__";
export const COMBINED = "__combined__";

function baseType(type) {
  let result = String(type || "");
  for (const wrapper of ["LowCardinality(", "Nullable("]) {
    while (result.startsWith(wrapper) && result.endsWith(")")) result = result.slice(wrapper.length, -1);
  }
  return result;
}

export function isMapOrJsonType(type) {
  return /^(Map\(|JSON|Object\('json'\))/.test(baseType(type));
}

export function isNumberType(type) {
  return /^(U?Int\d+|Float\d+|Decimal)/.test(baseType(type));
}

// What the "Source" dropdown of a field shows for its spec.
export function choiceOf(spec) {
  if (!spec) return NOT_MAPPED;
  if ("constant" in spec) return FIXED_VALUE;
  if (spec.columns || spec.start) return COMBINED;
  return spec.column;
}

// A short text for a spec that the dropdown cannot show as one column.
export function describeCombined(spec) {
  if (spec?.columns) return spec.columns.join(" + ");
  if (spec?.start) return `${spec.end} - ${spec.start} (${spec.unit || "ns"})`;
  return "";
}

// The new spec after the admin picks a choice in the dropdown.
export function specForChoice(choice, previous, fieldKind) {
  if (choice === NOT_MAPPED) return null;
  if (choice === FIXED_VALUE) return { constant: "constant" in (previous || {}) ? previous.constant : "" };
  if (choice === COMBINED) return previous;
  const spec = { column: choice };
  const sameColumnUnit = previous?.column === choice ? previous.unit : undefined;
  if (fieldKind === "time") spec.unit = sameColumnUnit ?? "auto";
  if (fieldKind === "duration") spec.unit = sameColumnUnit ?? "ns";
  return spec;
}

// Sets or clears the key of a Map or JSON column.
export function withKey(spec, key) {
  const next = { column: spec.column };
  if (spec.unit !== undefined) next.unit = spec.unit;
  if (key !== "") next.key = key;
  return next;
}

// The fields of a mapping without the ones that are not mapped.
export function cleanFields(fields) {
  return Object.fromEntries(Object.entries(fields).filter(([, spec]) => spec));
}

export function tableKey(item) {
  return `${item.database}.${item.table}`;
}

export const CUSTOM_TYPE = "Custom";

// The types an admin can choose for a source: one for each provider of the
// built-in mappings, then "Custom". A type has one mapping for each part it
// has. "Custom" has all parts and no mapping.
export function sourceTypes(builtInMappings, parts) {
  const types = [];
  for (const mapping of builtInMappings) {
    let type = types.find((item) => item.name === mapping.provider);
    if (!type) {
      type = { name: mapping.provider, parts: [] };
      types.push(type);
    }
    type.parts.push({ part: mapping.part, mappingId: mapping.id, defaultTable: mapping.defaultTable });
  }
  types.push({ name: CUSTOM_TYPE, parts: Object.keys(parts).map((part) => ({ part, mappingId: null, defaultTable: null })) });
  return types;
}

// A first choice of table for a part, from the usual table name of the type.
// It prefers the database that the admin chose, then the usual database.
// Gives null when no table has the usual name. The admin can change it.
export function guessTable(defaultTable, tables, chosenDatabase) {
  if (!defaultTable) return null;
  const dot = defaultTable.indexOf(".");
  const usualDatabase = dot > 0 ? defaultTable.slice(0, dot) : null;
  const name = dot > 0 ? defaultTable.slice(dot + 1) : defaultTable;
  // SigNoz names its Distributed tables "distributed_<local table>".
  const names = [name, name.replace(/^distributed_/, "")];
  for (const wanted of names) {
    const matches = tables.filter((table) => table.table === wanted);
    const pick =
      matches.find((table) => table.database === chosenDatabase) ||
      matches.find((table) => table.database === usualDatabase) ||
      (matches.length === 1 ? matches[0] : null);
    if (pick) return { database: pick.database, table: pick.table };
  }
  return null;
}

// The databases of the table list, in order.
export function databasesOf(tables) {
  return [...new Set(tables.map((table) => table.database))];
}

// The name, or the name with a number when another source has it.
export function uniqueName(name, takenNames) {
  if (!takenNames.includes(name)) return name;
  let number = 2;
  while (takenNames.includes(`${name} ${number}`)) number += 1;
  return `${name} ${number}`;
}

// Groups the problems of a 422 answer by part, then by field.
export function problemsByPart(problems) {
  const result = {};
  for (const problem of problems || []) {
    const part = problem.part ?? "source";
    result[part] ??= {};
    const field = problem.field ?? "table";
    (result[part][field] ??= []).push(problem.message);
  }
  return result;
}

// One value of the preview as short text.
export function previewText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
