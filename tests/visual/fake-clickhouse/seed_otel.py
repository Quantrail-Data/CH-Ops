# SPDX-License-Identifier: Apache-2.0
"""OTel data for the fake ClickHouse: one data set, written in three schemas.

The spans, logs and metrics are made once, in the database otel_seed. Then the
same rows are copied into:
  - the tables of the OpenTelemetry Collector exporter (database otel)
  - the tables of SigNoz (databases signoz_traces, signoz_logs, signoz_metrics)
  - the ClickHouse span log (seed.opentelemetry_span_log, read as
    system.opentelemetry_span_log through the rewrite in server.py)

So each page must show the same numbers for the exporter and for SigNoz. The
table definitions follow the real ones (exporter templates on main, SigNoz
migrations); columns that the OTel pages never read are left out of the
SigNoz tables.

"normal" has 12 services. "stress" has 1000 services and about 1 million spans.
"""

DAY = 86400


# --- The services and the shapes of their traces -----------------------------

NORMAL_TRACES = [
    ("frontend", "GET /checkout", "Server", 40, [
        ("api-gateway", "POST /api/checkout", "Server", 30, [
            ("checkout", "PlaceOrder", "Internal", 15, [
                ("cart", "GetCart", "Server", 20, [("cart", "redis GET", "Client", 2, [])]),
                ("payment", "Charge", "Server", 60, [
                    ("fraud-check", "Score", "Server", 25, []),
                    ("payment", "POST bank-adapter", "Client", 45, []),
                ]),
                ("inventory", "Reserve", "Server", 12, [("inventory", "UPDATE stock", "Client", 8, [])]),
            ]),
            ("notification", "order.created publish", "Producer", 3, []),
        ]),
    ]),
    ("frontend", "GET /products", "Server", 20, [
        ("api-gateway", "GET /api/products", "Server", 10, [
            ("catalog", "ListProducts", "Server", 15, [("catalog", "SELECT products", "Client", 12, [])]),
            ("recommendation", "Recommend", "Server", 35, [("search", "Query", "Server", 18, [])]),
        ]),
    ]),
    ("frontend", "GET /search", "Server", 15, [
        ("search", "Search", "Server", 30, [("catalog", "GetProducts", "Server", 10, [])]),
    ]),
    ("frontend", "POST /login", "Server", 10, [
        ("user-profile", "Authenticate", "Server", 12, [("user-profile", "SELECT users", "Client", 6, [])]),
    ]),
]


def stress_traces(service_count, shapes):
    """Trace shapes for many services. Service s calls services 3s+1 and 3s+2,
    so the service map has a clear structure and stays the same in every run."""
    def node(service, depth, salt):
        children = []
        if depth < 4:
            for branch in (1, 2):
                if (salt * 7 + branch * 13 + depth) % 5 != 0:
                    child = (service * 3 + branch) % service_count
                    children.append(node(child, depth + 1, salt + branch))
        name = f"svc-{service:04d}"
        kind = "Server" if depth == 0 or children else "Client"
        return (name, f"op-{(service + salt) % 20}", kind, 5 + (service + salt) % 30, children)
    return [node((index * 4) % service_count, 0, index) for index in range(shapes)]


def flatten(shape):
    """A tree of (service, name, kind, own_ms, children) becomes flat lists with
    the parent index, the start offset and the duration of each span."""
    spans = []

    def walk(item, parent, start):
        service, name, kind, own_ms, children = item
        index = len(spans)
        spans.append({"service": service, "name": name, "kind": kind, "parent": parent, "start": start, "duration": 0})
        cursor = start + 1
        for child in children:
            cursor = walk(child, index, cursor) + 1
        end = max(cursor, start + own_ms)
        spans[index]["duration"] = end - start
        return end

    walk(shape, -1, 0)
    return spans


def sql_list(values):
    return "[" + ", ".join(sql_value(value) for value in values) + "]"


def sql_value(value):
    if isinstance(value, list):
        return sql_list(value)
    if isinstance(value, str):
        return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"
    return str(value)


def plan(dataset):
    if dataset == "stress":
        services = [f"svc-{index:04d}" for index in range(1000)]
        return {"services": services, "shapes": stress_traces(1000, 250), "traces": 75000, "window": DAY,
                "metric_services": services[:100], "metric_step": 300}
    services = sorted({span for shape in NORMAL_TRACES for span in service_names(shape)})
    return {"services": services, "shapes": NORMAL_TRACES, "traces": 3000, "window": 2 * DAY,
            "metric_services": services, "metric_step": 60}


def service_names(shape):
    yield shape[0]
    for child in shape[4]:
        yield from service_names(child)


# --- The one data set ---------------------------------------------------------

