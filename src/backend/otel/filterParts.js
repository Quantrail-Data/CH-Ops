// SPDX-License-Identifier: Apache-2.0
// filterParts.js - parts of the WHERE clause that the trace and log queries
// share: checks of user values, conditions on ids, and attribute lookups.

import { baseType, isIntegerType, isJsonType, quoteIdentifier, quoteString } from "./expressions.js";
import { LimitError } from "./limits.js";

const MAX_TEXT = 200;

// --- Values from the request --------------------------------------------------

export function text(value, name) {
  const result = String(value ?? "");
  if (result.length > MAX_TEXT) throw new LimitError(`"${name}" is longer than ${MAX_TEXT} characters.`);
  return result;
}

// Trace and span ids are hex. A UUID can come with dashes.
export function normalizeId(value, name) {
  const result = String(value ?? "").trim().toLowerCase().replace(/-/g, "");
  if (!/^[0-9a-f]{1,64}$/.test(result)) throw new LimitError(`"${name}" must be a hex id.`);
  return result;
}

export function milliseconds(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new LimitError(`"${name}" must be a number of milliseconds.`);
  return number;
}

// --- SQL parts -----------------------------------------------------------------

function uuidText(hex) {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// A condition on an id field. When the field is a plain column, the column is
// compared as it is stored, so ClickHouse can use the index on the id.
export function idCondition(context, field, paramName, hexId) {
  const spec = context.fields[field];
  if (spec?.column && spec.key === undefined) {
    const column = quoteIdentifier(spec.column);
    const type = baseType(context.columns.get(spec.column));
    if (type === "UUID") {
      if (hexId.length !== 32) return { sql: "0", params: {} };
      return { sql: `${column} = toUUID({${paramName}:String})`, params: { [paramName]: uuidText(hexId) } };
    }
    if (isIntegerType(type)) {
      if (hexId.length > 16) return { sql: "0", params: {} };
      return { sql: `${column} = {${paramName}:UInt64}`, params: { [paramName]: BigInt(`0x${hexId}`).toString() } };
    }
    if (type === "String" || type.startsWith("FixedString")) {
      return { sql: `${column} = {${paramName}:String}`, params: { [paramName]: hexId } };
    }
  }
  return { sql: `${context.expr(field)} = {${paramName}:String}`, params: { [paramName]: hexId } };
}

// The value of one key of an attributes field. A JSON column needs the key as
// a constant; a Map takes it as a parameter.
export function attributeValue(context, field, key, paramName) {
  const spec = context.fields[field];
  if (spec.column && spec.key === undefined && isJsonType(context.columns.get(spec.column))) {
    return { sql: `toString(getSubcolumn(${quoteIdentifier(spec.column)}, ${quoteString(key)}))`, params: {} };
  }
  return { sql: `${context.expr(field)}[{${paramName}:String}]`, params: { [paramName]: key } };
}
