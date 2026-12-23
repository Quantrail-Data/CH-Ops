# OTel

CHOps can read OpenTelemetry (OTel) data that is already in your ClickHouse&reg;
cluster. CHOps does not collect the data. Your OpenTelemetry Collector, SigNoz or
ClickHouse writes it. CHOps reads it, and on the Setup and Storage pages it can
create and change the OTel tables as your own ClickHouse user.

The OTel pages are:

- **Control panel > OTel Sources**: tell CHOps where the OTel tables are and how
  to read them.
- **OTel > Traces**: find spans, see the rate, errors and duration of each
  service, and open a trace as a waterfall.
- **OTel > Logs**: search log lines, see them by severity over time, and follow
  new lines live.
- **OTel > Metrics**: chart a metric, with percentiles for histograms, filters
  and a group by.
- **OTel > Exceptions**: the exceptions of your services, grouped, with their
  stack traces.
- **Views** on the Traces, Logs and Metrics pages: save the filters of a page
  with a name, and open them again later.
- **OTel > Service Map**: the services and the calls between them.
- **OTel > Storage**: what the OTel tables cost on disk, and whether they are
  healthy. Editors and admins can change the TTL, the indexes and the codecs.
- **OTel > Setup**: create the OTel tables, get a collector config for them, and
  check that data arrives.

---

## Contents