def make_spans(connection, settings, anchor):
    shapes = [flatten(shape) for shape in settings["shapes"]]
    column = lambda key: sql_list([[span[key] for span in spans] for spans in shapes])  # noqa: E731
    window_ns = settings["window"] * 10**9
    connection.query("""CREATE TABLE otel_seed.spans (
        trace_no UInt32, span_no UInt16, trace_id String, span_id String, parent_span_id String,
        service LowCardinality(String), name LowCardinality(String), kind LowCardinality(String),
        start DateTime64(9, 'UTC'), duration_ns UInt64, is_error UInt8, pod LowCardinality(String),
        canary UInt8
    ) ENGINE = MergeTree ORDER BY (trace_no, span_no)""")
    connection.query(f"""
INSERT INTO otel_seed.spans
WITH {column('service')} AS shape_services, {column('name')} AS shape_names, {column('kind')} AS shape_kinds,
     {column('parent')} AS shape_parents, {column('start')} AS shape_starts, {column('duration')} AS shape_durations
SELECT
    trace_no, toUInt16(position - 1) AS span_no,
    concat(leftPad(lower(hex(cityHash64(trace_no, 'a'))), 16, '0'), leftPad(lower(hex(cityHash64(trace_no, 'b'))), 16, '0')),
    leftPad(lower(hex(cityHash64(trace_no, span_no, 'span'))), 16, '0'),
    if(parent < 0, '', leftPad(lower(hex(cityHash64(trace_no, toUInt16(parent), 'span'))), 16, '0')),
    arrayElement(shape_services[shape + 1], span_no + 1),
    arrayElement(shape_names[shape + 1], span_no + 1),
    arrayElement(shape_kinds[shape + 1], span_no + 1),
    trace_start + toIntervalNanosecond(toUInt64(arrayElement(shape_starts[shape + 1], span_no + 1) * scale * 1000000)),
    toUInt64(arrayElement(shape_durations[shape + 1], span_no + 1) * scale * 1000000),
    -- An error trace marks its root span and its last span as errors.
    failed AND (span_no = 0 OR span_no + 1 = length(shape_names[shape + 1])),
    concat(arrayElement(shape_services[shape + 1], span_no + 1), '-', toString(cityHash64(trace_no) % 3)),
    canary
FROM (
    SELECT number AS trace_no, number % {len(shapes)} AS shape,
           toDateTime64({anchor}, 9, 'UTC') - toIntervalNanosecond(cityHash64(number, 'start') % {window_ns}) AS trace_start,
           -- One trace in 10 runs the canary version, which is 3 times slower.
           cityHash64(number, 'canary') % 10 = 0 AS canary,
           (0.5 + (cityHash64(number, 'scale') % 1000) / 500) * if(canary, 3, 1) AS scale,
           cityHash64(number, 'error') % 25 = 0 AS failed
    FROM numbers({settings['traces']})
)
ARRAY JOIN arrayEnumerate(shape_names[shape + 1]) AS position, shape_parents[shape + 1] AS parent
SETTINGS max_block_size = 65536
""")


BIG_TRACE_ID = "b16b16b16b16b16b16b16b16b16b16b1"
BIG_TRACE_SPANS = 10000


def add_big_trace(connection, anchor):
    """One trace with 10000 spans, for the speed check of the trace view.
    Each span has three children, so the tree is about 9 levels deep."""
    connection.query(f"""
INSERT INTO otel_seed.spans
SELECT 999999, toUInt16(number), '{BIG_TRACE_ID}',
    leftPad(lower(hex(cityHash64(number, 'big'))), 16, '0'),
    if(number = 0, '', leftPad(lower(hex(cityHash64(intDiv(number - 1, 3), 'big'))), 16, '0')),
    concat('svc-', leftPad(toString(number % 40), 4, '0')),
    concat('op-', toString(number % 20)),
    if(number < 3334, 'Server', 'Client'),
    toDateTime64({anchor}, 9, 'UTC') - toIntervalSecond(120) + toIntervalMicrosecond(number * 50),
    toUInt64((10000 - number) * 20000 + 1000000),
    number % 997 = 0,
    concat('svc-', toString(number % 40), '-0'),
    0
FROM numbers({BIG_TRACE_SPANS})""")


def make_logs(connection):
    connection.query("""CREATE TABLE otel_seed.logs (
        time DateTime64(9, 'UTC'), trace_id String, span_id String, service LowCardinality(String),
        severity_text LowCardinality(String), severity_number UInt8, body String, pod LowCardinality(String),
        route LowCardinality(String)
    ) ENGINE = MergeTree ORDER BY time""")
    # Every span with an error writes an ERROR line. One span in three writes an INFO line.
    connection.query("""
INSERT INTO otel_seed.logs
SELECT start + toIntervalNanosecond(duration_ns), trace_id, span_id, service,
       if(is_error, 'ERROR', if(cityHash64(span_id) % 9 = 0, 'WARN', 'INFO')),
       if(is_error, 17, if(cityHash64(span_id) % 9 = 0, 13, 9)),
       multiIf(is_error, concat(name, ' failed: upstream returned 503 after ', toString(intDiv(duration_ns, 1000000)), ' ms'),
               cityHash64(span_id) % 9 = 0, concat(name, ' was slow: ', toString(intDiv(duration_ns, 1000000)), ' ms'),
               concat(name, ' completed in ', toString(intDiv(duration_ns, 1000000)), ' ms')),
       pod, name
FROM otel_seed.spans
WHERE is_error OR cityHash64(span_id) % 3 = 0
""")


def make_metric_points(connection, settings, anchor):
    services = settings["metric_services"]
    step = settings["metric_step"]
    points = settings["window"] // step
    connection.query("""CREATE TABLE otel_seed.metric_points (
        service LowCardinality(String), time DateTime('UTC'), start_time DateTime('UTC'), memory_bytes Float64,
        requests_total Float64, latency_count UInt64, latency_sum Float64, latency_buckets Array(UInt64),
        exp_scale Int32, exp_offset Int32, exp_counts Array(UInt64), exp_zero UInt64, exp_count UInt64, exp_sum Float64,
        summary_values Array(Float64), summary_count UInt64, summary_sum Float64
    ) ENGINE = MergeTree ORDER BY (service, time)""")
    # requests_total and the latency buckets are cumulative, like OTLP counters.
    connection.query(f"""
INSERT INTO otel_seed.metric_points
SELECT service, time, toDateTime({anchor} - {settings['window']}, 'UTC'),
       (200 + cityHash64(service) % 300) * 1048576 * (1 + 0.2 * sin(step_no / 40 + cityHash64(service) % 7)),
       step_no * (50 + cityHash64(service) % 200),
       step_no * 100,
       step_no * 100 * (20 + cityHash64(service) % 80),
       arrayMap(bucket -> toUInt64(step_no * bucket), [5, 15, 25, 20, 15, 10, 5, 3, 1, 1, 0]),
       -- An exponential histogram from 5 to 1000 ms. Half of the services use scale 3, half scale 2,
       -- so CHOps must add up series with different scales.
       exp_s, exp_o,
       arrayMap(weight -> toUInt64(step_no * weight), exp_weights),
       step_no * 2,
       step_no * (arraySum(exp_weights) + 2),
       step_no * arraySum(arrayMap((weight, position) -> weight * exp2((exp_o + position + 0.5) * exp2(-exp_s)), exp_weights, range(length(exp_weights)))),
       -- A summary: the application gives p50, p90 and p99.
       arrayMap(factor -> (20 + cityHash64(service) % 80) * factor * (1 + 0.1 * sin(step_no / 30)), [1., 3., 8.]),
       step_no * 100,
       step_no * 100 * 1.5 * (20 + cityHash64(service) % 80)
FROM (
    SELECT arrayJoin({sql_list(services)}) AS service, number AS step_no,
           toDateTime({anchor} - {settings['window']} + number * {step}, 'UTC') AS time,
           toInt32(if(cityHash64(service) % 2 = 0, 3, 2)) AS exp_s,
           toInt32(floor(log2(5) * exp2(exp_s))) AS exp_o,
           toInt32(floor(log2(1000) * exp2(exp_s))) - exp_o AS exp_length,
           arrayMap(position -> toUInt64(round(10 * exp(-pow(position - exp_length / 2, 2) / (2 * pow(exp_length / 6, 2))))),
                    range(exp_length)) AS exp_weights
    FROM numbers({points})
)
""")


