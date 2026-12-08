// SPDX-License-Identifier: Apache-2.0
// validate.js - checks a mapping before CHOps saves or uses it.
//
// A mapping comes from an admin's browser, so it is checked strictly: only
// known fields, only the shapes in expressions.js, only columns that the
// table has, and only the known time units.

import { PARTS, TIME_UNITS } from "./model.js";
import { MAX_TEXT_LENGTH, isIntegerType, isTimeType } from "./expressions.js";

const SHAPES = [
  ["column"],
  ["column", "unit"],
  ["column", "key"],
  ["columns"],
  ["start", "end", "unit"],
  ["constant"],
];

function hasShape(spec) {
  const keys = Object.keys(spec).sort();
  return SHAPES.some((shape) => shape.length === keys.length && [...shape].sort().every((key, index) => key === keys[index]));
}

function checkText(text, what) {
  if (typeof text !== "string" || text.trim() === "") return `${what} is empty.`;
  if (text.length > MAX_TEXT_LENGTH) return `${what} is longer than ${MAX_TEXT_LENGTH} characters.`;
  return null;
}

// Gives a list of problems: [{ field, message }]. An empty list means the
// mapping can be saved. "columns" is a Map of column name to type.
export function findMappingProblems(part, fields, columns) {
  const model = PARTS[part];
  if (!model) return [{ field: null, message: `Unknown part: ${part}.` }];
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
    return [{ field: null, message: "The mapping has no fields." }];
  }

  const problems = [];
  const add = (field, message) => problems.push({ field, message });

  for (const [field, spec] of Object.entries(fields)) {
    const fieldModel = model.fields[field];
    if (!fieldModel) {
      add(field, `"${field}" is not a field of ${model.label}.`);
      continue;
    }
    if (!spec || typeof spec !== "object" || Array.isArray(spec) || !hasShape(spec)) {
      add(field, "The field has a shape that CHOps does not know.");
      continue;
    }
    for (const name of [spec.column, spec.start, spec.end, ...(spec.columns || [])].filter((name) => name !== undefined)) {
      if (!columns.has(name)) add(field, `The table has no column "${name}".`);
    }
    if (spec.columns && spec.columns.length === 0) add(field, "Choose at least one column.");
    if ("key" in spec) {
      const problem = checkText(spec.key, "The key");
      if (problem) add(field, problem);
    }
    if ("constant" in spec) {
      const problem = checkText(spec.constant, "The fixed value");
      if (problem) add(field, problem);
    }
    if ("unit" in spec && !TIME_UNITS.includes(spec.unit)) {
      add(field, `The unit must be one of: ${TIME_UNITS.join(", ")}.`);
    }
    const timeColumn = spec.column ?? spec.start;
    if (fieldModel.kind === "time" && timeColumn && columns.has(timeColumn) && !("key" in spec)) {
      const type = columns.get(timeColumn);
      if (!isTimeType(type) && !isIntegerType(type)) {
        add(field, `A time needs a DateTime or number column, not ${type}.`);
      } else if (isIntegerType(type) && (!spec.unit || spec.unit === "auto")) {
        add(field, "This column stores time as a number. Choose its unit.");
      }
    }
  }

  for (const [field, fieldModel] of Object.entries(model.fields)) {
    if (fieldModel.required && !fields[field]) add(field, `${fieldModel.label} is required.`);
  }
  return problems;
}