1. [Which tables CHOps can read](#1-which-tables-chops-can-read)
2. [OTel Sources](#2-otel-sources)
3. [Review a mapping](#3-review-a-mapping)
4. [When a table changes](#4-when-a-table-changes)
5. [Traces](#5-traces)
6. [The trace of a ClickHouse query](#6-the-trace-of-a-clickhouse-query)
7. [Service Map](#7-service-map)
8. [Logs](#8-logs)
9. [Metrics](#9-metrics)
10. [Exceptions](#10-exceptions)
11. [Alerts from the OTel pages](#11-alerts-from-the-otel-pages)
12. [Saved views](#12-saved-views)
13. [Storage](#13-storage)
14. [OTel Setup](#14-otel-setup)
15. [Limits](#15-limits)
16. [When something does not work](#16-when-something-does-not-work)

---

## 1. Which tables CHOps can read

| Writer | Tables | Versions |
| --- | --- | --- |
| OpenTelemetry Collector, ClickHouse exporter | `otel_traces`, `otel_logs`, `otel_metrics_gauge`, `otel_metrics_sum`, `otel_metrics_histogram` | collector-contrib v0.111.0 and later |
| SigNoz | `signoz_index_v3`, `logs_v2`, `samples_v4` with `time_series_v4` | self-hosted SigNoz v0.59.0 and later |
| ClickHouse | `system.opentelemetry_span_log` | all |

ClickStack writes the tables of the OpenTelemetry Collector exporter, in the
database `default`. Add it with the type **OpenTelemetry Collector exporter**,
and choose the database `default`.

Other tables also work if they have the same kind of data. You then pick the
columns yourself. See [Review a mapping](#3-review-a-mapping).

A source can have one table for each kind of data: traces, logs, and each kind
of metric. Do not mix two writers in one source. For example, the traces of the
exporter and the traces of SigNoz are often two copies of the same spans.

## 2. OTel Sources

Open it from **Control panel > OTel Sources**. Only admins and super admins can
add, change or delete a source. All users can use the OTel pages.

### Add a source

1. Click **Add source**.
2. Choose the **Type**: the program that writes the tables. The type gives the
   parts of the source and how to read their columns.

   | Type | Parts |
   | --- | --- |
   | OpenTelemetry Collector exporter | Traces, logs, gauge, sum, histogram, exponential histogram and summary metrics |
   | SigNoz | Traces, logs, metric samples |
   | ClickHouse span log | Traces |
   | Custom | All parts. You choose each column yourself. |

3. For each part, choose the **database** and the **table**. When a table has
   the usual name of the type, for example `otel_traces`, CHOps fills it in
   first. Change it if it is not the right one. Choose **Do not use** for a part
   that you do not have. A table that another source reads shows that source.
4. Check the mapping of each table. See [Review a mapping](#3-review-a-mapping).
   If a table does not have the columns of the type, CHOps tells you which
   ones are missing.
5. Check the name and click **Add source**. The button stays off while the name
   is empty or no table is chosen. The dialog then says what is missing.

CHOps checks the mapping again when you save. If there is a problem, it shows
it next to the field and saves nothing.

With the type **Custom**, the review shows samples only after you choose a
column for at least one field. Until then, it lists the required fields.

### Query mode

| Mode | When to use it |
| --- | --- |
| Read the tables directly | The tables are Distributed tables, or the cluster has one shard. |
| Read each shard with `cluster()` | The tables are local tables on a cluster with more than one shard. |

CHOps suggests a mode from what it finds. With a Distributed table and its local
table, CHOps always uses the Distributed table.

### Delete a source

CHOps forgets the source and its mappings. The tables and their data in
ClickHouse do not change. When you delete a cluster in Cluster Management, CHOps
also deletes its OTel sources.

## 3. Review a mapping

A mapping tells CHOps which column holds each field, for example which column is
the trace ID. Each row of the review shows:

| Column | What it shows |
| --- | --- |
| Field | The field. A star means CHOps cannot use the table without it. |
| Column | The column that CHOps reads. **Fixed value** uses the same text for every row. **Combined** is a value that CHOps makes from more than one column. |
| Key, unit or value | The key in a Map or JSON column, the unit of a number, or the fixed value. |
| Sample | Two values from the table, first as stored, then as CHOps shows them. |
| Status | **OK**, **Missing** for a required field, or **Check** with the reason. |

The samples come from the last 24 hours. If the table has no rows in that time,
CHOps looks at the longest time range that App Config allows.

**Check the samples of time fields.** A time that is stored as a number has no
unit in the table. If the shown time is wrong by years, the unit is wrong. When
CHOps can tell the unit from the values, it shows a **Use ns** (or other unit)
button.

## 4. When a table changes

CHOps keeps the column types of each mapped table. When a mapped column changes
type or is removed, the source shows **Needs review**. Open it, check the
fields, and save again. Until then, the fields of the changed columns can show
wrong values.

New columns do not need a review. CHOps checks the tables at most every 5
minutes.

## 5. Traces

Open it from **OTel > Traces**. Choose a source and a time range at the top
right. When the cluster has only one source with traces, the page shows its
name there and has no source list. The filters are in the address of the page,
so you can send a link to the same view.

### Filters

| Filter | What it does |
| --- | --- |
| Service, span name | Only the spans of this service, and of this span name. Choose a service first. |
| Kind, status | For example only `server` spans, or only spans with an error. |
| Min ms, max ms | Only spans that take at least, or at most, this time. |
| Root spans only | Only the first span of each trace. |
| Attribute | Only spans where an attribute has this value. Choose **Span** or **Resource** for the attributes of the span or of the service. You can add 5 attribute filters. With 5, the page says so and shows no new filter. A value can have at most 200 characters, and the field takes no more. |

The list of attribute keys comes from a sample of recent spans. You can also type
a key that is not in the list.

### Rate, errors and duration

The three charts show the filtered spans over time:

- **Requests**: spans per second, or per minute when there are few.
- **Error rate**: the percentage of spans with the status `error`.
- **Duration**: p50, p90 and p99. Half of the spans are faster than p50, and 99
  in 100 are faster than p99.

Each point is 1 minute or more, so a chart has at most 120 points. The text
above the charts gives the time of one point.

### Chart of the spans

Click **Chart these spans** for a chart of your choice, with the filters of the
page:

| Measure | What it shows |
| --- | --- |
| Spans in each step, spans per second | How many spans there are. |
| Error rate | The percentage of spans with the status `error`. |
| Average, p50, p90, p95, p99 duration | How long the spans take, in milliseconds. |

**Group by** draws one line for each service, span name, status, kind, or value
of an attribute. A chart has at most 20 lines: the groups with the most spans.
**Add to dashboard** saves the chart on a custom dashboard, as on the Metrics
page (see [Metrics](#9-metrics)). **Create alert** makes an alert rule from the
chart (see [Alerts from the OTel pages](#11-alerts-from-the-otel-pages)).

### Compare slow and fast spans

Click **Compare slow and fast spans** to find what the slow spans have in
common. CHOps puts the spans of the filters in two groups: slow spans (the p90
duration or more, or a limit that you type in **Slow from ms**) and fast spans.
It takes up to 20000 spans of each group. Then it shows the values of the
service, the span name and the most used attributes whose share differs most
between the groups.

For example, "deployment.version = v2-canary: slow 24%, fast 6.5%" says that
the canary version is in many more slow spans than fast spans. Click **Filter**
to add the value to the filters of the page.

When one group has no spans, for example because **Slow from ms** is above the
longest span, there is nothing to compare. The page then says that there are not
enough spans in both groups.

Choose **Spans with and without an error** to compare spans with an error and
spans without one. Attributes with more than 100 values in the sample, for
example request ids, are not shown.

The **Services** table gives the same numbers for each service. Click a service
to filter on it. The **Spans** table shows the newest spans. Click a span to open
its trace.

### A trace

The waterfall shows each span of the trace as a bar, under the span that called
it. The color shows the service. A red border shows a span with an error. Click
a bar to see all data of the span: its times, status, attributes, resource and
events.

A trace with more than 30 spans gets a scroll bar on the right. A trace with
more than 10000 spans shows the first 10000.

The buttons above the waterfall help in a large trace:

- The arrows next to **Error 1 of 3** go to the previous and the next span with
  an error.
- **Collapse all** shows only the top spans. A collapsed span shows `▸` and the
  number of spans under it, for example `(+12)`. **Expand all** shows all spans
  again.
- **Hide the spans under the selected span**, and **Show the spans under the
  selected span**, work on the selected span only.

**Critical path** dims all spans except the spans that set the duration of the
trace. CHOps starts at the end of the trace and goes back in time. At each step
it takes the call that ended last. Spans that run at the same time as a longer
call are not on the path: making them faster does not make the trace faster.

**Links.** A span can have links to spans of other traces, for example a batch
job that serves many requests. The span details show them under **Links**.
**Open** opens the linked trace with the linked span selected. SigNoz does not
keep the attributes of a link, so they show only for the OpenTelemetry
Collector exporter.

To find all spans of a trace quickly, CHOps uses the table
`<traces table>_trace_id_ts` of the OpenTelemetry Collector exporter when it is
there. Other sources look one hour before and after the span that you clicked.

### Open in SQL editor

Each chart and table has a **SQL** button. It opens the query of that chart in a
new tab of the SQL Editor, with all values filled in. Use it to learn the tables,
or to change the query.

## 6. The trace of a ClickHouse query

ClickHouse can trace its own queries in `system.opentelemetry_span_log`. Add the
span log as a source in OTel Sources. Then, on the **Queries** page, choose
**Trace** in the **Open in** list of a query. The list is on the queries that run
now, on the tables of the Analytics tab, and on each row of the Query Log
search. CHOps finds the trace of that query and opens it.

CHOps uses a source made from the ClickHouse span log type, or a custom source
on `system.opentelemetry_span_log`. Each server keeps its own span log. On a
cluster with more than one server, choose **Read each shard with cluster()** for
the source, so that CHOps finds the query on every server. With **Read the table
directly**, CHOps reads only the first server of the cluster.

ClickHouse writes a query to the span log only when tracing is on for that
query. How to turn it on depends on how the query reaches ClickHouse:

- **SQL editor of CHOps:** add the setting to the query, for example
  `SELECT count() FROM my_table SETTINGS opentelemetry_start_trace_probability = 1`.
  CHOps then sends the `traceparent` header that ClickHouse needs. With a value
  between 0 and 1, CHOps traces that part of the runs. An export is not traced.
- **Native clients,** for example `clickhouse-client`: set
  `opentelemetry_start_trace_probability` in the query or in a settings profile,
  for example `0.01` for one query in 100. A high value adds load to the server.
- **Other HTTP clients:** send a `traceparent` header with the query. Over HTTP,
  ClickHouse does not start a trace from the setting, also not from a settings
  profile.

The span log has no service map, because all its spans come from ClickHouse.

## 7. Service Map

Open it from **OTel > Service Map**. Each box is a service, with its rate, error
rate and p95 duration. A line from A to B means that A calls B: a span of A is
the parent of a span of B. A thicker line has more calls. A red line or box has
5% errors or more.

Click a service to see which services call it and which services it calls.
**Show its spans** opens Traces with a filter on that service.

The buttons at the bottom left zoom in, zoom out and fit the map to the screen.
The last button shows the map in full screen, with the side panel of a selected
service. Press Esc or click the button again to go back.

### Large maps

- The map shows the 50 services with the most spans. The others are in one box,
  **Other services**. Click **Show all** to see every service.
- When you zoom out far on a map with 100 services or more, the boxes show no
  text, because the text is too small to read and panning stays fast. Zoom in
  to read it. A smaller map keeps its text at every zoom.
- The map reads at most the **Longest service map window** of App Config, at the
  end of the time range.
- When the window has more than 2 million spans, CHOps reads a sample of the
  traces and multiplies the counts. The page then says that the numbers are an
  estimate.

## 8. Logs

Open it from **OTel > Logs**. Choose a source and a time range at the top
right. The filters are in the address of the page, so you can send a link to the
same view.

### Filters

| Filter | What it does |
| --- | --- |
| Text | Only lines with this text in the body. Upper and lower case are the same. Press Enter to search. |
| Service | Only the lines of this service. |
| Severity | Click one or more of fatal, error, warn, info, debug, trace and unset. No choice shows all lines. |
| Attribute | Only lines where an attribute has this value. Choose **Span** for the attributes of the line, or **Resource** for the attributes of the service. |

CHOps puts each line in a severity group by its OpenTelemetry severity number.
When a line has no number, CHOps uses its severity text, for example `WARNING`
is warn. A line with neither is unset. The filter, the histogram and the badge
of each line use this group. The text that the line stores, for example
`Information`, is in the tooltip of the badge and in the line details.

**Text search and indexes.** The OpenTelemetry Collector exporter and SigNoz
make an index on the lower case body. CHOps uses it, so a search reads only a
part of the table. With a token index (`tokenbf_v1` or `text`), the search finds
whole words: `declined` finds "card declined", but `declin` does not. A text
with letters that are not ASCII, for example `café`, does not use the index.
When the search does not use an index, the page says so, because the search
then reads every line in the time range. A shorter time range is then faster.

### The histogram

The chart shows the lines over time, stacked by severity. **Drag on the chart**
to choose a part of the time range. The time range at the top then shows
**Custom range**.

### Chart of the lines

Click **Chart these lines** for the lines in each step, or the lines per second,
with the filters of the page. **Group by** draws one line for each service,
severity, or value of an attribute. A chart has at most 20 lines: the groups
with the most lines. **Add to dashboard** saves the chart on a custom dashboard.
**Create alert** makes an alert rule from the chart.

### The lines

The newest line is first. The page shows at most the row limit of App Config,
1000 lines by default. Click a line to see all of its body, its attributes and
its resource. When the line has a trace id, **Show trace** opens the trace.

In a trace on the Traces page, **Logs of this trace** opens this page with a
filter on the trace id.

### Live tail

Click **Live** to see new lines as they arrive. The filters still apply.

- CHOps asks for new lines every 5 seconds. Choose 10, 30 or 60 seconds to send
  fewer queries. App Config sets the shortest interval.
- One refresh shows at most 500 new lines (**Lines for each live tail refresh**
  in App Config). When more arrive, the page says so. Add a filter to see all of
  them.
- The page keeps the newest 5000 lines. Older lines drop off the end.
- The live tail pauses while the browser tab is hidden. It stops after 15
  minutes without a click, a key or a scroll. Click **Live** to start it again.
- A change of the filters stops the live tail.
- One failed refresh does not stop the live tail, for example a refresh that
  takes longer than the query time limit on a busy server. The live tail tries
  again at the next interval. It stops after 3 failed refreshes in a row, and
  says why. It stops at once when CHOps refuses the request, for example above
  the number of live tails. **Refresh** or a change of the filters removes the
  message.

Each cluster can have at most 10 live tails at a time (**Live tails at a time**
in App Config). Above that number, CHOps refuses a new live tail and says why. A
live tail stops counting when you stop it, or 30 seconds after its last refresh,
for example when the browser tab is closed.

## 9. Metrics

Open it from **OTel > Metrics**. Choose a source and a time range at the top
right. The page shows one metric at a time as a time chart. All choices are in
the address of the page, so you can send a link to the same chart.

CHOps shows five types of metrics: gauge, sum, histogram, exponential histogram
and summary. A source of the OpenTelemetry Collector exporter reads the
exponential histograms and the summaries from their own tables. Add these tables
to the source in **OTel Sources**: sources from before do not have them.

### The metric list

The list on the left has the metrics that have data in the time range, with
their type and unit. Type in **Search metrics** to find a metric by its name,
type, unit or description. Click a metric to chart it.

### Aggregation

Choose how CHOps puts the values of each step together.

| Type | Aggregations |
| --- | --- |
| Gauge | **Average**, **Minimum**, **Maximum**, **Sum of the series**, **Last value** |
| Sum | **Rate per second**, **Increase in each step** |
| Histogram, exponential histogram | **p50**, **p90**, **p95**, **p99**, **Average of the values**, **Count per second** |
| Summary | **p50**, **p90**, **p95**, **p99** (average of the series), **Average of the values**, **Count per second** |

- **Sum of the series** adds the average of each series, for example the memory
  of all pods. **Last value** adds the last value of each series.
- A sum that only goes up (a counter) shows its rate or its increase. When a
  counter goes down, CHOps takes it as a restart of the counter, and uses the
  new value as the increase.
- A sum that can go down, for example the number of open connections, has the
  aggregations of a gauge.
- CHOps reads the temporality of each metric. A cumulative sum or histogram
  keeps its total since the start. A delta sum or histogram has only the change
  since the point before. The chart is the same for both.

**Percentiles.** A histogram keeps counts in buckets, not the values. CHOps
finds a percentile in the bucket that holds it, and assumes that the values are
spread evenly in that bucket. So a percentile is an estimate, and it is never
more exact than the bucket bounds. When a percentile is above the last bound,
the chart shows the last bound and the tooltip says "above".

**Exponential histograms.** The buckets of an exponential histogram come from
its scale: a larger scale has smaller buckets. Series can have different
scales. To add them up, CHOps puts every bucket on the smallest scale in the
time range, where two buckets of the next scale become one. Zero and negative
values are in one bucket from below zero to 0, so a percentile is never below 0.

**Summaries.** In a summary, the application computes some quantiles of each
series itself, for example 0.5, 0.9 and 0.99. The quantiles of many series
cannot be put together into one quantile. So a percentile of a summary is the
average of that quantile over the series, not the percentile of all values. The
page says so under the chart. If the series have no such quantile (for example
no 0.95), the chart is empty.

In SigNoz, a summary is the metrics `<name>.quantile`, `<name>.count` and
`<name>.sum`. CHOps shows them as one summary. SigNoz keeps only the count, the
sum, the minimum and the maximum of an exponential histogram, not its buckets.
So CHOps shows these four as sums and gauges, with no percentiles.

### Filters and group by

- **Filter on...**: choose a key, type a value and press Enter. Only the series
  with that value stay. You can add up to 5 filters. With 5, the page says so.
- **Group by**: one line for each value of the key. Choose a second key to have
  one line for each pair of values.

For the OpenTelemetry Collector exporter, the keys are the service name, the
attributes of the point and the resource attributes (with "(resource)" after
the name). For SigNoz, the keys are the labels of the series.

A chart has at most 50 lines: the groups with the highest values. When there are
more groups, the page says so. Add a filter to see the others.

### Points and time

Each chart has at most 500 points for each line: one point each 10 seconds for
15 minutes, up to one point each 30 minutes for 7 days. When the metric has less
data than one point for each step, the line goes straight from point to point.

### Open in SQL editor and Add to dashboard

**SQL** opens the query of the chart in the SQL editor. It gives the same
numbers as the page.

**Add to dashboard** saves the chart on a custom dashboard. Editors, admins and
super admins can do this. The dashboard chart:

- shows the last minutes of the time range of the page. On the dashboard, the
  filter **Time window (minutes)** changes the range. CHOps gives the filter this
  label when you add the chart, unless the dashboard already has a label for it.
- has at most 30 points, because a dashboard chart shows every time label.
- shows times in the time zone of the ClickHouse server. The Metrics page shows
  times in the time zone of your browser.

## 10. Exceptions

Open it from **OTel > Exceptions**. The page shows the exceptions that your
services recorded in the time range. An exception is a span event with the name
`exception`, as OpenTelemetry defines it. The SDKs of most languages record it
when a span ends with an error that was thrown.

**Groups.** CHOps puts exceptions together when they have the same service,
type and message. Before it compares the messages, it puts placeholders for the
parts that change: numbers become `<n>`, long numbers and ids `<id>`, UUIDs
`<uuid>`, and text in quotes `"<text>"`. So "order 1234 failed" and "order 5678
failed" are one group: "order <n> failed".

The list shows the 200 groups with the most exceptions, with a small chart of
the count over the time range. Type in **Search type or message** to find a
group. Choose a service to see only its exceptions.

Click a group to see the stack trace of its newest exception and its 20 newest
occurrences. **Open trace** opens the trace with the span of the exception
selected. The group is in the address of the page. When the address names a
group that is not in the list, for example from an old link, the page says so.

CHOps finds exceptions only in span events with the name `exception`. Some
programs record an error in another way, for example as an event named
`Error`, or only as the status of the span. These errors show on the Traces
page, but not here.

A source of the ClickHouse span log has no span events, because
`system.opentelemetry_span_log` keeps none. The page says so.

## 11. Alerts from the OTel pages

Admins can make an alert rule from a chart. Click **Create alert** on the chart
of the spans, the chart of the lines, or the chart of a metric.

1. Choose **Check every**: 5, 10, 15, 30 or 60 minutes. The rule runs at this
   interval and reads the data of the same number of minutes.
2. The dialog shows the value of the last minutes. Type the threshold. The rule
   fires when the value is greater than the threshold.
3. Click **Open in alert editor**. The alert rule editor opens with the rule
   filled in. Change what you need, for example the channels, and save it.

The rule is a normal alert rule. Its value is:

- for spans and lines: the measure of the chart over the minutes, with the
  filters of the page. A rate is per second.
- for a metric: the value of each minute, as on the chart, then the average of
  the minutes. Maximum, Minimum and Last value take the maximum, the minimum and
  the last value. Increase in each step takes the total.
- with a group by: the highest value of the groups. So the rule fires when one
  group passes the threshold.

The SQL leaves out the minute that is not over yet, because it has less data.
It has the time limit of the OTel pages.

**One node only.** An alert rule runs its SQL on each node that it targets. The
SQL reads the data of the whole cluster, so each node gives the same value and
the rule would fire once for each node. The rule targets the first node of the
cluster. If you choose other nodes, choose only one.

If you change the schedule in the editor, change the minutes in the SQL too
(`toIntervalSecond(...)`), so the rule reads the time between two runs.

## 12. Saved views

A saved view is a name for the filters of the Traces, Logs or Metrics page: the
source, the time range, the filters, the chart and the group by. Open the
**Views** menu at the top right of the page.

- **Save this view...** saves the page as it is now. Turn on **Share with all
  users of this cluster** to let other users open it too.
- Click a view in the menu to open it. **My views** are yours. **Shared views**
  come from other users.
- **Manage views...** renames, shares, stops sharing or deletes a view.

When the page matches a saved view, the button shows its name, for example
**Views: Checkout errors**. A change of a filter or of the time range makes the
page a new, unsaved view, and the button shows **Views** again.

Each user can save views, also users with read-only access. You can change and
delete your own views. An admin can also change and delete the shared views of
other users. Nobody else sees a view that is not shared, also not an admin.

A view of a time range such as **Last 1 hour** moves with the time. A view of a
custom range always shows the same time.

When a source is deleted, its views are deleted too.

## 13. Storage

Open it from **OTel > Storage**. Choose a source at the top right. CHOps
remembers your choice in this browser.

For each table, the page shows:

- The rows, the size on disk, the compression ratio, the parts and partitions,
  the TTL, and the merges that run now.
- **Size on disk of each partition**, oldest first, at most 400 partitions.
- **Largest columns**, at most 20. ClickHouse does not count the size of each
  column in small (compact) parts, so a new or small table can have no chart here.
- **Rows written each hour** in the last 24 hours. This needs `system.part_log`.
- The size on each server, when the table is on more than one server.

For a Distributed table, the sizes are of the local table on every shard.

**Large attribute columns and a long TTL are the usual reasons for a large
table.** Editors and admins can change the TTL, the indexes and the codecs with
**Change table** (see below).

CHOps shows a warning when a partition has many active parts:

| Warning | When |
| --- | --- |
| Yellow | From half of `parts_to_delay_insert` |
| Red | From `parts_to_delay_insert`. ClickHouse now slows inserts down. |

CHOps uses the `parts_to_delay_insert` of the table when the table sets it, for
example with `ALTER TABLE ... MODIFY SETTING`. Otherwise it uses the default of
the server.

Many parts usually mean small insert batches. Check the batch size of the
writer, and the merges on the **Merges & Mutations** page.

### Change a table

Editors and admins see **Change table** on each table. The changes run as your
own ClickHouse user, not as the user of the cluster config. So your ClickHouse
grants decide what you can do. Type the user and the password at the top of the
dialog. CHOps keeps the password encrypted on its server for at most 2 hours,
and forgets it when you log out or click **Disconnect**.

The connection is for one cluster. When you connected on another cluster, the
dialog says so, and you connect again for this cluster.

Each change shows its SQL and the grants that it needs first. Nothing runs
until you tick **I read the SQL. Run it.** On a Distributed table, CHOps changes
the local table behind it, with `ON CLUSTER`, so every node gets the change.

| Tab | What it does |
| --- | --- |
| TTL | Keeps the data for the number of days that you type, from 1 to 3650. The field takes only digits. For 0 or a number above 3650, the dialog says that the value is not allowed. A shorter TTL deletes data at the next merges, and this cannot be undone, so you must type the table name too. CHOps changes only a TTL of the form "time + interval". |
| Indexes | Adds a skip index of the OpenTelemetry Collector exporter that the table does not have, for example a bloom filter on the trace id. **Build for old data** builds an index for the parts that are already there. That is a mutation, and it uses disk and CPU while it runs. Only tables of the exporter get these indexes. |
| Codec | Changes the compression codec of one of the largest columns. The new codec applies to new parts only. |
| Mutations | The 50 newest mutations of the table on every shard, with the parts that are still to do. |

CHOps never drops a table or a column.

## 14. OTel Setup

Open it from **OTel > Setup**. Editors and admins can use it. It has three
steps.

**1. Create the OTel tables.** Choose the database, the signals, the table
names and the days to keep the data. CHOps makes the tables from the table
templates of the ClickHouse exporter (version v0.166.0), so they fit the
built-in mappings. On ClickHouse 26.2 and up, the tables get text indexes, as
the exporter makes them.

- For one server, leave **ClickHouse cluster** empty.
- For a cluster, type its name from `system.clusters`. CHOps then makes a
  Replicated table with `_local` at the end of its name on each node, and a
  Distributed table with the normal name in front of it. The collector writes
  to the Distributed table, and CHOps reads it. The spans of one trace go to
  one shard. The Replicated tables need the macros `{shard}` and `{replica}`
  in the server config.

Click **Show the SQL** to see every statement and the grants of your
ClickHouse user. Then connect your ClickHouse user, tick the box and click
**Create tables**. The statements run one after another. If one fails, CHOps
stops and says which statements ran. Each statement has `IF NOT EXISTS`, so you
can run them again.

**2. Collector config.** Type the address of ClickHouse as the collector sees
it. CHOps cannot know it. The page gives:

- a config for the OpenTelemetry Collector (contrib) with the ClickHouse
  exporter. It reads the password from the environment variable
  `CLICKHOUSE_PASSWORD`, so the password is never in the file. When CHOps
  created the tables, the config turns off table creation in the exporter
  (`create_schema: false`). Inserts are batched in the exporter, as the
  exporter documentation recommends.
- the SQL for a ClickHouse user that the collector can write with.
- a Docker command and Kubernetes steps.

**3. Check data.** Start the collector, then click **Check**. CHOps looks for
new rows every 5 seconds, for 15 minutes, and shows the newest rows of each
table. When data arrives, an admin can add a source in **Control panel > OTel
Sources** with the type **OpenTelemetry Collector exporter**.

## 15. Limits

The OTel pages send their queries as read-only queries. App Config has the
limits on the **OTel** tab. See [App Config](admin.md#otel). A value above the
safe value needs a confirmation, and the Storage page then shows a warning.

## 16. When something does not work

**The page says that a ClickHouse server of the cluster does not answer.** A
query on a Distributed table, or with `cluster()`, needs every shard. CHOps
names the server that does not answer. Start it, or check the network, and
click **Refresh**. CHOps does not need a restart. The full ClickHouse message is
in the CHOps log.

**The page says that the query ran longer than the query time limit.** Choose a
shorter time range, or add filters. An admin can change **Query time limit** in
App Config.

**A database or table is not in the list.** Check that the CHOps user of the
cluster can read the table and `system.columns`. If your tables have other
column names than the type, choose the type **Custom** and pick the columns.

**A time is wrong by years.** The unit of the time column is wrong. Change it in
the review.

**The Traces page shows no spans.** Choose a longer time range. If the source is
the ClickHouse span log, turn on tracing (see
[The trace of a ClickHouse query](#6-the-trace-of-a-clickhouse-query)).

**A trace is not found.** The trace can be older than the longest time range of
App Config, or it can be in another source.

**Live tail says that the cluster has the maximum number of live tails.** Other
users have live tails open. Stop one, or wait. A closed browser tab frees its
place after 30 seconds. An admin can change **Live tails at a time** in App
Config.

**A metric is not in the list.** It has no data in the time range. Choose a
longer time range. On a SigNoz source, exponential histograms are not in the
list, because SigNoz keeps them without buckets. The page says how many.

**A percentile is a round number for a long time, for example 250.** The
percentile is near a bucket bound of the histogram. A histogram with more
buckets gives more exact percentiles.

**A SigNoz source shows an error about the series table.** CHOps looks for
`time_series_v4` (or `distributed_time_series_v4`) in the database of the
samples table. Check that the CHOps user can read it.

**The Storage page has no "Rows written each hour".** `system.part_log` is off on
the server, or it has no rows for the table in the last 24 hours.

**Values look wrong after an upgrade of the writer.** The table changed. Open the
source and check the fields that show **Check**.