# --- The OpenTelemetry Collector exporter tables -------------------------------

EXPORTER_TRACES = """CREATE TABLE otel.otel_traces (
    Timestamp DateTime64(9) CODEC(Delta, ZSTD(3)),
    TraceId String CODEC(ZSTD(3)),
    SpanId String CODEC(ZSTD(3)),
    ParentSpanId String CODEC(ZSTD(3)),
    TraceState String CODEC(ZSTD(3)),
    SpanName LowCardinality(String) CODEC(ZSTD(3)),
    SpanKind LowCardinality(String) CODEC(ZSTD(3)),
    ServiceName LowCardinality(String) CODEC(ZSTD(3)),
    ResourceAttributes Map(LowCardinality(String), String) CODEC(ZSTD(3)),
    ScopeName String CODEC(ZSTD(3)),
    ScopeVersion String CODEC(ZSTD(3)),
    SpanAttributes Map(LowCardinality(String), String) CODEC(ZSTD(3)),
    Duration UInt64 CODEC(ZSTD(3)),
    StatusCode LowCardinality(String) CODEC(ZSTD(3)),
    StatusMessage String CODEC(ZSTD(3)),
    Events Nested (Timestamp DateTime64(9), Name LowCardinality(String), Attributes Map(LowCardinality(String), String)) CODEC(ZSTD(3)),
    Links Nested (TraceId String, SpanId String, TraceState String, Attributes Map(LowCardinality(String), String)) CODEC(ZSTD(3)),
    INDEX idx_trace_id TraceId TYPE bloom_filter(0.001) GRANULARITY 1,
    INDEX idx_res_attr_key mapKeys(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_res_attr_value mapValues(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_span_attr_key mapKeys(SpanAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_span_attr_value mapValues(SpanAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_duration Duration TYPE minmax GRANULARITY 1
) ENGINE = MergeTree
PARTITION BY toDate(Timestamp)
ORDER BY (ServiceName, SpanName, toDateTime(Timestamp))
TTL toDate(Timestamp) + toIntervalDay(30)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1"""

EXPORTER_TRACE_ID_TS = """CREATE TABLE otel.otel_traces_trace_id_ts (
    TraceId String CODEC(ZSTD(3)),
    Start DateTime CODEC(Delta, ZSTD(3)),
    End DateTime CODEC(Delta, ZSTD(3)),
    INDEX idx_trace_id TraceId TYPE bloom_filter(0.01) GRANULARITY 1
) ENGINE = MergeTree PARTITION BY toDate(Start) ORDER BY (TraceId, Start)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1"""

EXPORTER_TRACE_ID_TS_MV = """CREATE MATERIALIZED VIEW otel.otel_traces_trace_id_ts_mv TO otel.otel_traces_trace_id_ts
AS SELECT TraceId, min(Timestamp) AS Start, max(Timestamp) AS End FROM otel.otel_traces WHERE TraceId != '' GROUP BY TraceId"""

EXPORTER_LOGS = """CREATE TABLE otel.otel_logs (
    `Timestamp` DateTime64(9) CODEC(Delta(8), ZSTD(3)),
    `TraceId` String CODEC(ZSTD(3)),
    `SpanId` String CODEC(ZSTD(3)),
    `TraceFlags` UInt8,
    `SeverityText` LowCardinality(String) CODEC(ZSTD(3)),
    `SeverityNumber` UInt8,
    `ServiceName` LowCardinality(String) CODEC(ZSTD(3)),
    `Body` String CODEC(ZSTD(3)),
    `ResourceSchemaUrl` LowCardinality(String) CODEC(ZSTD(3)),
    `ResourceAttributes` Map(LowCardinality(String), String) CODEC(ZSTD(3)),
    `ScopeSchemaUrl` LowCardinality(String) CODEC(ZSTD(3)),
    `ScopeName` String CODEC(ZSTD(3)),
    `ScopeVersion` LowCardinality(String) CODEC(ZSTD(3)),
    `ScopeAttributes` Map(LowCardinality(String), String) CODEC(ZSTD(3)),
    `LogAttributes` Map(LowCardinality(String), String) CODEC(ZSTD(3)),
    `EventName` String CODEC(ZSTD(3)),
    `__otel_materialized_k8s.pod.name` LowCardinality(String) MATERIALIZED ResourceAttributes['k8s.pod.name'] CODEC(ZSTD(3)),
    `__otel_materialized_deployment.environment.name` LowCardinality(String) MATERIALIZED ResourceAttributes['deployment.environment.name'] CODEC(ZSTD(3)),
    INDEX idx_trace_id TraceId TYPE bloom_filter(0.001) GRANULARITY 1,
    INDEX idx_res_attr_key mapKeys(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_res_attr_value mapValues(ResourceAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_log_attr_key mapKeys(LogAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_log_attr_value mapValues(LogAttributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_lower_body lower(Body) TYPE tokenbf_v1(32768, 3, 0) GRANULARITY 8,
    INDEX idx_event_name EventName TYPE bloom_filter(0.01) GRANULARITY 1
) ENGINE = MergeTree
PARTITION BY toDate(Timestamp)
ORDER BY (toStartOfFiveMinutes(Timestamp), ServiceName, Timestamp)
TTL toDate(Timestamp) + toIntervalDay(30)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1"""

