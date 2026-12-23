<div align="center">

# CHOps

### A ClickHouse&reg; GUI and admin tool. Self-hosting the ClickHouse&reg; database made easy.

CHOps works with clusters on bare metal, VMs, Docker, Kubernetes under an operator, cloud instances, and managed services.

[![Homepage](https://img.shields.io/badge/homepage-ch--ops.io-6366f1)](https://ch-ops.io)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue)](#license)

**[Homepage](https://ch-ops.io)** · **[Documentation](https://ch-ops.io/docs)** · **[Report a Bug](https://github.com/Quantrail-Data/CH-Ops/issues)**

If CHOps saves you time, please star this repository. It helps.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/tour-dark.gif">
  <img width="1200" alt="A tour of CHOps: login, home, cluster overview, daily summary, queries, a custom dashboard, tables and parts, merges, queues, OTel traces, a trace waterfall, OTel logs, the service map, processors profile, memory allocator, Qurioz, RBAC, alert rules and user management" src=".github/images/tour-light.gif">
</picture>

</div>

---

## What is CHOps?

CHOps is for the people who run ClickHouse&reg; themselves: data platform teams, DBAs, and the DevOps engineer who inherited the cluster. CHOps brings the daily work of operating ClickHouse&reg; into one browser UI. You find a slow query, stop a runaway, check replication, watch merges, or review access with a click, not a command.

ClickHouse® includes basic tools, such as the Play UI, a simple dashboard, and clickhouse-client. They are useful, but they are not enough to operate a cluster: you still write queries against the right system table, on the right node, and you have to know which table that is. CHOps brings this work into one UI, so cluster operations stop being the job of one or two specialists and the whole team can do them.

Point CHOps at your cluster and it reads everything it needs over HTTP, so you install nothing on your ClickHouse&reg; servers.

**What it does**

- Shows every query that runs right now. You sort by memory, runtime, or rows read, and you can kill queries.
- Searches query history. You find what was slow, when, and who ran it.
- Tracks merges, mutations, parts, replication lag, and the distributed DDL queue.
- Provides a SQL editor with autocomplete, tabs, cost estimates, and EXPLAIN.
- Saves queries with their parameter defaults. Tomorrow's check is one click.
- Exports results in 22 formats, such as CSV, JSON, Parquet, and ORC. Compression is optional.
- Builds charts and dashboards from your own queries. Filters drive every chart at once.
- Sends alerts when a threshold you define is crossed. Alerts go to email, Slack, Google Chat, Microsoft Teams, or PagerDuty.
- Runs BACKUP and RESTORE against S3-compatible storage. It lists what you already have.
- Manages ClickHouse&reg; users, roles, and grants on one screen.
- Reads clusters that run under a Kubernetes operator and keeps the host list current.

The [Feature Overview](#feature-overview) covers all of it in more detail.

**Why use it**

- Answers come in seconds, and you do not need to know where ClickHouse&reg; keeps the data.
- You get one place for the whole cluster, not one session per node.
- It runs as a single binary or a container that you host, so your credentials and query history stay with you.
- It is free and open source under the Apache License 2.0.
- It does not replace `clickhouse-client`. The SQL editor is there when you want to write queries yourself.

**Your ClickHouse&reg; deployment does not matter.** If CHOps can reach the HTTP endpoint, it works:

| Your ClickHouse® runs on | Connect via | Kubernetes Insights |
|---|---|---|
| Bare metal or a VM | Direct connection | no |
| Docker or Docker Compose | Direct connection | no |
| Kubernetes with the Altinity® operator (AKOC) | Kubernetes tab | yes |
| Kubernetes with the official ClickHouse® operator (OCKO) | Kubernetes tab | yes, early access |
| Kubernetes with no operator | Direct connection | no |
| ClickHouse® Cloud, Altinity.Cloud®, other managed services | Direct connection | no |

Clusters that run under a Kubernetes operator get more than a connection. You pick the installation instead of typing host names, and the host list stays correct as the cluster scales up or down. You also get eleven extra screens for health, topology, storage, networking, events, logs, and more. See [ClickHouse® Running in Kubernetes](#clickhouse-running-in-kubernetes).

CHOps stores its own configuration (alerts, dashboards, users, cluster definitions, and so on) in a small SQLite file on disk. It does not touch your ClickHouse&reg; data or schema, and it changes data only when you run a query that does so.

CHOps is built on [Bun](https://bun.sh), with a React frontend and an Express backend. It compiles to a single self-contained binary with no runtime dependencies, so deploying means copying one file to a server.

---

## Feature Overview

CHOps groups its features into eleven sidebar sections. Each item below is a page or a toolset. The list here is short, and the [full documentation](https://ch-ops.io/docs) covers every feature in depth.

A global page search is available everywhere. Open it from the navbar Search button, the floating bubble, or Ctrl/Cmd+K, then type a page name, a feature, a heading, or on-page text to jump straight there.

**Overview**: cluster health and a daily summary, plus a live query monitor with sortable columns, per-user memory and read-volume charts, a detail popup for any running query, and bulk kill by selection. This section also covers query analytics and the query log, tables and parts inspection, merges and mutations, replication and ingestion queues, the distributed DDL queue and read-only replicas, and Kubernetes Insights for clusters under the Altinity&reg; or the official ClickHouse&reg; operator.

**SQL Tools**: the SQL editor is a full IDE, with tabbed queries, schema-aware autocomplete, typed query parameters, and a configurable row ceiling. Every EXPLAIN type is a toggle (indexes, projections, distributed, sorting, actions, analyzer passes), so you do not have to remember the syntax. Save a query and it keeps its parameter defaults, ready to rerun. Each user has their own saved queries, which you can export and share. A cost estimate shows what a query will read before you run it. Comparison mode puts two runs side by side with their metrics. The export wizard writes results in 22 formats, with optional gzip, zstd, zip, or tar.gz compression, and it runs in the background so a large extract does not block the browser.

SQL Tools also has an interactive flame-graph query profiler, a processors profile view, a per-second query metrics timeline, Schema Studio for guided table creation, and Qurioz, an AI assistant that turns plain-English questions into ClickHouse&reg; SQL.

**Custom Dashboards**: a chart builder with 10 or more chart types, configurable grid dashboards, and a chart browser. Every chart has an HTML control toolbar (zoom, save as PNG, and full screen). Add a parameter to a chart's SQL and it becomes a dashboard filter by itself. The filter is shared with every chart that uses the same name, so one control updates them all.

**Schema Tools**: a schema visualizer, data-skipping indexes, projection management, and index management.

**Logs**: crash, error, text, and session log viewers with calendar heatmaps and filtered search.

**OTel**: read the OpenTelemetry traces, logs and metrics that are already in ClickHouse&reg;, from the OpenTelemetry Collector exporter, SigNoz, ClickStack or the ClickHouse&reg; span log. Search spans and open a trace as a waterfall with its critical path, search logs and follow them live, chart metrics with percentiles, group exceptions, see a service map, and compare slow and fast spans. The Storage page shows what the OTel tables cost on disk, and the Setup page creates the tables and a collector config. CHOps never changes a table without your own ClickHouse&reg; user and a confirmation.

**Monitoring**: many system charts, a DVR-style playback mode to replay historical metrics frame by frame, and a memory allocator view.

**Custom Alerts**: SQL-based alert rules with threshold evaluation and a live firing-alert marquee. A rule keeps a separate state for each node. Notification channels send to email, Slack, Google Chat, Microsoft Teams, or PagerDuty.

**DB RBAC**: ClickHouse&reg; user and role management, grant visualization, and settings-profile editing.

**Backups**: BACKUP and RESTORE to S3-compatible, Google Cloud, or Azure Blob storage, backup discovery, and storage profile management.

**Control panel**: CHOps user management with four roles, system email settings, multi-cluster configuration, storage profiles, OTel sources, notification channels, trusted certificate authorities, runtime settings (App Config), application-data backup, and AI provider key management.

---

## Screenshots

A custom dashboard. Each chart is one SQL query:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/images/dashboard-full-dark.png">
  <img alt="A custom dashboard with line, donut, stacked bar, heatmap, bar, radar, KPI and gauge charts" src=".github/images/dashboard-full-light.png">
</picture>

<table>
<tr>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/login-dark.png"><img alt="Login" src=".github/images/login-light.png"></picture><br><b>Login</b></td>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/home-dark.png"><img alt="Home" src=".github/images/home-light.png"></picture><br><b>Home</b></td>
</tr>
<tr>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/cluster-overview-dark.png"><img alt="Cluster Overview" src=".github/images/cluster-overview-light.png"></picture><br><b>Cluster Overview</b></td>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/daily-summary-dark.png"><img alt="Daily Summary" src=".github/images/daily-summary-light.png"></picture><br><b>Daily Summary</b></td>
</tr>
<tr>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/queries-dark.png"><img alt="Queries" src=".github/images/queries-light.png"></picture><br><b>Queries</b></td>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/tables-and-parts-dark.png"><img alt="Tables and Parts" src=".github/images/tables-and-parts-light.png"></picture><br><b>Tables and Parts</b></td>
</tr>
<tr>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/otel-traces-dark.png"><img alt="OTel traces: rate, errors and duration of each service" src=".github/images/otel-traces-light.png"></picture><br><b>OTel Traces</b></td>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/otel-trace-dark.png"><img alt="A trace as a waterfall of its spans" src=".github/images/otel-trace-light.png"></picture><br><b>A trace as a waterfall</b></td>
</tr>
<tr>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/otel-logs-dark.png"><img alt="OTel logs with a histogram by severity" src=".github/images/otel-logs-light.png"></picture><br><b>OTel Logs</b></td>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/otel-service-map-dark.png"><img alt="The service map of the OTel traces" src=".github/images/otel-service-map-light.png"></picture><br><b>Service Map</b></td>
</tr>
<tr>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/replication-queue-dark.png"><img alt="Replication queue" src=".github/images/replication-queue-light.png"></picture><br><b>Replication queue</b></td>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/processors-profile-dark.png"><img alt="Processors Profile" src=".github/images/processors-profile-light.png"></picture><br><b>Processors Profile</b></td>
</tr>
<tr>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/memory-allocator-dark.png"><img alt="Memory Allocator" src=".github/images/memory-allocator-light.png"></picture><br><b>Memory Allocator</b></td>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/qurioz-dark.png"><img alt="Qurioz AI" src=".github/images/qurioz-light.png"></picture><br><b>Qurioz AI</b></td>
</tr>
<tr>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/rbac-overview-dark.png"><img alt="Database RBAC" src=".github/images/rbac-overview-light.png"></picture><br><b>Database RBAC</b></td>
<td width="50%" valign="top"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/images/new-alert-rule-dark.png"><img alt="New alert rule" src=".github/images/new-alert-rule-light.png"></picture><br><b>New alert rule</b></td>
</tr>
</table>

The pictures show the dark or the light theme, the same as your GitHub theme.

---

## Documentation

The same documentation is in the app: click the book icon in the top bar, or open `/docs/` on your CHOps server. It is also at [ch-ops.io/docs](https://ch-ops.io/docs). On GitHub, use these links:

**Getting started**

- [Overview](docs/getting-started/overview.md)
- [Installation](docs/getting-started/installation.md)
- [Configuration](docs/getting-started/configuration.md): all environment variables

**User guide**

| Section | Pages |
|---|---|
| Search | [Global Search](docs/guide/global-search.md) |
| Overview | [Cluster Overview](docs/guide/cluster-overview.md), [Daily Summary](docs/guide/daily-summary.md), [Queries](docs/guide/queries.md), [Tables and Parts](docs/guide/tables-and-parts.md), [Merges and Mutations](docs/guide/merges-mutations.md), [Queues](docs/guide/queues.md), [The Kubernetes Page](docs/guide/kubernetes-page.md), [DDL and Readonly Tables](docs/guide/ddl-readonly.md) |
| SQL Tools | [SQL Editor](docs/guide/sql-editor.md), [Query Comparison](docs/guide/query-comparison.md), [Query Profiler](docs/guide/query-profiler.md), [Processors Profile](docs/guide/processors-profile.md), [Query Metrics](docs/guide/query-metrics.md), [Schema Studio](docs/guide/schema-studio.md), [Qurioz](docs/guide/qurioz.md) |
| Custom Dashboards | [Custom Dashboards](docs/guide/dashboards.md), [Dashboard Filters](docs/guide/dashboard-filters.md) |
| Monitoring | [Monitoring Dashboards](docs/guide/monitoring.md), [Memory Allocator](docs/guide/memory-allocator.md) |
| Logs | [Logs](docs/guide/logs.md) |
| OTel | [OTel](docs/guide/otel.md) |
| Schema Tools | [Schema Visualizer](docs/guide/schema-visualizer.md), [Indexes and Projections](docs/guide/indexes.md) |
| Custom Alerts | [Alerting](docs/guide/alerting.md) |
| DB RBAC | [Database RBAC](docs/guide/rbac.md) |
| Backups | [Backups](docs/guide/backups.md) |
| Control panel | [Administration](docs/guide/admin.md), [Connecting a Kubernetes Cluster](docs/guide/kubernetes-connect.md), [Connecting a Cluster Managed by OCKO](docs/guide/kubernetes-ocko.md), [AI API Keys](docs/guide/ai-api-keys.md) |
| Editions | [CHOps Pro](docs/guide/chops-pro.md) |

**Deployment**

- [Production Deployment](docs/deployment/production.md): binary or source, systemd, Caddy, Docker
- [Run CHOps in Kubernetes](docs/deployment/kubernetes.md): StatefulSet with a persistent volume

**Development**

- [Contributing](docs/development/contributing.md)
- [Testing](docs/development/testing.md)
- [Database Migrations](docs/development/database-migrations.md)
- [Setting Up a Test Cluster](docs/development/test-cluster-setup.md)
- [Building a Standalone Binary](docs/development/binary-build.md)
- [OTel test lab](deploy/otel-e2e/README.md): a two-shard ClickHouse&reg; cluster, SigNoz, ClickStack and the OpenTelemetry Demo, to test the OTel pages

---

## Run CHOps

The fastest way to run CHOps is the Docker image, Docker Compose, or a prebuilt binary. You do not need Bun or a build step.

You need a ClickHouse&reg; server that you can reach over the network, along with its host name, its HTTP port (usually 8123), and its credentials. Tested on 26.3 LTS and 26.8 LTS. Older and newer versions should work, but they are not tested. Confirm the server is reachable:

```bash
curl http://your-clickhouse-host:8123/ping
# Should print: Ok.
```

CHOps needs an encryption secret and one super-admin account. The `ENCRYPTION_SECRET` must be 32 characters or more. Make one with `openssl rand -hex 32`.

### Run with Docker

```bash
# 1. Make an encryption secret.
export ENCRYPTION_SECRET=$(openssl rand -hex 32)

# 2. Start the container.
docker run -d --name chops -p 7720:7720 \
  -e ENCRYPTION_SECRET="$ENCRYPTION_SECRET" \
  -e SUPER_ADMIN_1=admin \
  -e SUPER_ADMIN_1_PASSWORD=change-this-password \
  -e SUPER_ADMIN_1_EMAIL=you@example.com \
  -v chops-data:/app/data \
  quantrailadmin1/ch-ops:latest
```

Then open `http://localhost:7720`. Log in with the super-admin user name and password that you set.

The image is also on GitHub Container Registry: `ghcr.io/quantrail-data/ch-ops:latest`.

### Run with Docker Compose

Make a file named `docker-compose.yml` with the content below. Change the encryption secret and the admin password first.

```yaml
services:
  chops:
    image: quantrailadmin1/ch-ops:latest
    container_name: chops
    restart: unless-stopped
    ports:
      - "7720:7720"
    environment:
      - ENCRYPTION_SECRET=replace-with-a-long-random-value
      - SUPER_ADMIN_1=admin
      - SUPER_ADMIN_1_PASSWORD=change-this-password
      - SUPER_ADMIN_1_EMAIL=you@example.com
    volumes:
      - chops-data:/app/data

volumes:
  chops-data:
```

Start it:

```bash
docker compose up -d
```

Then open `http://localhost:7720`. To stop CHOps, run `docker compose down`. Your data stays in the `chops-data` volume.

### Run a prebuilt binary

Prebuilt binaries for Linux, macOS, and Windows are on the [Releases page](https://github.com/Quantrail-Data/CH-Ops/releases). Download the file for your platform (`chops-linux-x64`, `chops-darwin-arm64`, or `chops-windows-x64.exe`). Then run it with the required variables:

```bash
chmod +x chops-linux-x64
SUPER_ADMIN_1=admin \
SUPER_ADMIN_1_PASSWORD=secret \
SUPER_ADMIN_1_EMAIL=you@example.com \
ENCRYPTION_SECRET=$(openssl rand -hex 32) \
./chops-linux-x64
```

At startup, the binary makes `data/chops.db` and `data/crypto.salt` in its working directory. Keep both files, because stored passwords need the salt file and the same `ENCRYPTION_SECRET`.

### Run in Kubernetes

The repository has example manifests: `configmap.yaml`, `statefulset.yaml`, `service.yaml`, and `ingress.yaml`. They run one CHOps pod with a persistent volume for the database and the encryption salt.

```bash
kubectl create namespace chops
kubectl create secret generic chops-secrets -n chops \
  --from-literal=ENCRYPTION_SECRET="$(openssl rand -hex 32)" \
  --from-literal=SUPER_ADMIN_1=admin \
  --from-literal=SUPER_ADMIN_1_PASSWORD='change-this-password' \
  --from-literal=SUPER_ADMIN_1_EMAIL=you@example.com
kubectl apply -n chops -f configmap.yaml -f statefulset.yaml -f service.yaml
kubectl port-forward -n chops svc/chops 7720:7720
```

Then open `http://localhost:7720`. Keep one replica only. For the storage class, HTTPS on an Ingress, upgrades, and backup and restore, see [Run CHOps in Kubernetes](docs/deployment/kubernetes.md).

### Required configuration

| Variable | Required | Purpose |
|----------|----------|---------|
| `ENCRYPTION_SECRET` | Yes | Derives the key that encrypts stored passwords and keys. Use 32 characters or more. Keep it, and do not change it later, or stored ClickHouse&reg; passwords become unreadable. |
| `SUPER_ADMIN_1` | Yes | The first admin user name. |
| `SUPER_ADMIN_1_PASSWORD` | Yes | The first admin password. Change it. |
| `SUPER_ADMIN_1_EMAIL` | Yes | The first admin email. |

Everything else is optional. The docs list all variables: https://ch-ops.io/docs/getting-started/configuration

CHOps sends account emails (setup links and password reset codes) through the system email server. A super admin sets it in **Control panel > User Management > System Email**. Set `FRONTEND_LINK` to the address that users open, so that setup links point to the right place.

### Update to a new version

With Docker:

```bash
docker pull quantrailadmin1/ch-ops:latest
docker rm -f chops
# Then run the "docker run" command again.
```

With Docker Compose:

```bash
# 1. Change the image tag in docker-compose.yml.
# 2. Pull and restart:
docker compose pull
docker compose up -d
```

The `chops-data` volume keeps your settings across an update.

---

## Build from source

Build from source only if you want to change the code, or make your own image or binary.

### Before you begin

You need two things.

**1. Bun 1.4.4**, the JavaScript runtime CHOps is built on. We test CHOps with this version. Install it:

```bash
curl -fsSL https://bun.com/install | bash -s "bun-v1.4.4"
```

Close and reopen your terminal. Then check the version:

```bash
bun --version
```

**2. A ClickHouse&reg; server** you can reach, as described in [Run CHOps](#run-chops).

### Install

**1. Get the code:**

```bash
git clone https://github.com/Quantrail-Data/CH-Ops.git
cd CH-Ops
```

**2. Install dependencies:**

```bash
bun install
```

**3. Make your configuration file.** CHOps reads its settings from a file named `.env`. Copy the example:

```bash
cp .env.example .env
```

**4. Edit `.env`.** Only four values are required to start. Set them:

```env
SUPER_ADMIN_1=admin
SUPER_ADMIN_1_PASSWORD=your_secure_password_here
SUPER_ADMIN_1_EMAIL=you@example.com
ENCRYPTION_SECRET=paste_a_random_string_here
```

Make the encryption secret with `openssl rand -hex 32`. It must be 32 characters or more. Keep it private and do not change it later, or stored ClickHouse&reg; passwords become unreadable.

**5. Optional: run the database migration** to make CHOps's internal SQLite tables. The server also runs it at each start.

```bash
bun run db:migrate
```

You should see "Database migration complete." The migration makes `data/chops.db`.

### Start in development

Development mode reloads on code changes:

```bash
bun run dev
```

This starts the backend API on port 7720 and the Vite frontend dev server on port 7721. Open `http://localhost:7721`.

### Start in production

```bash
bun run build
bun src/backend/server.js
```

Open `http://localhost:7720`.

### Build your own Docker image

The repository has a `Dockerfile` and a `docker-compose.yml` for a local build. The build itself does not need a `.env` file, but the repository compose reads run-time settings from `.env` through `env_file`, so make a `.env` with the four required variables first.

Build and run with Compose:

```bash
docker compose up -d --build
```

Run the same command to rebuild after you pull new code, and `docker compose down` to stop. Your data stays in the `chops-data` volume.

Or build and run by hand:

```bash
# Build the image.
docker build -t chops:latest .

# Run it (mount a volume so the data survives).
docker run -d --name chops -p 7720:7720 \
  --env-file .env \
  -v chops-data:/app/data \
  chops:latest
```

Open `http://localhost:7720`. A `VITE_*` change needs a rebuild, because the build compiles those values into the frontend. Everything else takes effect on the next restart.

### Build a standalone binary

CHOps compiles into a single executable with no runtime dependencies on the target machine.

```bash
# Build for your current platform
bun run build:binary

# Cross-compile for a specific platform
bun run build:binary:linux      # produces chops-linux-x64
bun run build:binary:mac        # produces chops-darwin-arm64
bun run build:binary:windows    # produces chops-windows-x64.exe
```

During the build, `vite build` compiles the React frontend into `dist/`, `bun run embed` writes `dist/` and `docs/` into `src/backend/embeddedAssets.js`, and `bun build --compile` bundles the backend, all dependencies, and the embedded files into one binary. Run the binary with the same variables shown in [Run a prebuilt binary](#run-a-prebuilt-binary).

---

## Logging In

Open CHOps in your browser. Sign in with the `SUPER_ADMIN_1` user name and password. You land on the Home page.

---

## Connecting to ClickHouse®

After you log in, CHOps does not yet know where your ClickHouse&reg; server is. Point it there:

1. Go to **Control panel > Cluster Management**.
2. On the **Direct connection** tab, click **New Cluster**. Type a cluster name.
3. Click **Add Node**. Fill in the node name (a unique friendly label), host or IP, port (usually 8123, the HTTP port, not the native 9000), user, and password. Check **HTTPS** if your server uses TLS.
4. Click the test button (plug icon) next to the node. On success you see the ClickHouse&reg; version and uptime.
5. Click **Create Cluster**.

The navigation bar updates at once with no re-login. You can configure up to 3 clusters, with a combined maximum of 18 nodes. Switch between them from the dropdown in the top bar.

### ClickHouse® Running in Kubernetes

If your ClickHouse&reg; runs in Kubernetes under an operator, use the **Kubernetes** tab instead of entering hosts by hand. CHOps reads the host list from the installation and keeps it current as the cluster scales.

CHOps supports both ClickHouse&reg; Kubernetes operators:

| Operator | Abbreviation | CRD group | Status |
|---|---|---|---|
| Altinity® Kubernetes Operator for ClickHouse® | AKOC | `clickhouse.altinity.com` | Supported |
| Official ClickHouse® Kubernetes Operator | OCKO | `clickhouse.com` | Early access |

OCKO support is new. The two operators describe a cluster differently, so CHOps handles each on its own terms rather than treating them as interchangeable. The Kubernetes screens look and behave the same whichever one you run.

OCKO is early access because its custom resources are at `v1alpha1`. By Kubernetes convention, that means the schema may change with no deprecation cycle. CHOps discovers the served API version instead of hardcoding it, so a version promotion needs no change, but a renamed field would.

CHOps runs outside your Kubernetes cluster and makes two separate connections: one to the Kubernetes API to read the shape of the cluster, and one to ClickHouse&reg; to run queries. The second connection needs an address that is reachable from outside the cluster, because internal Kubernetes addresses do not resolve from there. That is the step people miss.

`scripts/chops-k8s-setup.sh` makes a read-only service account for both operators and prints the three values the wizard asks for: the API address, the CA certificate, and the token. The account can read nodes and pod metrics when the cluster allows it. Add `-o <namespace>` to give read access to the operator pod and its logs in that namespace.

Full instructions:

- [Connecting a Kubernetes Cluster](docs/guide/kubernetes-connect.md) for AKOC
- [Connecting a Cluster Managed by OCKO](docs/guide/kubernetes-ocko.md)
- [The Kubernetes Page](docs/guide/kubernetes-page.md) for the eleven insight screens

Kubernetes support is on by default. Set `app_setting['k8s.enabled']` to `false` to hide the tab.

Managed services such as ClickHouse&reg; Cloud and hosted Altinity.Cloud&reg; do not use this path, because they expose a database endpoint and no Kubernetes API. Add them under **Direct connection**, which gives everything except the Kubernetes screens.

### Setting Up a Dedicated ClickHouse® User
 
For production, do not connect CHOps as the ClickHouse® `default` user. Make a dedicated user and a role. Grant the role only the privileges CHOps needs.
 
Run this in your ClickHouse® client. Replace the password.
 
```sql
CREATE ROLE IF NOT EXISTS chops_admin;
 
GRANT SELECT ON *.* TO chops_admin;
GRANT SHOW ON *.* TO chops_admin;
GRANT KILL QUERY ON *.* TO chops_admin;
GRANT INTROSPECTION ON *.* TO chops_admin;
GRANT BACKUP ON *.* TO chops_admin;
GRANT ACCESS MANAGEMENT ON *.* TO chops_admin;
GRANT ALTER INDEX ON *.* TO chops_admin;
GRANT ALTER PROJECTION ON *.* TO chops_admin;
 
CREATE USER IF NOT EXISTS chops IDENTIFIED BY 'your_secure_password';
GRANT chops_admin TO chops;
SET DEFAULT ROLE ALL TO chops;
ALTER USER chops SETTINGS allow_introspection_functions = 1;
 
SHOW GRANTS FOR chops;
```

The same script ships as [`clickhouse-user-setup.sql`](clickhouse-user-setup.sql) in the project root.

---

## User Roles

CHOps has four application roles. They are separate from ClickHouse&reg;'s own users.

| Role | Capabilities |
| --- | --- |
| **Super Admin** | Full access. Can be seeded from `.env` for first-time setup or recovery, or created in the UI. Maximum of 3. |
| **Admin** | Day-to-day administration: clusters, storage profiles, alert rules and channels, trusted CAs, App Config, AI API keys, and editor and readonly users. UI-created only. Cannot open System Email or App Data Backup, and cannot change or delete super admins or other admins. |
| **Editor** | All sections except user and cluster management. Can create and arrange dashboards and use the SQL editor. The Chart Builder page is for admins. Cannot manage alerts, backups, indexes, projections, or users. |
| **Readonly** | View-only across overview, dashboards, logs, and monitoring. Can run read-only queries in the SQL editor and sees the alert marquee, but cannot open Alert Rules. Cannot create, edit, or delete anything. |

Role changes follow a strict order. Super admins can change admins, editors, and readonly users. Admins can change editors and readonly users. Nobody can change a super admin's role.

---

## Security

CHOps ships with several hardening measures. Here is what each does and why it matters.

**Password hashing (Argon2id)**: CHOps hashes account passwords with Argon2id before storage. Argon2id is a memory-hard algorithm and the current industry recommendation. Even with the SQLite file in hand, an attacker cannot reverse the hash. CHOps upgrades older SHA-256 hashes when each user next logs in.

**Encrypted credentials**: CHOps encrypts ClickHouse&reg; connection passwords, the system email password, notification channel secrets, storage profile keys, and AI provider keys with AES-256-GCM before it writes them to SQLite. The key comes from `ENCRYPTION_SECRET` and `data/crypto.salt`, so the database file alone is not enough to read them. At each start, CHOps encrypts any secret that is still in plain text.

**Login protection**: After 5 failed attempts for the same user name within 15 minutes, CHOps locks that account for a time. An admin can change both values in **Control panel > App Config**. Error messages stay vague ("Invalid credentials.") so an attacker cannot find valid user names.

**Session tokens**: Sessions use JWTs that expire after 2 hours by default, and an admin can change the session length in **Control panel > App Config**. CHOps makes its own signing keys, changes them every day, and stores them encrypted in its database. Each token carries a unique revocable ID. CHOps reads the account again on every request, so if you delete a user, their session ends at once, and a role change takes effect on the next request. A password reset, a new setup link, a forgotten-password reset, and a change of your own password end all sessions of that user. When you change your own password, this includes the session you used, so you sign in again. CHOps holds revocations in memory, so a server restart clears the list.

**Disabling `.env` login**: By default, the `.env` super admin credentials work as a permanent login fallback. This is convenient for setup, but it acts as a backdoor. To close it after setup, set `DISABLE_ENV_LOGIN=true`. The `.env` credentials then seed the initial migration only.

**Password reset by an admin**: CHOps removes the old password and makes a one-time setup link that is valid for 30 minutes. The admin sees the link and can send it to the user, and if the system email is set, the user also gets the link by email. CHOps never puts a password in an email. The user can also ask for a reset code on the login page, but that needs the system email.

**HTTP security headers**: Every response carries a Content Security Policy, Strict Transport Security, clickjacking protection, and MIME-sniffing prevention.

**Request size limits**: CHOps caps SQL sent to `/api/query` and `/api/export` at 512KB, and other endpoints allow up to 2MB.

**One instance per database**: Run only one CHOps process for one database. CHOps keeps reset codes, login failure counts, rate limits, and the alert scheduler in the memory of its process. Two instances on one database give wrong limits and duplicate alerts.

**Reverse proxy**: Rate limiting is per client IP. Each limit counts only its own requests. Two limits count per CHOps user instead: connect attempts (10 a minute, shared by all the connect and connection-test routes) and AI SQL generation (60 a minute). Behind a proxy (such as Caddy or a Kubernetes Ingress), set `TRUST_PROXY` to the number of proxies in front of CHOps, or every client shares one bucket. Leave it unset when CHOps is exposed directly, so `X-Forwarded-For` cannot be spoofed.

---

## Running Tests

The tests need no ClickHouse&reg; server and no other service.

```bash
bun run test            # backend, then frontend
bun run test:coverage   # the same, with coverage
bun run lint
```

[Testing](docs/development/testing.md) tells you about each test folder and the CI workflow.

---

## Backing Up CHOps's Database

CHOps uses SQLite in WAL (Write-Ahead Logging) mode. Do not copy `chops.db` while the server runs, because the WAL file may hold data not yet flushed to the main file. Use the built-in command instead, which is safe while the server runs:

```bash
bun run db:backup
```

This writes two files to `data/backups/`: a database copy made with SQLite's `VACUUM INTO` (`chops-<timestamp>.db`), and a copy of the encryption salt (`chops-<timestamp>.salt`). To restore, stop the server. Replace `data/chops.db` with the database copy and delete any `-wal` and `-shm` files. Replace `data/crypto.salt` with the salt copy. Start the server with the same `ENCRYPTION_SECRET`.

---

## Deploying to Production

- [Production Deployment](docs/deployment/production.md): run the binary as a systemd service behind [Caddy](https://caddyserver.com) for automatic HTTPS, with security hardening, IP allowlisting, and automated backups.
- [Run CHOps in Kubernetes](docs/deployment/kubernetes.md): a StatefulSet with a persistent volume, an Ingress with HTTPS, upgrades, and backup and restore.

---

## Troubleshooting

**Cannot connect to ClickHouse&reg;**: In Control panel > Cluster Management, verify host, port, user, and password. Then test the node again. Make sure the HTTP port (8123) is open, not the native protocol port (9000).

**"Frontend not built" error**: Run `bun run build` before you start the server.

**"Invalid credentials" on login**: Recheck `.env`. The user name and password are case-sensitive.

**Backup listing shows "Unable to connect"**: Verify the S3 endpoint and credentials in Storage Profiles. The error message separates authentication, connectivity, and bucket problems.

**Empty monitoring charts**: Click "Load Charts" after you select a time range. Charts load only for the active tab. If charts fail instead of staying empty, check the grants of the `chops` user (see [Setting Up a Dedicated ClickHouse User](#setting-up-a-dedicated-clickhouse-user)).

**Read-only queries fail with "Cannot modify ... setting in readonly mode" (code 164)**: CHOps sends `readonly=1` with a result-size ceiling on read-only requests. If the ClickHouse user's own profile already pins `readonly` to 1 or 2, the two collide. Run `bun run check:readonly -- --host <host> --user <user> --password <pw>` to confirm and get the exact fix.

**DDL cards show zeros**: This is normal on single-node setups with no distributed DDL queue.

**Port already in use**: Set a different port in `.env` with `PORT=7730`.

**Binary crashes on startup**: Make sure `SUPER_ADMIN_1`, `SUPER_ADMIN_1_PASSWORD`, `SUPER_ADMIN_1_EMAIL`, and `ENCRYPTION_SECRET` are set. The binary needs them, just like the dev server.

**Container starts then restarts in a loop**: Check `docker logs chops`. CHOps exits on startup if `SUPER_ADMIN_1_EMAIL` is missing or `ENCRYPTION_SECRET` is shorter than 32 characters, and the message names the value that is wrong.

**Password reset emails never arrive**: A super admin must set the email server in **Control panel > User Management > System Email**. Use **Send test email** there to check it. Without it, CHOps cannot send the reset code.

---

## Contributing

Pull requests are open. Bug reports and feature requests are always welcome.

- **Code.** Fork the repository, make your change, and open a pull request. Your first pull request asks you to sign our [Contributor License Agreement](CLA.md), a one-time step that takes a single comment. You keep the copyright, and the CLA lets us ship your work in the open core and in the commercial Pro edition.
- **Bug reports.** Open an issue with your CHOps version (in the user menu at the top right, or in `version.json`), your ClickHouse&reg; database version, and clear steps to reproduce.
- **Feature requests.** Open an issue that describes the problem you want solved. Tell us the use case, not just the proposed solution, so we can find the best fit.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full guide, and [SECURITY.md](SECURITY.md) to report vulnerabilities privately.

If you have read this far and like what you see, please star the repository. It helps.

---

## Acknowledgements

We use AI tools in our workflow, the way most engineering teams now do. The design, the architecture, and the hard parts (security, access control, correctness) are the work of the Quantrail team, and we own every line we ship. CHOps has an automated test suite across the backend and frontend, and we test and harden each release. It is actively maintained and built for the long run.

Found a bug or want a feature? Open an issue, and we will take a look. We want CHOps to work for your setup.

---

## Trademarks

ClickHouse® is a registered trademark of ClickHouse, Inc. Altinity® is a registered trademark of Altinity, Inc. Aiven is a trademark of Aiven Ltd. All uses of these marks in this document refer to the respective products and are used solely for identification and descriptive purposes under nominative fair use. CHOps is an independent open-source project and is not affiliated with, endorsed by, sponsored by, or otherwise associated with ClickHouse, Inc., Altinity, Inc., Aiven Ltd., or any other trademark holder mentioned. Any other product names, logos, and brands referenced are the property of their respective owners and are used for identification purposes only.

---

## License

CHOps follows an **open-core model**. The core (Community) edition is open source. Pro is commercial only.

| Edition | License | What it includes |
| --------------- | --------------------------- | ---------------- |
| **Community (core)** | **Apache License 2.0** | The core dashboard: SQL editor, query profiling, monitoring, schema tools, logs, RBAC viewing, custom dashboards, and more. |
| **Pro** | **Commercial only** | Operational features on top of the core: Scheduled Archival, scheduled backups with retention, Remote Admin through a sidecar, an Audit Log of actions in CHOps, sign-ins and refused access (not of SQL), SSO with OpenID Connect, and scheduled email reports that send the result of a SQL query. |

**Community (core) uses the Apache License 2.0.** You can use, study, change, and redistribute it, also in commercial and closed-source products. Keep the license and the copyright notices. The full terms are in [`LICENSE`](LICENSE).

**Pro is commercial only.** The Pro features are not part of this repository and do not use the Apache License 2.0. We distribute them separately under a commercial license.

For Pro, visit [ch-ops.io](https://ch-ops.io) or contact Quantrail&trade; Data.

### Copyright

Copyright &copy; 2026 Quantrail&trade; Data Private Limited.

Licensed under the Apache License, Version 2.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at [https://www.apache.org/licenses/LICENSE-2.0](https://www.apache.org/licenses/LICENSE-2.0).

Unless required by applicable law or agreed to in writing, software distributed under the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied. See the License for the specific language governing permissions and limitations under the License.

---

<div align="center" >

**[ch-ops.io](https://ch-ops.io)**

Copyright &copy; 2026 Quantrail&trade; Data Private Limited.

</div>