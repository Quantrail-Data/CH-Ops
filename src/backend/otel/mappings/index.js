// SPDX-License-Identifier: Apache-2.0
// index.js - the built-in mappings that CHOps ships.
//
// Each JSON file maps one table of one provider to the common model in
// ../model.js. Detection uses "detectColumns" to find matching tables. A new
// schema version gets a new file with a new id; the old file stays, so
// sources that were confirmed with it keep working.
//
// A new optional field of the common model, for a column that the table
// already has, does not need a new file: "version" goes up by one, and
// "addedFields" lists the new fields under that version. Sources that were
// saved with an older version get these fields (sourceContext.js).

import exporterTraces from "./otel-exporter-traces.json" with { type: "json" };
import exporterLogs from "./otel-exporter-logs.json" with { type: "json" };
import exporterGauge from "./otel-exporter-metrics-gauge.json" with { type: "json" };
import exporterSum from "./otel-exporter-metrics-sum.json" with { type: "json" };
import exporterHistogram from "./otel-exporter-metrics-histogram.json" with { type: "json" };
import exporterExpHistogram from "./otel-exporter-metrics-exp-histogram.json" with { type: "json" };
import exporterSummary from "./otel-exporter-metrics-summary.json" with { type: "json" };
import signozTraces from "./signoz-traces-v3.json" with { type: "json" };
import signozLogs from "./signoz-logs-v2.json" with { type: "json" };
import signozMetrics from "./signoz-metrics-v4.json" with { type: "json" };
import clickhouseSpanLog from "./clickhouse-span-log.json" with { type: "json" };

export const BUILT_IN_MAPPINGS = [
  exporterTraces,
  exporterLogs,
  exporterGauge,
  exporterSum,
  exporterHistogram,
  exporterExpHistogram,
  exporterSummary,
  signozTraces,
  signozLogs,
  signozMetrics,
  clickhouseSpanLog,
];

export function findBuiltInMapping(id) {
  return BUILT_IN_MAPPINGS.find((mapping) => mapping.id === id) || null;
}