EXPORTER_METRIC_COMMON = """
    ResourceAttributes Map(LowCardinality(String), String) CODEC(ZSTD(3)),
    ResourceSchemaUrl String CODEC(ZSTD(3)),
    ScopeName String CODEC(ZSTD(3)),
    ScopeVersion String CODEC(ZSTD(3)),
    ScopeAttributes Map(LowCardinality(String), String) CODEC(ZSTD(3)),
    ScopeDroppedAttrCount UInt32 CODEC(ZSTD(3)),
    ScopeSchemaUrl String CODEC(ZSTD(3)),
    ServiceName LowCardinality(String) CODEC(ZSTD(3)),
    MetricName LowCardinality(String) CODEC(ZSTD(3)),
    MetricDescription String CODEC(ZSTD(3)),
    MetricUnit String CODEC(ZSTD(3)),
    Attributes Map(LowCardinality(String), String) CODEC(ZSTD(3)),
    StartTimeUnix DateTime CODEC(Delta, ZSTD(3)),
    TimeUnix DateTime CODEC(Delta, ZSTD(3)),"""

EXPORTER_METRIC_END = """
    INDEX idx_attr_key mapKeys(Attributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_attr_value mapValues(Attributes) TYPE bloom_filter(0.01) GRANULARITY 1,
    INDEX idx_time_minmax TimeUnix TYPE minmax GRANULARITY 1
) ENGINE = MergeTree
PARTITION BY toDate(TimeUnix)
ORDER BY (ServiceName, MetricName, toStartOfHour(TimeUnix), cityHash64(Attributes), TimeUnix)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1"""

EXPORTER_GAUGE = ("CREATE TABLE otel.otel_metrics_gauge (" + EXPORTER_METRIC_COMMON
                  + "\n    Value Float64 CODEC(ZSTD(3)),\n    Flags UInt32 CODEC(ZSTD(3))," + EXPORTER_METRIC_END)
EXPORTER_SUM = ("CREATE TABLE otel.otel_metrics_sum (" + EXPORTER_METRIC_COMMON
                + "\n    Value Float64 CODEC(ZSTD(3)),\n    Flags UInt32 CODEC(ZSTD(3)),"
                + "\n    AggregationTemporality Int32 CODEC(ZSTD(3)),\n    IsMonotonic Boolean CODEC(Delta, ZSTD(3)),"
                + EXPORTER_METRIC_END)
EXPORTER_HISTOGRAM = ("CREATE TABLE otel.otel_metrics_histogram (" + EXPORTER_METRIC_COMMON
                      + "\n    Count UInt64 CODEC(Delta, ZSTD(3)),\n    Sum Float64 CODEC(ZSTD(3)),"
                      + "\n    BucketCounts Array(UInt64) CODEC(ZSTD(3)),\n    ExplicitBounds Array(Float64) CODEC(ZSTD(3)),"
                      + "\n    Flags UInt32 CODEC(ZSTD(3)),\n    Min Float64 CODEC(ZSTD(3)),\n    Max Float64 CODEC(ZSTD(3)),"
                      + "\n    AggregationTemporality Int32 CODEC(ZSTD(3))," + EXPORTER_METRIC_END)
EXPORTER_EXP_HISTOGRAM = ("CREATE TABLE otel.otel_metrics_exponential_histogram (" + EXPORTER_METRIC_COMMON
                          + "\n    Count UInt64 CODEC(Delta, ZSTD(3)),\n    Sum Float64 CODEC(ZSTD(3)),"
                          + "\n    Scale Int32 CODEC(ZSTD(3)),\n    ZeroCount UInt64 CODEC(ZSTD(3)),"
                          + "\n    PositiveOffset Int32 CODEC(ZSTD(3)),\n    PositiveBucketCounts Array(UInt64) CODEC(ZSTD(3)),"
                          + "\n    NegativeOffset Int32 CODEC(ZSTD(3)),\n    NegativeBucketCounts Array(UInt64) CODEC(ZSTD(3)),"
                          + "\n    Flags UInt32 CODEC(ZSTD(3)),\n    Min Float64 CODEC(ZSTD(3)),\n    Max Float64 CODEC(ZSTD(3)),"
                          + "\n    AggregationTemporality Int32 CODEC(ZSTD(3))," + EXPORTER_METRIC_END)
EXPORTER_SUMMARY = ("CREATE TABLE otel.otel_metrics_summary (" + EXPORTER_METRIC_COMMON
                    + "\n    Count UInt64 CODEC(Delta, ZSTD(3)),\n    Sum Float64 CODEC(ZSTD(3)),"
                    + "\n    ValueAtQuantiles Nested (Quantile Float64, Value Float64) CODEC(ZSTD(3)),"
                    + "\n    Flags UInt32 CODEC(ZSTD(3))," + EXPORTER_METRIC_END)

# Two kinds of exceptions. The messages have numbers and ids, so CHOps must group them.
EXCEPTION_MAP = ("if(trace_no % 3 = 0, "
                 "map('exception.type', 'TimeoutError', 'exception.message', "
                 "concat('call to \"', service, '\" timed out after ', toString(1000 + trace_no % 7 * 500), ' ms'), "
                 "'exception.stacktrace', concat('TimeoutError: call timed out\\n    at call (client.go:', toString(40 + trace_no % 5), ')\\n    at handle (server.go:88)')), "
                 "map('exception.type', 'UpstreamError', 'exception.message', concat('upstream returned 503 for order ', substring(span_id, 1, 12)), "
                 "'exception.stacktrace', 'UpstreamError: upstream returned 503\\n    at fetch (http.go:120)\\n    at handle (server.go:88)'))")

LATENCY_BOUNDS = [5, 10, 25, 50, 75, 100, 250, 500, 750, 1000]

RESOURCE_MAP = ("map('service.name', service, 'k8s.pod.name', pod, 'deployment.environment.name', 'production', "
                "'telemetry.sdk.language', 'go')")


