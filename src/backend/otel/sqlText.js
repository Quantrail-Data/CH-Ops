// SPDX-License-Identifier: Apache-2.0
// sqlText.js - the SQL that "Open in SQL editor" shows.
//
// The OTel queries send their values as query parameters. The SQL editor needs
// one plain query, so each {name:Type} becomes its value.

import { quoteString } from "./expressions.js";

export function inlineParams(sql, params) {
  return sql.replace(/\{(\w+):([^{}]+)\}/g, (match, name, type) => {
    if (!Object.hasOwn(params, name)) return match;
    const value = quoteString(params[name]);
    return type.trim() === "String" ? value : `CAST(${value} AS ${type.trim()})`;
  });
}
