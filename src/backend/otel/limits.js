// SPDX-License-Identifier: Apache-2.0
// limits.js - the safety rules for every OTel query.
//
// Admins change the numbers on the OTel tab of App Config. These rules always
// apply: a time range is required, and every query is read-only.

import { getConfig } from "../services/appConfig.js";

export function getOtelLimits() {
  const maxRangeMinutes = getConfig("otel.maxRangeHours") * 60;
  return {
    // The default can never be longer than the maximum.
    defaultRangeMinutes: Math.min(getConfig("otel.defaultRangeMinutes"), maxRangeMinutes),
    maxRangeMinutes,
    rowLimit: getConfig("otel.rowLimit"),
    queryTimeoutSeconds: getConfig("otel.queryTimeoutSeconds"),
    liveTailsPerCluster: getConfig("otel.liveTailsPerCluster"),
    liveTailMinIntervalSeconds: getConfig("otel.liveTailMinIntervalSeconds"),
    liveTailLines: getConfig("otel.liveTailLines"),
    serviceMapWindowMinutes: getConfig("otel.serviceMapWindowMinutes"),
  };
}

export class LimitError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

function toDate(value, name) {
  const date = new Date(value);
  if (value === undefined || value === null || value === "" || Number.isNaN(date.getTime())) {
    throw new LimitError(`"${name}" must be a date and time.`);
  }
  return date;
}

// A UTC time in the text form of DateTime64(9). The SQL reads it with the
// type DateTime64(9, 'UTC'), so the server time zone does not matter.
export function toClickHouseTime(date) {
  return date.toISOString().replace("T", " ").replace("Z", "000000");
}

// Checks a time range from a request. With no range, the default range up to
// now is used. Gives the query parameters otel_from and otel_to.
export function timeRangeParams(range = {}, now = new Date()) {
  const limits = getOtelLimits();
  const to = range.to ? toDate(range.to, "to") : now;
  const from = range.from ? toDate(range.from, "from") : new Date(to.getTime() - limits.defaultRangeMinutes * 60000);

  if (from >= to) throw new LimitError('"from" must be before "to".');
  const minutes = (to - from) / 60000;
  if (minutes > limits.maxRangeMinutes) {
    throw new LimitError(`The time range is longer than the maximum of ${limits.maxRangeMinutes / 60} hours. Choose a shorter range.`);
  }
  return { otel_from: toClickHouseTime(from), otel_to: toClickHouseTime(to) };
}

// The row limit of a request: the requested number, never above the setting.
export function rowLimit(requested) {
  const limit = getOtelLimits().rowLimit;
  const number = Number.parseInt(requested, 10);
  return Number.isInteger(number) && number > 0 ? Math.min(number, limit) : limit;
}

// The options that go to executeQuery() with every OTel query.
export function queryOptions() {
  const seconds = getOtelLimits().queryTimeoutSeconds;
  return {
    readOnly: true,
    settings: { max_execution_time: seconds },
    // A little longer than the ClickHouse limit, so ClickHouse gives the error.
    timeoutMs: (seconds + 5) * 1000,
  };
}