def fill_exporter(connection):
    connection.query("CREATE DATABASE IF NOT EXISTS otel")
    for ddl in (EXPORTER_TRACES, EXPORTER_TRACE_ID_TS, EXPORTER_TRACE_ID_TS_MV, EXPORTER_LOGS,
                EXPORTER_GAUGE, EXPORTER_SUM, EXPORTER_HISTOGRAM, EXPORTER_EXP_HISTOGRAM, EXPORTER_SUMMARY):
        connection.query(ddl)
    connection.query(f"""
INSERT INTO otel.otel_traces (Timestamp, TraceId, SpanId, ParentSpanId, SpanName, SpanKind, ServiceName,
    ResourceAttributes, ScopeName, ScopeVersion, SpanAttributes, Duration, StatusCode, StatusMessage,
    `Events.Timestamp`, `Events.Name`, `Events.Attributes`,
    `Links.TraceId`, `Links.SpanId`, `Links.TraceState`, `Links.Attributes`)
SELECT start, trace_id, span_id, parent_span_id, name, kind, service, {RESOURCE_MAP},
    'chops-seed', '1.0',
    mapUpdate(if(kind = 'Client', map('db.system', 'postgresql', 'db.statement', name),
       map('http.route', name, 'http.status_code', if(is_error, '503', '200'))),
       map('deployment.version', if(canary, 'v2-canary', 'v1'))),
    duration_ns, if(is_error, 'Error', 'Unset'), if(is_error, 'upstream returned 503', ''),
    -- An error span has one "exception" event, half way through the span.
    if(is_error, [start + toIntervalNanosecond(intDiv(duration_ns, 2))], []),
    if(is_error, ['exception'], []),
    if(is_error, [{EXCEPTION_MAP}], []),
    -- Every fourth trace starts with a link to the root span of the trace before it.
    if(span_no = 0 AND trace_no % 4 = 1, [concat(leftPad(lower(hex(cityHash64(trace_no - 1, 'a'))), 16, '0'), leftPad(lower(hex(cityHash64(trace_no - 1, 'b'))), 16, '0'))], []),
    if(span_no = 0 AND trace_no % 4 = 1, [leftPad(lower(hex(cityHash64(trace_no - 1, toUInt16(0), 'span'))), 16, '0')], []),
    if(span_no = 0 AND trace_no % 4 = 1, [''], []),
    if(span_no = 0 AND trace_no % 4 = 1, [map('link.reason', 'batch')], [])
FROM otel_seed.spans""")
    connection.query(f"""
INSERT INTO otel.otel_logs (Timestamp, TraceId, SpanId, TraceFlags, SeverityText, SeverityNumber, ServiceName, Body,
    ResourceAttributes, ScopeName, LogAttributes)
SELECT time, trace_id, span_id, 1, severity_text, severity_number, service, body, {RESOURCE_MAP},
    'chops-seed', map('route', route)
FROM otel_seed.logs""")
    metric_resource = "map('service.name', service, 'deployment.environment.name', 'production')"
    connection.query(f"""
INSERT INTO otel.otel_metrics_gauge (ResourceAttributes, ServiceName, MetricName, MetricDescription, MetricUnit,
    Attributes, StartTimeUnix, TimeUnix, Value)
SELECT {metric_resource}, service, 'process.memory.usage', 'Memory used by the process', 'By',
    map('process.runtime.name', 'go'), start_time, time, memory_bytes
FROM otel_seed.metric_points""")
    connection.query(f"""
INSERT INTO otel.otel_metrics_sum (ResourceAttributes, ServiceName, MetricName, MetricDescription, MetricUnit,
    Attributes, StartTimeUnix, TimeUnix, Value, AggregationTemporality, IsMonotonic)
SELECT {metric_resource}, service, 'http.server.request.count', 'Requests served', '{{request}}',
    map('http.method', 'GET'), start_time, time, requests_total, 2, true
FROM otel_seed.metric_points""")
    connection.query(f"""
INSERT INTO otel.otel_metrics_histogram (ResourceAttributes, ServiceName, MetricName, MetricDescription, MetricUnit,
    Attributes, StartTimeUnix, TimeUnix, Count, Sum, BucketCounts, ExplicitBounds, AggregationTemporality)
SELECT {metric_resource}, service, 'http.server.duration', 'Time to serve a request', 'ms',
    map('http.method', 'GET'), start_time, time, latency_count, latency_sum, latency_buckets,
    {sql_list([float(bound) for bound in LATENCY_BOUNDS])}, 2
FROM otel_seed.metric_points""")
    connection.query(f"""
INSERT INTO otel.otel_metrics_exponential_histogram (ResourceAttributes, ServiceName, MetricName, MetricDescription,
    MetricUnit, Attributes, StartTimeUnix, TimeUnix, Count, Sum, Scale, ZeroCount, PositiveOffset,
    PositiveBucketCounts, AggregationTemporality)
SELECT {metric_resource}, service, 'http.client.duration', 'Time of outgoing requests', 'ms',
    map('http.method', 'GET'), start_time, time, exp_count, exp_sum, exp_scale, exp_zero, exp_offset, exp_counts, 2
FROM otel_seed.metric_points""")
    connection.query(f"""
INSERT INTO otel.otel_metrics_summary (ResourceAttributes, ServiceName, MetricName, MetricDescription, MetricUnit,
    Attributes, StartTimeUnix, TimeUnix, Count, Sum, `ValueAtQuantiles.Quantile`, `ValueAtQuantiles.Value`)
SELECT {metric_resource}, service, 'rpc.server.latency', 'Latency of RPC calls', 'ms',
    map('rpc.system', 'grpc'), start_time, time, summary_count, summary_sum, [0.5, 0.9, 0.99], summary_values
FROM otel_seed.metric_points""")


# --- The SigNoz tables ---------------------------------------------------------
# chdb has no cluster, so the "distributed_" tables are plain MergeTree tables
# here. A real SigNoz has Distributed tables with these names.

