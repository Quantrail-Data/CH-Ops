// SPDX-License-Identifier: Apache-2.0
// expressions.js - turns one mapped field into a SQL expression.
//
// A field spec in a mapping has one of these shapes:
//   { column: "Name" }                         a column
//   { column: "Name", unit: "ns" }             a time or duration column
//   { column: "Attrs", key: "service.name" }   a key of a Map or JSON column
//   { columns: ["a", "b"] }                    Map columns merged into one
//   { start: "a", end: "b", unit: "us" }       a duration from two time columns
//   { constant: "clickhouse" }                 a fixed text
//   { anyOf: [spec, spec] }                    the first spec that fits the table
//
// Column names come only from the table's own column list, and every name is
// quoted. Keys and constants are quoted as SQL strings. No other text from a
// mapping reaches the SQL.

const MAX_TEXT_LENGTH = 200;

export function quoteIdentifier(name) {
  return "`" + String(name).replace(/\\/g, "\\\\").replace(/`/g, "\\`") + "`";
}

export function quoteString(text) {
  return "'" + String(text).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

export function quoteTable(database, table) {
  return `${quoteIdentifier(database)}.${quoteIdentifier(table)}`;
}

// "LowCardinality(Nullable(String))" becomes "String".
export function baseType(type) {
  let result = String(type || "");
  for (const wrapper of ["LowCardinality(", "Nullable("]) {
    while (result.startsWith(wrapper) && result.endsWith(")")) {
      result = result.slice(wrapper.length, -1);
    }
  }
  return result;
}

export function isIntegerType(type) {
  return /^U?Int(8|16|32|64|128|256)$/.test(baseType(type));
}

function isNumberType(type) {
  return isIntegerType(type) || /^(Float32|Float64|Decimal)/.test(baseType(type));
}

function isTimeType(type) {
  return /^DateTime(64)?(\(|$)/.test(baseType(type));
}

function isJsonType(type) {
  return /^(JSON|Object\('json'\))/.test(baseType(type));
}

function mapValueType(type) {
  const match = /^Map\((.*),\s*(.+)\)$/.exec(baseType(type));
  return match ? match[2] : null;
}

// Gives the spec that fits the table, or null. "columns" is a Map of
// column name to type.
export function resolveSpec(spec, columns) {
  if (!spec || typeof spec !== "object") return null;
  if (Array.isArray(spec.anyOf)) {
    for (const choice of spec.anyOf) {
      const resolved = resolveSpec(choice, columns);
      if (resolved) return resolved;
    }
    return null;
  }
  if ("constant" in spec) return { constant: String(spec.constant) };
  if (Array.isArray(spec.columns)) {
    const present = spec.columns.filter((name) => columns.has(name));
    return present.length ? { columns: present } : null;
  }
  if (spec.start && spec.end) {
    if (!columns.has(spec.start) || !columns.has(spec.end)) return null;
    return { start: spec.start, end: spec.end, unit: spec.unit || "ns" };
  }
  if (spec.column && columns.has(spec.column)) {
    const resolved = { column: spec.column };
    if (spec.key !== undefined) resolved.key = String(spec.key);
    if (spec.unit !== undefined) resolved.unit = spec.unit;
    return resolved;
  }
  return null;
}

// The columns that a resolved spec reads.
export function usedColumns(spec) {
  if (!spec) return [];
  if (spec.columns) return [...spec.columns];
  if (spec.start) return [spec.start, spec.end];
  if (spec.column) return [spec.column];
  return [];
}

// The value of a spec before conversion, as the table stores it. The review
// screen shows it next to the converted value.
export function rawExpression(spec, columns) {
  if ("constant" in spec) return quoteString(spec.constant);
  if (spec.columns) return `toString(tuple(${spec.columns.map(quoteIdentifier).join(", ")}))`;
  if (spec.start) return `toString(tuple(${quoteIdentifier(spec.start)}, ${quoteIdentifier(spec.end)}))`;
  const column = quoteIdentifier(spec.column);
  if (spec.key !== undefined) {
    return isJsonType(columns.get(spec.column))
      ? `toString(getSubcolumn(${column}, ${quoteString(spec.key)}))`
      : `toString(${column}[${quoteString(spec.key)}])`;
  }
  return `toString(${column})`;
}

// The value of a spec in the common model. "kind" comes from model.js.
export function fieldExpression(kind, spec, columns) {
  if ("constant" in spec) return quoteString(spec.constant);

  if (spec.columns) {
    const parts = spec.columns.map((name) => mapAsStrings(quoteIdentifier(name), columns.get(name)));
    return parts.length === 1 ? parts[0] : `mapConcat(${parts.join(", ")})`;
  }

  if (spec.start) {
    const difference = `(toInt64(${quoteIdentifier(spec.end)}) - toInt64(${quoteIdentifier(spec.start)}))`;
    return durationInNanoseconds(difference, spec.unit);
  }

  const type = columns.get(spec.column);
  let value = quoteIdentifier(spec.column);
  let valueType = type;
  if (spec.key !== undefined) {
    if (isJsonType(type)) {
      value = `toString(getSubcolumn(${value}, ${quoteString(spec.key)}))`;
      valueType = "String";
    } else {
      value = `${value}[${quoteString(spec.key)}]`;
      valueType = mapValueType(type) || "String";
    }
  }
  return convert(kind, value, valueType, spec.unit);
}

function convert(kind, value, type, unit) {
  switch (kind) {
    case "id":
      return idAsText(value, type);
    case "time":
      return timeAsDateTime64(value, type, unit);
    case "duration":
      return durationInNanoseconds(value, unit);
    case "status":
      return statusAsText(value, type);
    case "spanKind":
      return spanKindAsText(value, type);
    case "attributes":
      return attributesExpression(value, type);
    case "number":
      return baseType(type) === "Bool" ? `toUInt8(${value})` : value;
    case "array":
      return value;
    default:
      return baseType(type) === "String" ? value : `toString(${value})`;
  }
}

function idAsText(value, type) {
  const base = baseType(type);
  if (base === "UUID") return `lower(replaceAll(toString(${value}), '-', ''))`;
  if (isIntegerType(type)) return `if(${value} = 0, '', leftPad(lower(hex(${value})), 16, '0'))`;
  return base === "String" ? value : `toString(${value})`;
}

// Every time becomes DateTime64(9), so all sources give the same type.
export function timeAsDateTime64(value, type, unit) {
  if (isTimeType(type)) return `toDateTime64(${value}, 9)`;
  switch (unit) {
    case "ns":
      return `fromUnixTimestamp64Nano(toInt64(${value}))`;
    case "us":
      return `toDateTime64(fromUnixTimestamp64Micro(toInt64(${value})), 9)`;
    case "ms":
      return `toDateTime64(fromUnixTimestamp64Milli(toInt64(${value})), 9)`;
    case "s":
      return `toDateTime64(${value}, 9)`;
    default:
      throw new Error("A time stored as a number needs a unit: ns, us, ms or s.");
  }
}

function durationInNanoseconds(value, unit) {
  switch (unit || "ns") {
    case "ns":
      return `toUInt64(${value})`;
    case "us":
      return `toUInt64(${value} * 1000)`;
    case "ms":
      return `toUInt64(${value} * 1000000)`;
    case "s":
      return `toUInt64(${value} * 1000000000)`;
    default:
      throw new Error("A duration needs a unit: ns, us, ms or s.");
  }
}

// OTLP numbers: 0 unset, 1 ok, 2 error. Text values differ by schema version
// ("STATUS_CODE_ERROR", "Error", "ERROR"), so the text is searched.
function statusAsText(value, type) {
  if (isNumberType(type)) return `multiIf(${value} = 2, 'error', ${value} = 1, 'ok', 'unset')`;
  const text = `toString(${value})`;
  return `multiIf(positionCaseInsensitive(${text}, 'error') > 0, 'error', positionCaseInsensitive(${text}, 'ok') > 0, 'ok', 'unset')`;
}

// OTLP numbers: 1 internal, 2 server, 3 client, 4 producer, 5 consumer.
// Text values can be "SPAN_KIND_SERVER", "Server" or "SERVER".
function spanKindAsText(value, type) {
  if (isNumberType(type)) {
    return `arrayElement(['unspecified', 'internal', 'server', 'client', 'producer', 'consumer'], toUInt8(${value}) + 1)`;
  }
  return `lower(replaceRegexpOne(toString(${value}), '^SPAN_KIND_', ''))`;
}

// JSON columns come back as JSON text. The backend turns that text into
// key and value pairs after the query (see flattenJson in preview.js).
function attributesExpression(value, type) {
  if (isJsonType(type)) return `toString(${value})`;
  if (mapValueType(type)) return mapAsStrings(value, type);
  return `toString(${value})`;
}

function mapAsStrings(value, type) {
  if (isJsonType(type)) return `toString(${value})`;
  const valueType = mapValueType(type);
  if (!valueType || baseType(valueType) === "String") return value;
  return `mapApply((key, item) -> (key, toString(item)), ${value})`;
}

// The time filter. The raw column stays on the left, so ClickHouse can use the
// partition key, the sort key and the minmax indexes. The range comes in as
// the query parameters otel_from and otel_to.
export function timeFilter(spec, columns, timeBucket) {
  const from = "{otel_from:DateTime64(9, 'UTC')}";
  const to = "{otel_to:DateTime64(9, 'UTC')}";
  const conditions = [];

  if (spec?.column && spec.key === undefined) {
    const column = quoteIdentifier(spec.column);
    const type = columns.get(spec.column);
    const bound = (edge) => rawTimeBound(edge, type, spec.unit);
    conditions.push(`${column} >= ${bound(from)}`, `${column} < ${bound(to)}`);
  } else {
    const value = fieldExpression("time", spec, columns);
    conditions.push(`${value} >= ${from}`, `${value} < ${to}`);
  }

  if (timeBucket?.column && columns.has(timeBucket.column)) {
    const bucket = quoteIdentifier(timeBucket.column);
    const seconds = Number(timeBucket.seconds) || 0;
    conditions.push(
      `${bucket} >= toUInt64(toUnixTimestamp(${from})) - ${seconds}`,
      `${bucket} <= toUInt64(toUnixTimestamp(${to}))`,
    );
  }
  return conditions.join(" AND ");
}

function rawTimeBound(bound, type, unit) {
  if (isTimeType(type)) return bound;
  switch (unit) {
    case "ns":
      return `toUnixTimestamp64Nano(${bound})`;
    case "us":
      return `toUnixTimestamp64Micro(${bound})`;
    case "ms":
      return `toUnixTimestamp64Milli(${bound})`;
    case "s":
      return `toUnixTimestamp(${bound})`;
    default:
      throw new Error("A time stored as a number needs a unit: ns, us, ms or s.");
  }
}

export { MAX_TEXT_LENGTH, isTimeType, isJsonType, isNumberType, mapValueType };
