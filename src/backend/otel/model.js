// SPDX-License-Identifier: Apache-2.0
// model.js - the common data model of the OTel pages.
//
// A source table is read through a mapping. The mapping says which column (or
// map key, JSON path or constant) gives each field below. The pages only use
// these field names, never the column names of a provider.
//
// Each field has a "kind". The kind decides how its column is converted:
//   id        - trace or span id, shown as lower-case hex text
//   text      - any text
//   time      - a point in time, converted to DateTime64(9)
//   duration  - a length of time, converted to nanoseconds
//   number    - a number
//   status    - span status, converted to "unset", "ok" or "error"
//   spanKind  - span kind, converted to "server", "client" and so on
//   attributes - a Map or JSON column of key and value pairs
//   array     - an array column, used as it is

// A "part" is one table of a signal. Traces and logs have one part each.
// Metrics have one part for each metric type, because the OTel Collector
// exporter writes each type to its own table.
export const PARTS = {
  traces: {
    label: "Traces",
    timeField: "startTime",
    fields: {
      traceId: { kind: "id", required: true, label: "Trace id" },
      spanId: { kind: "id", required: true, label: "Span id" },
      parentSpanId: { kind: "id", required: true, label: "Parent span id" },
      name: { kind: "text", required: true, label: "Span name" },
      service: { kind: "text", required: true, label: "Service" },
      startTime: { kind: "time", required: true, label: "Start time" },
      duration: { kind: "duration", required: true, label: "Duration" },
      kind: { kind: "spanKind", required: false, label: "Span kind" },
      statusCode: { kind: "status", required: false, label: "Status" },
      statusMessage: { kind: "text", required: false, label: "Status message" },
      attributes: { kind: "attributes", required: false, label: "Span attributes" },
      resource: { kind: "attributes", required: false, label: "Resource attributes" },
      // Span events. The exporter keeps them in three arrays of the same
      // length. SigNoz keeps one JSON text for each event in eventNames.
      eventTimes: { kind: "array", required: false, label: "Event times" },
      eventNames: { kind: "array", required: false, label: "Event names" },
      eventAttributes: { kind: "array", required: false, label: "Event attributes" },
      // Span links. The exporter keeps them in arrays of the same length.
      // SigNoz keeps all references of a span in one JSON text (linksJson):
      // the parent with refType CHILD_OF, and the links with FOLLOWS_FROM.
      linkTraceIds: { kind: "array", required: false, label: "Link trace ids" },
      linkSpanIds: { kind: "array", required: false, label: "Link span ids" },
      linkAttributes: { kind: "array", required: false, label: "Link attributes" },
      linksJson: { kind: "text", required: false, label: "Links (JSON)" },
    },
  },
  logs: {
    label: "Logs",
    timeField: "time",
    fields: {
      time: { kind: "time", required: true, label: "Time" },
      body: { kind: "text", required: true, label: "Body" },
      service: { kind: "text", required: false, label: "Service" },
      severityText: { kind: "text", required: false, label: "Severity" },
      severityNumber: { kind: "number", required: false, label: "Severity number" },
      traceId: { kind: "id", required: false, label: "Trace id" },
      spanId: { kind: "id", required: false, label: "Span id" },
      attributes: { kind: "attributes", required: false, label: "Log attributes" },
      resource: { kind: "attributes", required: false, label: "Resource attributes" },
    },
  },
  "metrics.gauge": {
    label: "Gauge metrics",
    timeField: "time",
    fields: metricFields({ value: { kind: "number", required: true, label: "Value" } }),
  },
  "metrics.sum": {
    label: "Sum metrics",
    timeField: "time",
    fields: metricFields({
      value: { kind: "number", required: true, label: "Value" },
      isMonotonic: { kind: "number", required: false, label: "Is monotonic" },
      temporality: { kind: "text", required: false, label: "Temporality" },
    }),
  },
  "metrics.histogram": {
    label: "Histogram metrics",
    timeField: "time",
    fields: metricFields({
      count: { kind: "number", required: true, label: "Count" },
      sum: { kind: "number", required: true, label: "Sum" },
      bucketCounts: { kind: "array", required: true, label: "Bucket counts" },
      bounds: { kind: "array", required: true, label: "Bucket bounds" },
      temporality: { kind: "text", required: false, label: "Temporality" },
    }),
  },
  // An exponential histogram has buckets whose bounds come from a scale:
  // bucket i ends at base^(offset + i + 1), with base = 2^(2^-scale).
  "metrics.exponential_histogram": {
    label: "Exponential histogram metrics",
    timeField: "time",
    fields: metricFields({
      count: { kind: "number", required: true, label: "Count" },
      sum: { kind: "number", required: true, label: "Sum" },
      scale: { kind: "number", required: true, label: "Scale" },
      zeroCount: { kind: "number", required: true, label: "Zero count" },
      positiveOffset: { kind: "number", required: true, label: "Positive offset" },
      positiveBucketCounts: { kind: "array", required: true, label: "Positive bucket counts" },
      negativeBucketCounts: { kind: "array", required: false, label: "Negative bucket counts" },
      temporality: { kind: "text", required: false, label: "Temporality" },
    }),
  },
  // A summary has the values of some quantiles (for example 0.5 and 0.99) of
  // each series, made by the application.
  "metrics.summary": {
    label: "Summary metrics",
    timeField: "time",
    fields: metricFields({
      count: { kind: "number", required: true, label: "Count" },
      sum: { kind: "number", required: true, label: "Sum" },
      quantiles: { kind: "array", required: true, label: "Quantiles" },
      quantileValues: { kind: "array", required: true, label: "Quantile values" },
    }),
  },
  // SigNoz keeps all metric values in one table and their names, types and
  // labels in a second table. The two are joined by a fingerprint.
  "metrics.samples": {
    label: "Metric samples",
    timeField: "time",
    fields: {
      metricName: { kind: "text", required: true, label: "Metric name" },
      time: { kind: "time", required: true, label: "Time" },
      value: { kind: "number", required: true, label: "Value" },
      // Text, not a number: a UInt64 fingerprint does not fit in a JavaScript number.
      seriesId: { kind: "text", required: true, label: "Series fingerprint" },
      temporality: { kind: "text", required: false, label: "Temporality" },
    },
  },
};

function metricFields(extraFields) {
  return {
    metricName: { kind: "text", required: true, label: "Metric name" },
    time: { kind: "time", required: true, label: "Time" },
    ...extraFields,
    service: { kind: "text", required: false, label: "Service" },
    attributes: { kind: "attributes", required: false, label: "Attributes" },
    resource: { kind: "attributes", required: false, label: "Resource attributes" },
    unit: { kind: "text", required: false, label: "Unit" },
    description: { kind: "text", required: false, label: "Description" },
  };
}

// The units an admin can choose for a time or duration column.
export const TIME_UNITS = ["auto", "ns", "us", "ms", "s"];

export function isKnownPart(part) {
  return Object.hasOwn(PARTS, part);
}

// A traces source on the ClickHouse span log: made from the built-in mapping,
// or a custom mapping on the table system.opentelemetry_span_log.
export function isSpanLogSource(source) {
  return (source?.mappings || []).some(
    (mapping) =>
      mapping.part === "traces" &&
      (mapping.baseMappingId === "clickhouse-span-log" ||
        (mapping.database === "system" && mapping.table === "opentelemetry_span_log")),
  );
}