SIGNOZ_SPANS = """CREATE TABLE signoz_traces.distributed_signoz_index_v3 (
    ts_bucket_start UInt64 CODEC(DoubleDelta, LZ4),
    resource_fingerprint String CODEC(ZSTD(1)),
    timestamp DateTime64(9) CODEC(DoubleDelta, LZ4),
    trace_id FixedString(32) CODEC(ZSTD(1)),
    span_id String CODEC(ZSTD(1)),
    trace_state String CODEC(ZSTD(1)),
    parent_span_id String CODEC(ZSTD(1)),
    flags UInt32 CODEC(T64, ZSTD(1)),
    name LowCardinality(String) CODEC(ZSTD(1)),
    kind Int8 CODEC(T64, ZSTD(1)),
    kind_string String CODEC(ZSTD(1)),
    duration_nano UInt64 CODEC(T64, ZSTD(1)),
    status_code Int16 CODEC(T64, ZSTD(1)),
    status_message String CODEC(ZSTD(1)),
    status_code_string String CODEC(ZSTD(1)),
    attributes_string Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    attributes_number Map(LowCardinality(String), Float64) CODEC(ZSTD(1)),
    attributes_bool Map(LowCardinality(String), Bool) CODEC(ZSTD(1)),
    resources_string Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    resource JSON(max_dynamic_paths = 100) CODEC(ZSTD(1)),
    events Array(String) CODEC(ZSTD(2)),
    links String CODEC(ZSTD(1)),
    has_error Bool CODEC(T64, ZSTD(1)),
    `resource_string_service$$name` LowCardinality(String) DEFAULT resources_string['service.name'] CODEC(ZSTD(1)),
    INDEX idx_trace_id trace_id TYPE tokenbf_v1(10000, 5, 0) GRANULARITY 1,
    INDEX idx_span_id span_id TYPE tokenbf_v1(5000, 5, 0) GRANULARITY 1,
    INDEX idx_duration duration_nano TYPE minmax GRANULARITY 1,
    INDEX idx_name name TYPE ngrambf_v1(4, 5000, 2, 0) GRANULARITY 1,
    INDEX idx_kind_string kind_string TYPE set(5) GRANULARITY 4,
    INDEX attributes_string_idx_key mapKeys(attributes_string) TYPE tokenbf_v1(1024, 2, 0) GRANULARITY 1,
    INDEX attributes_string_idx_val mapValues(attributes_string) TYPE ngrambf_v1(4, 5000, 2, 0) GRANULARITY 1
) ENGINE = MergeTree
PARTITION BY toDate(timestamp)
ORDER BY (ts_bucket_start, resource_fingerprint, has_error, name, timestamp)
TTL toDateTime(timestamp) + toIntervalSecond(1296000)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1"""

SIGNOZ_RESOURCE = """CREATE TABLE {database}.{table} (
    labels String CODEC(ZSTD(5)),
    fingerprint String CODEC(ZSTD(1)),
    seen_at_ts_bucket_start Int64 CODEC(Delta(8), ZSTD(1))
) ENGINE = ReplacingMergeTree
PARTITION BY toDate(seen_at_ts_bucket_start / 1000)
ORDER BY (labels, fingerprint, seen_at_ts_bucket_start)"""

SIGNOZ_LOGS = """CREATE TABLE signoz_logs.distributed_logs_v2 (
    ts_bucket_start UInt64 CODEC(DoubleDelta, LZ4),
    resource_fingerprint String CODEC(ZSTD(1)),
    timestamp UInt64 CODEC(DoubleDelta, LZ4),
    observed_timestamp UInt64 CODEC(DoubleDelta, LZ4),
    id String CODEC(ZSTD(1)),
    trace_id String CODEC(ZSTD(1)),
    span_id String CODEC(ZSTD(1)),
    trace_flags UInt32,
    severity_text LowCardinality(String) CODEC(ZSTD(1)),
    severity_number UInt8,
    body String CODEC(ZSTD(2)),
    attributes_string Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    attributes_number Map(LowCardinality(String), Float64) CODEC(ZSTD(1)),
    attributes_bool Map(LowCardinality(String), Bool) CODEC(ZSTD(1)),
    resources_string Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    resource JSON(max_dynamic_paths = 100) CODEC(ZSTD(1)),
    scope_name String CODEC(ZSTD(1)),
    scope_version String CODEC(ZSTD(1)),
    scope_string Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    INDEX severity_text_idx severity_text TYPE set(25) GRANULARITY 4,
    INDEX body_idx lower(body) TYPE ngrambf_v1(4, 60000, 5, 0) GRANULARITY 1,
    INDEX attributes_string_idx_key mapKeys(attributes_string) TYPE tokenbf_v1(1024, 2, 0) GRANULARITY 1
) ENGINE = MergeTree
PARTITION BY toDate(timestamp / 1000000000)
ORDER BY (ts_bucket_start, resource_fingerprint, severity_text, timestamp, id)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1"""

SIGNOZ_SAMPLES = """CREATE TABLE signoz_metrics.distributed_samples_v4 (
    env LowCardinality(String) DEFAULT 'default',
    temporality LowCardinality(String) DEFAULT 'Unspecified',
    metric_name LowCardinality(String),
    fingerprint UInt64 CODEC(Delta(8), ZSTD(1)),
    unix_milli Int64 CODEC(DoubleDelta, ZSTD(1)),
    value Float64 CODEC(Gorilla, ZSTD(1))
) ENGINE = MergeTree
PARTITION BY toDate(unix_milli / 1000)
ORDER BY (env, temporality, metric_name, fingerprint, unix_milli)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1"""

SIGNOZ_TIME_SERIES = """CREATE TABLE signoz_metrics.distributed_time_series_v4 (
    env LowCardinality(String) DEFAULT 'default',
    temporality LowCardinality(String) DEFAULT 'Unspecified',
    metric_name LowCardinality(String),
    description LowCardinality(String) DEFAULT '' CODEC(ZSTD(1)),
    unit LowCardinality(String) DEFAULT '' CODEC(ZSTD(1)),
    type LowCardinality(String) DEFAULT '' CODEC(ZSTD(1)),
    is_monotonic Bool DEFAULT false CODEC(ZSTD(1)),
    fingerprint UInt64 CODEC(Delta(8), ZSTD(1)),
    unix_milli Int64 CODEC(Delta(8), ZSTD(1)),
    labels String CODEC(ZSTD(5))
) ENGINE = ReplacingMergeTree
PARTITION BY toDate(unix_milli / 1000)
ORDER BY (env, temporality, metric_name, fingerprint, unix_milli)
SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1"""

