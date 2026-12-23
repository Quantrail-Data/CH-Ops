// SPDX-License-Identifier: Apache-2.0
// preview.js - the sample rows of the mapping review screen.
//
// For each field, the preview shows the value as the table stores it and the
// value after conversion to the common model. A wrong unit or a wrong column
// is easy to see there.
//
// The names of the result columns start with "raw." and "value.". A plain
// field name such as "resource" could hide a table column of the same name,
// because ClickHouse lets an alias replace a column in the whole SELECT.

import { PARTS } from "./model.js";
import { fieldExpression, quoteIdentifier, rawExpression, timeFilter, isJsonType } from "./expressions.js";

export const PREVIEW_ROWS = 3;

// Gives the SQL of the preview. "from" is the table reference (see
// tableReference in clickhouse.js). "columns" is a Map of column name to type.
// Fields in "rawOnly" are shown as stored, without conversion, because their
// mapping is not complete yet (for example, a time column without a unit).
export function previewSql({ part, from, fields, rawOnly = {}, columns, timeBucket }) {
  const model = PARTS[part];
  const selects = [];
  for (const [field, spec] of Object.entries(rawOnly)) {
    selects.push(`${rawExpression(spec, columns)} AS ${quoteIdentifier(`raw.${field}`)}`);
  }
  for (const [field, spec] of Object.entries(fields)) {
    selects.push(`${rawExpression(spec, columns)} AS ${quoteIdentifier(`raw.${field}`)}`);
    selects.push(`${fieldExpression(model.fields[field].kind, spec, columns)} AS ${quoteIdentifier(`value.${field}`)}`);
  }
  const timeSpec = fields[model.timeField];
  const where = timeSpec ? `\nWHERE ${timeFilter(timeSpec, columns, timeBucket)}` : "";
  return `SELECT ${selects.join(",\n  ")}\nFROM ${from}${where}\nLIMIT ${PREVIEW_ROWS}`;
}

// Turns the rows of previewSql() into one entry for each field:
// { field, raw: [..], value: [..] }. A raw-only field has no "value".
export function previewByField(part, fields, rawOnly, columns, rows) {
  const model = PARTS[part];
  const result = Object.keys(rawOnly).map((field) => ({ field, raw: rows.map((row) => row[`raw.${field}`]) }));
  for (const [field, spec] of Object.entries(fields)) {
    const jsonColumn = spec.column && isJsonType(columns.get(spec.column)) && spec.key === undefined;
    const flatten = model.fields[field].kind === "attributes" && jsonColumn;
    result.push({
      field,
      raw: rows.map((row) => row[`raw.${field}`]),
      value: rows.map((row) => (flatten ? flattenJson(row[`value.${field}`]) : row[`value.${field}`])),
    });
  }
  return result;
}

// JSON text like {"http":{"route":"/a"}} becomes { "http.route": "/a" }.
export function flattenJson(text) {
  let value;
  try {
    value = typeof text === "string" ? JSON.parse(text) : text;
  } catch {
    return {};
  }
  const result = {};
  const walk = (item, path) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      for (const [key, child] of Object.entries(item)) walk(child, path ? `${path}.${key}` : key);
    } else if (path) {
      result[path] = typeof item === "string" ? item : JSON.stringify(item);
    }
  };
  walk(value, "");
  return result;
}

// Guesses the unit of a time stored as a number, from its size. A time near
// today is about 1.7e9 in seconds, 1.7e12 in ms, 1.7e15 in us, 1.7e18 in ns.
export function guessTimeUnit(value) {
  const number = Math.abs(Number(value));
  if (!Number.isFinite(number) || number === 0) return null;
  if (number >= 1e17) return "ns";
  if (number >= 1e14) return "us";
  if (number >= 1e11) return "ms";
  if (number >= 1e8) return "s";
  return null;
}
