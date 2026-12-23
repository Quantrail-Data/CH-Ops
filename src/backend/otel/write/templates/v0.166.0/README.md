# ClickHouse exporter table templates, v0.166.0

These files are copies of the CREATE TABLE templates of the ClickHouse exporter
of the OpenTelemetry Collector (opentelemetry-collector-contrib, version
v0.166.0, folder `exporter/clickhouseexporter/internal/sqltemplates`).
They are under the Apache License 2.0, like CHOps.

CHOps fills them in `../../ddl.js`, so the tables that CHOps creates are the
same as the tables that the exporter creates. Do not change these files. For a
new exporter version, add a new folder and change `EXPORTER_VERSION` in
`ddl.js`.