SIGNOZ_LABELS = "toJSONString(map('service.name', service, 'k8s.pod.name', pod, 'deployment.environment.name', 'production'))"
SIGNOZ_RESOURCE_JSON = ("concat('{\"service.name\":\"', service, '\",\"k8s.pod.name\":\"', pod, "
                        "'\",\"deployment.environment.name\":\"production\"}')")
BUCKET = "toUInt64(intDiv(toUnixTimestamp(start), 1800) * 1800)"


def fill_signoz(connection):
    for database in ("signoz_traces", "signoz_logs", "signoz_metrics"):
        connection.query(f"CREATE DATABASE IF NOT EXISTS {database}")
    connection.query(SIGNOZ_SPANS)
    connection.query(SIGNOZ_RESOURCE.format(database="signoz_traces", table="distributed_traces_v3_resource"))
    connection.query(SIGNOZ_LOGS)
    connection.query(SIGNOZ_RESOURCE.format(database="signoz_logs", table="distributed_logs_v2_resource"))
    connection.query(SIGNOZ_SAMPLES)
    connection.query(SIGNOZ_TIME_SERIES)

    connection.query(f"""
INSERT INTO signoz_traces.distributed_signoz_index_v3 (ts_bucket_start, resource_fingerprint, timestamp, trace_id,
    span_id, parent_span_id, name, kind, kind_string, duration_nano, status_code, status_message, status_code_string,
    attributes_string, attributes_number, resources_string, resource, events, links, has_error)
SELECT {BUCKET}, toString(cityHash64({SIGNOZ_LABELS})), start, trace_id, span_id, parent_span_id, name,
    multiIf(kind = 'Server', 2, kind = 'Client', 3, kind = 'Producer', 4, 1),
    concat('SPAN_KIND_', upper(kind)), duration_ns, if(is_error, 2, 0), if(is_error, 'upstream returned 503', ''),
    if(is_error, 'STATUS_CODE_ERROR', 'STATUS_CODE_UNSET'),
    mapUpdate(if(kind = 'Client', map('db.system', 'postgresql', 'db.statement', name), map('http.route', name)),
              map('deployment.version', if(canary, 'v2-canary', 'v1'))),
    if(kind = 'Client', map(), map('http.status_code', if(is_error, 503., 200.))),
    map('service.name', service, 'k8s.pod.name', pod, 'deployment.environment.name', 'production'),
    {SIGNOZ_RESOURCE_JSON},
    if(is_error, [concat('{{"name":"exception","timeUnixNano":', toString(toUnixTimestamp64Nano(start) + intDiv(duration_ns, 2)),
                         ',"attributeMap":', toJSONString({EXCEPTION_MAP}), ',"isError":true}}')], []),
    concat('[', arrayStringConcat(arrayConcat(
        if(parent_span_id = '', [], [concat('{{"traceId":"', trace_id, '","spanId":"', parent_span_id, '","refType":"CHILD_OF"}}')]),
        if(span_no = 0 AND trace_no % 4 = 1, [concat('{{"traceId":"', concat(leftPad(lower(hex(cityHash64(trace_no - 1, 'a'))), 16, '0'), leftPad(lower(hex(cityHash64(trace_no - 1, 'b'))), 16, '0')), '","spanId":"', leftPad(lower(hex(cityHash64(trace_no - 1, toUInt16(0), 'span'))), 16, '0'), '","refType":"FOLLOWS_FROM"}}')], [])
    ), ','), ']'),
    is_error
FROM otel_seed.spans""")
    connection.query(f"""
INSERT INTO signoz_traces.distributed_traces_v3_resource
SELECT DISTINCT {SIGNOZ_LABELS}, toString(cityHash64({SIGNOZ_LABELS})), {BUCKET}
FROM otel_seed.spans""")
    connection.query(f"""
INSERT INTO signoz_logs.distributed_logs_v2 (ts_bucket_start, resource_fingerprint, timestamp, observed_timestamp, id,
    trace_id, span_id, trace_flags, severity_text, severity_number, body, attributes_string, resources_string, resource,
    scope_name)
SELECT {BUCKET.replace('start', 'time')}, toString(cityHash64({SIGNOZ_LABELS})), toUnixTimestamp64Nano(time),
    toUnixTimestamp64Nano(time), concat(toString(toUnixTimestamp64Nano(time)), '-', span_id), trace_id, span_id, 1,
    severity_text, severity_number, body, map('route', route),
    map('service.name', service, 'k8s.pod.name', pod, 'deployment.environment.name', 'production'),
    {SIGNOZ_RESOURCE_JSON}, 'chops-seed'
FROM otel_seed.logs""")
    connection.query(f"""
INSERT INTO signoz_logs.distributed_logs_v2_resource
SELECT DISTINCT {SIGNOZ_LABELS}, toString(cityHash64({SIGNOZ_LABELS})), {BUCKET.replace('start', 'time')}
FROM otel_seed.logs""")

    # One time series for each service and metric, and one for each histogram bucket.
    for metric, temporality, unit, kind, monotonic, value in (
        ("process_memory_usage", "Unspecified", "By", "Gauge", "false", "memory_bytes"),
        ("http_server_request_count", "Cumulative", "{request}", "Sum", "true", "requests_total"),
        ("http_server_duration_count", "Cumulative", "ms", "Histogram", "true", "latency_count"),
        ("http_server_duration_sum", "Cumulative", "ms", "Histogram", "true", "latency_sum"),
    ):
        labels = f"toJSONString(map('__name__', '{metric}', 'service.name', service))"
        insert_signoz_metric(connection, metric, temporality, unit, kind, monotonic, labels, value)
    # Histogram buckets: one series for each bound, with the cumulative count up to that bound.
    bounds = [str(bound) for bound in LATENCY_BOUNDS] + ["+Inf"]
    labels = ("toJSONString(map('__name__', 'http_server_duration_bucket', 'service.name', service, 'le', "
              f"arrayElement({sql_list(bounds)}, bucket)))")
    value = "arraySum(arraySlice(latency_buckets, 1, bucket))"
    insert_signoz_metric(connection, "http_server_duration_bucket", "Cumulative", "ms", "Histogram", "true",
                         labels, value, f"ARRAY JOIN range(1, {len(bounds) + 1}) AS bucket")
    # A summary as SigNoz keeps it: "<name>.quantile" with a "quantile" label, and "<name>.count" and ".sum".
    labels = ("toJSONString(map('__name__', 'rpc_server_latency.quantile', 'service.name', service, 'quantile', "
              "arrayElement(['0.5', '0.9', '0.99'], quantile)))")
    insert_signoz_metric(connection, "rpc_server_latency.quantile", "Unspecified", "ms", "Summary", "false",
                         labels, "arrayElement(summary_values, quantile)", "ARRAY JOIN range(1, 4) AS quantile")
    for metric, value in (("rpc_server_latency.count", "summary_count"), ("rpc_server_latency.sum", "summary_sum")):
        labels = f"toJSONString(map('__name__', '{metric}', 'service.name', service))"
        insert_signoz_metric(connection, metric, "Cumulative", "ms", "Sum", "true", labels, value)


