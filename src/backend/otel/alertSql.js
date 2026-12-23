// SPDX-License-Identifier: Apache-2.0
// alertSql.js - "Create alert" on the OTel pages: one SQL statement that gives
// one number for the last N minutes, with the filters of the page.
//
// The rule is a normal alert rule. Its SQL has no query parameters: the time
// range moves with the clock, and the other values are in the text.

import { quoteIdentifier } from "./expressions.js";
import { LimitError, getOtelLimits, timeRangeParams } from "./limits.js";
import { runOtelQuery } from "./clickhouse.js";
import { inlineParams } from "./sqlText.js";
import { prepareMetricQuery } from "./metrics.js";
import { logAlertQuery, spanAlertQuery } from "./signalCharts.js";

// How often the rule runs. The SQL reads the same number of minutes.
export const ALERT_WINDOWS = [5, 10, 15, 30, 60];

// The step of a metric alert. Each step is one point, as on the chart.
const METRIC_STEP_SECONDS = 60;

const FROM = "{otel_from:DateTime64(9, 'UTC')}";
const TO = "{otel_to:DateTime64(9, 'UTC')}";
const METRIC_FROM = "{m_from:DateTime64(9, 'UTC')}";
// The end of the last full minute. The minute that is not full has less data,
// so a count would be too low.
const END = "toDateTime64(toStartOfMinute(now()), 9, 'UTC')";

export function scheduleFor(minutes) {
  return minutes >= 60 ? "0 * * * *" : `*/${minutes} * * * *`;
}

function checkWindow(minutes) {
  const number = Number(minutes);
  if (!ALERT_WINDOWS.includes(number)) throw new LimitError(`"minutes" must be one of ${ALERT_WINDOWS.join(", ")}.`);
  if (number > getOtelLimits().maxRangeMinutes) throw new LimitError("The time is longer than the maximum time range of the OTel pages.");
  return number;
}

// Puts the moving time range and the values in the SQL. "extraSeconds" is
// read before the range, for the first increase of a counter.
export function relativeSql(sql, params, minutes, extraSeconds = 0) {
  const start = (seconds) => `(${END} - toIntervalSecond(${seconds}))`;
  const moving = sql
    .replaceAll(FROM, start(minutes * 60 + extraSeconds))
    .replaceAll(TO, END)
    .replaceAll(METRIC_FROM, start(minutes * 60));
  const values = Object.fromEntries(Object.entries(params).filter(([name]) => !["otel_from", "otel_to", "m_from"].includes(name)));
  return `${inlineParams(moving, values)}
SETTINGS max_execution_time = ${getOtelLimits().queryTimeoutSeconds}`;
}

// How the points of one metric group become one number.
const METRIC_REDUCERS = {
  avg: "avg",
  sum: "avg",
  rate: "avg",
  p50: "avg",
  p90: "avg",
  p95: "avg",
  p99: "avg",
  min: "min",
  max: "max",
  increase: "sum",
};

export function metricReducer(aggregation) {
  const value = quoteIdentifier("m.value");
  if (aggregation === "last") return `argMax(${value}, ${quoteIdentifier("m.time")})`;
  return `${METRIC_REDUCERS[aggregation] || "avg"}(${value})`;
}

async function metricAlert(source, request, minutes, now) {
  const timeParams = timeRangeParams(request.range, now);
  const prepared = await prepareMetricQuery(source, request, timeParams);
  // All groups: the highest group fires the rule.
  const { sql, params } = prepared.buildSql(METRIC_STEP_SECONDS, false);
  const extraSeconds = (Date.parse(`${params.m_from.slice(0, 23).replace(" ", "T")}Z`) - Date.parse(`${params.otel_from.slice(0, 23).replace(" ", "T")}Z`)) / 1000;
  const groups = `${quoteIdentifier("m.g0")}, ${quoteIdentifier("m.g1")}`;
  const single = `SELECT ifNotFinite(max(c_value), 0) AS value
FROM (
  SELECT ${metricReducer(prepared.chosenAggregation)} AS c_value
  FROM (
${sql}
  )
  GROUP BY ${groups}
)`;
  const aggregation = prepared.chosenAggregation;
  return {
    sql: relativeSql(single, params, minutes, extraSeconds),
    what: `${aggregation} of ${prepared.chosen.name}`,
    // A rate is per second. The rate of a histogram is a count, with no unit.
    unit: prepared.chosen.type === "histogram" && aggregation === "rate" ? "" : prepared.details.unit,
    perSecond: aggregation === "rate",
    grouped: prepared.checkedGroups.length > 0,
  };
}

async function signalAlert(source, request, minutes, signal) {
  const read = signal === "traces" ? spanAlertQuery : logAlertQuery;
  const query = await read(source, request, minutes * 60);
  const label = query.label.replace(" in each step", "");
  return {
    sql: relativeSql(query.sql, query.params, minutes),
    what: label.charAt(0).toLowerCase() + label.slice(1),
    unit: query.unit,
    perSecond: request.measure === "rate",
    grouped: Boolean(query.group),
  };
}

// The values for the alert rule editor, and the value of the SQL now, so the
// user can choose a threshold.
export async function buildAlertRule(source, { signal, minutes, ...request } = {}, now = new Date()) {
  const window = checkWindow(minutes);
  let rule;
  if (signal === "metrics") rule = await metricAlert(source, request, window, now);
  else if (signal === "traces" || signal === "logs") rule = await signalAlert(source, request, window, signal);
  else throw new LimitError('"signal" must be traces, logs or metrics.');

  const rows = await runOtelQuery(source.clusterId, rule.sql, {});
  const value = Number(rows[0]?.value ?? 0);
  const part = rule.grouped ? "the highest group of " : "";
  return {
    sql: rule.sql,
    schedule: scheduleFor(window),
    minutes: window,
    unit: rule.unit,
    perSecond: rule.perSecond,
    value: Number.isFinite(value) ? value : 0,
    description: `From the OTel pages (source "${source.name}"): ${part}${rule.what} in the last ${window} minutes. The rule targets one node, because the SQL reads the data of the whole cluster.`,
  };
}