def insert_signoz_metric(connection, metric, temporality, unit, kind, monotonic, labels, value, array_join=""):
    connection.query(f"""
INSERT INTO signoz_metrics.distributed_time_series_v4 (temporality, metric_name, unit, type, is_monotonic, fingerprint,
    unix_milli, labels)
SELECT DISTINCT '{temporality}', '{metric}', '{unit}', '{kind}', {monotonic}, cityHash64({labels}),
    toInt64(toUnixTimestamp(toStartOfHour(time))) * 1000, {labels}
FROM otel_seed.metric_points {array_join}""")
    connection.query(f"""
INSERT INTO signoz_metrics.distributed_samples_v4 (temporality, metric_name, fingerprint, unix_milli, value)
SELECT '{temporality}', '{metric}', cityHash64({labels}), toInt64(toUnixTimestamp(time)) * 1000, {value}
FROM otel_seed.metric_points {array_join}""")


# --- The ClickHouse span log -----------------------------------------------------

SPAN_LOG_SCHEMA = """hostname LowCardinality(String), clickhouse_version LowCardinality(String),
    system_processor LowCardinality(String), trace_id UUID, span_id UInt64, parent_span_id UInt64,
    operation_name LowCardinality(String),
    kind Enum8('INTERNAL' = 0, 'SERVER' = 1, 'CLIENT' = 2, 'PRODUCER' = 3, 'CONSUMER' = 4),
    start_time_us UInt64, finish_time_us UInt64, event_date Date,
    status_code Enum8('UNSET' = 0, 'OK' = 1, 'ERROR' = 2), status_message LowCardinality(String),
    attribute Map(LowCardinality(String), String)"""

SPAN_LOG_SHAPE = [("query", "SERVER", -1, 0, 100), ("QueryPipeline::execute", "INTERNAL", 0, 5, 90),
                  ("MergeTreeSelectProcessor", "INTERNAL", 1, 8, 60), ("ExpressionTransform", "INTERNAL", 1, 70, 20)]


def fill_span_log(connection, anchor, hosts, queries):
    connection.query(f"CREATE TABLE IF NOT EXISTS seed.opentelemetry_span_log ({SPAN_LOG_SCHEMA}) "
                     "ENGINE = MergeTree PARTITION BY event_date ORDER BY (event_date, start_time_us)")
    names = sql_list([row[0] for row in SPAN_LOG_SHAPE])
    kinds = sql_list([row[1] for row in SPAN_LOG_SHAPE])
    parents = sql_list([row[2] for row in SPAN_LOG_SHAPE])
    starts = sql_list([row[3] for row in SPAN_LOG_SHAPE])
    lengths = sql_list([row[4] for row in SPAN_LOG_SHAPE])
    connection.query(f"""
INSERT INTO seed.opentelemetry_span_log
SELECT arrayElement({sql_list(hosts)}, 1 + query_no % {len(hosts)}), '26.8.1.1', 'x86_64',
    reinterpretAsUUID(concat(reinterpretAsString(cityHash64(query_no, 'a')), reinterpretAsString(cityHash64(query_no, 'b')))),
    cityHash64(query_no, position), if(parent < 0, 0, cityHash64(query_no, toUInt64(parent + 1))),
    arrayElement({names}, position), arrayElement({kinds}, position),
    begin_us + toUInt64(arrayElement({starts}, position) * scale),
    begin_us + toUInt64((arrayElement({starts}, position) + arrayElement({lengths}, position)) * scale),
    toDate(intDiv(begin_us, 1000000)),
    if(failed AND position = 1, 'ERROR', 'OK'), if(failed AND position = 1, 'Memory limit exceeded', ''),
    if(position = 1, map('db.statement', concat('SELECT count() FROM events WHERE day = ', toString(query_no % 30)),
                         'clickhouse.query_id', toString(generateUUIDv4(query_no))), map())
FROM (
    SELECT number AS query_no, toUInt64(({anchor} - cityHash64(number, 'time') % {2 * DAY}) * 1000000) AS begin_us,
           50 + cityHash64(number, 'scale') % 2000 AS scale, cityHash64(number, 'fail') % 40 = 0 AS failed
    FROM numbers({queries})
)
ARRAY JOIN arrayEnumerate({names}) AS position, {parents} AS parent""")


def seed_otel(connection, dataset, anchor, hosts):
    settings = plan(dataset)
    connection.query("CREATE DATABASE IF NOT EXISTS otel_seed")
    make_spans(connection, settings, anchor)
    if dataset == "stress":
        add_big_trace(connection, anchor)
    make_logs(connection)
    make_metric_points(connection, settings, anchor)
    fill_exporter(connection)
    fill_signoz(connection)
    fill_span_log(connection, anchor, hosts, 20000 if dataset == "stress" else 500)
    # The base tables are only the source of the copies above.
    connection.query("DROP DATABASE otel_seed")
