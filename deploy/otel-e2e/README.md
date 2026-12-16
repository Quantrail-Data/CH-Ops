# CHOps OTel test lab

This folder starts a full test lab for the OTel pages of CHOps. All data in the
lab is real: a real shop application makes it, and real OpenTelemetry
Collectors send it. The same data goes to three backends, and CHOps reads all
three:

1. **The lab ClickHouse cluster:** 2 shards and 1 ClickHouse Keeper. The
   OpenTelemetry Collector writes to it with the ClickHouse exporter. CHOps
   creates its tables.
2. **SigNoz:** a real SigNoz install, with its own ClickHouse.
3. **ClickStack:** a real ClickStack install, with its own ClickHouse.

The data comes from the **OpenTelemetry Demo**, an online shop with more than
15 small services in many programming languages. A load generator uses the
shop all the time, like real customers.

This file tells you how to start, check and stop the lab. It does not have
test cases. For the basics of OpenTelemetry, SigNoz and ClickStack, read the
introduction document that came with the test cases first.

## 1. How the data flows

```
  OpenTelemetry Demo (the shop, 15+ services)
          |
          |  OTLP
          v
  otel-collector (the collector of the demo)
          |
          |  OTLP
          v
  otel-router (the collector of this lab) -----------------+------------------+
          |                                                |                  |
          |  ClickHouse exporter                           |  OTLP            |  OTLP
          v                                                v                  v
  Lab ClickHouse cluster (ch1, ch2)               SigNoz (port 8080)   ClickStack (port 8081)
  database "otel"                                 its own ClickHouse   its own ClickHouse
          ^                                                ^                  ^
          |                                                |                  |
          +------------------- CHOps (port 7720) reads all three ---------------+
```

The router also:

- scrapes Prometheus metrics from node-exporter and from the two lab
  ClickHouse servers,
- makes metrics from the spans, with the duration as an exponential histogram
  (the names start with `chops.span.metrics`),
- gets spans with exception events and span links from a small program
  called `exceptions`.

## 2. What you need

- **A computer with at least 16 GB of memory for Docker.** 24 GB is better.
  The shop alone needs about 4 GB, SigNoz about 4 GB, ClickStack about 2 GB, and
  the lab cluster about 2 GB.
- **40 GB of free disk space.** The first start downloads about 10 GB of
  images.
- **Linux, or macOS with Docker Desktop.** On Windows, use WSL 2 with Docker
  Engine inside WSL.
- **Docker Engine 24 or newer, and Docker Compose 2.24.4 or newer.** Check with
  `docker version` and `docker compose version`.
- **git** and **curl**.
- **Internet access** to Docker Hub, ghcr.io, github.com and signoz.io.
- **These ports must be free on your computer:**

| Port | Used by |
| --- | --- |
| 7720 | CHOps |
| 8080 | SigNoz UI |
| 4317, 4318 | SigNoz OTLP |
| 8081 | ClickStack UI |
| 8090 | The shop of the OpenTelemetry Demo |
| 10000 | The proxy admin page of the demo |
| 18123 | ClickHouse HTTP of the lab server ch1 |
| 14317, 14318 | OTLP of the lab router, for your own applications |

## 3. The addresses

After the lab starts, open these in your browser:

| Address | What it is |
| --- | --- |
| http://localhost:7720 | CHOps |
| http://localhost:8080 | SigNoz |
| http://localhost:8081 | ClickStack |
| http://localhost:8090 | The shop |
| http://localhost:8090/feature | The feature flags of the shop: switch problems on and off |
| http://localhost:8090/loadgen/ | The load generator of the shop |

## 4. Users and passwords

The file `.env` has all passwords of the lab. You make it in step 2.

The lab ClickHouse cluster has these users:

| User | What it can do | Use it for |
| --- | --- | --- |
| admin | Everything | The OTel Setup page and Change table in CHOps |
| chops | Read only | The lab cluster in CHOps |
| otel | Insert and read in the database `otel` | The router writes with it |
| limited | Read only | To check that CHOps says which grants are missing |
| default | Everything, inside the lab only | The health check of ch1 and ch2. Do not use it in CHOps. |

The ClickHouse of SigNoz and the ClickHouse of ClickStack have the user
`default` with no password. They are open only inside Docker.

## 5. Step 1: Start SigNoz

SigNoz has its own installer, called Foundry. Do this in a new, empty folder,
not in this folder.

1. Install the Foundry tool:

   ```bash
   curl -fsSL https://signoz.io/foundry.sh | bash
   ```

2. Make a file called `casting.yaml` with this text:

   ```yaml
   apiVersion: v1alpha1
   kind: Installation
   metadata:
     name: signoz
   spec:
     deployment:
       flavor: compose
       mode: docker
   ```

3. Start SigNoz:

   ```bash
   foundryctl cast -f casting.yaml
   ```

4. Wait 2 to 3 minutes. Open http://localhost:8080. You must see the SigNoz
   page. Create the first SigNoz user when SigNoz asks for it.
5. Check that the Docker network of SigNoz exists:

   ```bash
   docker network ls | grep signoz-network
   ```

   The lab joins this network in the next step. If the name is different,
   report it: the lab needs `signoz-network`.

## 6. Step 2: Start the lab, part 1

1. Open a terminal in this folder (`deploy/otel-e2e` in the CHOps repository).
2. Make your settings file and change the passwords in it:

   ```bash
   cp .env.example .env
   ```

   Open `.env` in a text editor. Change every value that starts with
   `change-me` and the CHOps admin password.
3. Start part 1. The first start builds CHOps from this repository, so it can
   take 10 minutes:

   ```bash
   docker compose up -d --build
   ```

4. Check the containers:

   ```bash
   docker compose ps
   ```

   You must see `keeper`, `ch1`, `ch2`, `clickstack`, `chops-lab` and
   `node-exporter` with the state "running". `ch1` and `ch2` must also show
   "healthy" after about 1 minute.
5. Check the lab cluster. Put the admin password from `.env` in place of
   `ADMIN_PASSWORD`:

   ```bash
   docker compose exec ch1 clickhouse-client --user admin --password 'ADMIN_PASSWORD' \
     --query "SELECT cluster, shard_num, host_name FROM system.clusters WHERE cluster = 'otel_cluster'"
   ```

   You must see 2 rows: shard 1 on ch1, shard 2 on ch2.
6. Write down the versions of the images. Put them in the test report, so
   that a result can be repeated:

   ```bash
   docker compose images
   ```

   ClickStack uses the tag `latest`, and SigNoz installs its newest release.
   Their versions can change between two starts of the lab.

## 7. Step 3: Set up ClickStack

1. Open http://localhost:8081.
2. ClickStack asks you to create an account. Create one. This account is only
   inside the lab.
3. ClickStack now waits for data. The data comes in step 7.

The lab gives ClickStack an ingestion key, `CLICKSTACK_API_KEY` from `.env`.
The router sends this key with all data, so you do not need to copy a key from
the ClickStack settings.

## 8. Step 4: Connect CHOps to the three backends

1. Open http://localhost:7720. Log in with `CHOPS_ADMIN` and
   `CHOPS_ADMIN_PASSWORD` from `.env`. If CHOps asks you to change the
   password, do it.
2. Go to **Control panel > Cluster Management**. Add three clusters. For each
   node, click the plug icon to test the connection before you save.

   | Cluster Name | Node name | Host | Port | User | Password |
   | --- | --- | --- | --- | --- | --- |
   | lab | ch1 | ch1 | 8123 | chops | the chops password from `.env` |
   | lab | ch2 | ch2 | 8123 | chops | the chops password from `.env` |
   | signoz | signoz | signoz-telemetrystore-clickhouse-0-0 | 8123 | default | (empty) |
   | clickstack | clickstack | clickstack | 8123 | default | (empty) |

   Use these host names exactly. CHOps runs inside Docker, so `localhost` does
   not work here. CHOps allows at most 3 clusters, so the lab uses all three.

## 9. Step 5: Create the OTel tables in the lab cluster

1. At the top of CHOps, choose the cluster **lab**.
2. Go to **OTel > Setup**.
3. At the top, type the ClickHouse user `admin` and its password from `.env`,
   and click **Connect**.
4. In **1. Create the OTel tables**:
   - Database: `otel`
   - ClickHouse cluster: `otel_cluster`
   - Keep all three signals. Keep the table names.
5. Click **Show the SQL**. Read the statements.
6. Tick **I read the SQL. Run it.** and click **Create tables**. You must see a
   green message that starts with "Done".

The router writes to these tables. If you skip this step, the router cannot
write to the lab cluster.

## 10. Step 6: Start the OpenTelemetry Demo

1. In this folder, get the demo. The script downloads the release 3.1.0 into
   the folder `opentelemetry-demo` and copies the lab settings into it:

   ```bash
   scripts/get-demo.sh
   ```

2. Start the demo. The first start downloads about 5 GB:

   ```bash
   scripts/demo.sh up
   ```

3. Check it:

   ```bash
   scripts/demo.sh ps
   ```

   All services must be "running". Some take 1 to 2 minutes.
4. Open http://localhost:8090. You must see the shop "OpenTelemetry Demo
   Astronomy Shop".

The lab settings make three changes to the demo:

- The collector of the demo sends all data to the lab router.
- The demo does not start its own Jaeger, Grafana, Prometheus and OpenSearch.
  The lab backends replace them, and the lab uses less memory.
- The shop opens on port 8090, because SigNoz uses port 8080.

## 11. Step 7: Start the lab, part 2

1. Back in this folder, start the router and the exceptions program:

   ```bash
   docker compose --profile data up -d
   ```

2. Check that the router runs and has no errors:

   ```bash
   docker compose logs otel-router --tail 30
   ```

   A few "connection refused" lines in the first minute are normal. Lines that
   repeat after 2 minutes are a problem.

## 12. Step 8: Check that data arrives

Wait 3 minutes, then check each backend:

1. **SigNoz:** open http://localhost:8080 and go to **Services**. You must see
   services like `frontend`, `cart`, `checkout` and `payment`.
2. **ClickStack:** open http://localhost:8081 and open the search. You must see
   traces and logs.
3. **Lab cluster:** in CHOps, go to **OTel > Setup**, keep database `otel`,
   and in **3. Check data** click **Check**. Traces, logs and the metric
   tables must show new rows. Some metric tables can take some minutes.

## 13. Step 9: Add the OTel sources in CHOps

Add one source for each backend. Before each, choose its cluster at the top of
CHOps. Then go to **Control panel > OTel Sources** and click **Add source**.

| Cluster | Type | Database | Tables | How to read the tables | Name |
| --- | --- | --- | --- | --- | --- |
| lab | OpenTelemetry Collector exporter | `otel` | The tables without `_local` in the name | Read the table directly | `lab exporter` |
| signoz | SigNoz | CHOps fills them in | CHOps fills them in | Read the table directly | `signoz` |
| clickstack | OpenTelemetry Collector exporter | `default` | `otel_traces`, `otel_logs` and the `otel_metrics_` tables | Read the table directly | `clickstack` |
| lab | ClickHouse span log | `system` | `opentelemetry_span_log` | Read each shard with cluster(), cluster `otel_cluster` | `lab span log` |

Each ClickHouse server keeps its own `system.opentelemetry_span_log`. With
cluster(), CHOps reads it on both servers, so the trace of a query shows the
steps of ch1 and ch2.

For each table, CHOps must show no missing columns. Then click **Add source**.

The lab is now ready for the test cases.

## 14. Make problems on purpose

The shop has feature flags that cause problems. Open
http://localhost:8090/feature, choose a flag, set a value and save. The problem
starts within one minute. Set the flag back to `off` to stop it.

Useful flags for the tests:

| Flag | What it does |
| --- | --- |
| `paymentFailure` | The payment service fails for a part of the charges (for example 50%). Errors and exceptions. |
| `paymentUnreachable` | The payment service cannot be reached. |
| `cartFailure` | The cart service fails for a part of the requests. |
| `adFailure` | The ad service fails. |
| `productCatalogFailure` | The product catalog fails for one product. |
| `imageSlowLoad` | Images load slowly (5 or 10 seconds). |
| `intlShippingSlowdown` | International shipping is slow. Good for "Compare slow and fast spans". |
| `kafkaQueueProblems` | The Kafka consumer is slow. |
| `loadGeneratorFloodHomepage` | Many more requests to the home page. Good for rate charts and alerts. |
| `emailMemoryLeak` | The email service uses more and more memory. |

## 15. Stop, start again, clean up

Stop everything and keep the data:

```bash
docker compose --profile data stop
scripts/demo.sh down
```

Stop SigNoz in its folder:

```bash
cd pours/deployment && docker compose stop
```

Start again later, in this order: SigNoz, the lab part 1
(`docker compose up -d`), the demo (`scripts/demo.sh up`), the lab part 2
(`docker compose --profile data up -d`).

Remove the lab with all its data:

```bash
docker compose --profile data down -v
scripts/demo.sh down
```

To remove SigNoz with its data, go to its folder and run
`cd pours/deployment && docker compose down -v`.

## 16. When something does not work

| Problem | What to do |
| --- | --- |
| `docker compose up` says that network `signoz-network` is not found | Start SigNoz first (step 1). |
| `docker compose --profile data up` says that network `opentelemetry-demo` is not found | Start the demo first (step 6). |
| `scripts/demo.sh up` says that port 8080 is in use, or does not know `!override` | Update Docker Compose to 2.24.4 or newer, and run `scripts/get-demo.sh` again to copy the lab settings. |
| An image cannot be downloaded | Check the internet access to Docker Hub and ghcr.io. If a version does not exist, change it in `.env`, for example `CH_VERSION` to an exact version such as `26.8.2.1`. |
| ch1 or ch2 is not healthy | Run `docker compose logs ch1`. Check that `keeper` runs. The health check logs in as `default` with `CH_DEFAULT_PASSWORD`. If you changed that password after the first start, run `docker compose up -d ch1 ch2`. |
| ON CLUSTER statements wait and then fail | Keeper does not run, or ch2 is down. Run `docker compose ps` and `docker compose logs keeper`. |
| The router log says "table does not exist" | Do step 5, then run `docker compose --profile data restart otel-router`. |
| The router log says "authentication failed" for ClickHouse | The otel password in `.env` changed after the first start. Run `docker compose up -d ch1 ch2 otel-router`. |
| ClickStack gets no data | Check that you created the ClickStack account (step 3), then run `docker compose --profile data restart otel-router`. |
| SigNoz gets no data | Run `docker ps | grep signoz-ingester`. The router sends to the SigNoz container with this name. |
| The plug icon in Cluster Management fails | Use the host names of step 4 exactly, not `localhost`. |
| The plug icon says `ECONNREFUSED` for ch1 or ch2 | ClickHouse listens only on 127.0.0.1. Check that `clickhouse/config.d/network.xml` exists, then run `docker compose up -d --force-recreate ch1 ch2`. |
| The plug icon says `REQUIRED_PASSWORD` for clickstack | The ClickStack image lets `default` log in only from its own container. Check that `clickstack/users.d/zz-allow-lab-network.xml` exists, then run `docker compose up -d --force-recreate clickstack`. |
| SigNoz shows no metrics, but traces and logs | Wait a few minutes after the first start of the router. Then check in the SigNoz ClickHouse: `SELECT metric_name, count() FROM signoz_metrics.distributed_samples_v4 WHERE metric_name LIKE 'chops.%' GROUP BY 1`. Compare in CHOps only when this query gives rows. |
| The shop is slow or containers stop | Docker has too little memory. Give Docker more memory, or stop SigNoz while you test only the lab cluster. |

Report a problem of the lab itself (not of CHOps) with the command, the full
error message and the output of `docker compose ps`.

## 17. What was checked

A test team ran the lab from start to end. The two problems that it found in
the lab (the listen address of ClickHouse and the ClickStack user) are fixed.
These parts were checked:

- The lab Compose file passes `docker compose config`.
- The lab mounts `clickhouse/config.d` over the folder of the image, which hides
  the network settings of the image. `clickhouse/config.d/network.xml` sets
  them again, so ClickHouse listens on all addresses.
- ClickStack lets the user `default` log in only from its own container.
  `clickstack/users.d/zz-allow-lab-network.xml` also allows the private
  networks of Docker, so CHOps can connect.
- The ClickHouse servers start with `CLICKHOUSE_SKIP_USER_SETUP=1`, because
  the users come from `clickhouse/users.d`. Without it, the start script of the
  image tries to write a file for the user `default` into that read-only folder.
- The demo Compose files with the lab settings pass `docker compose config`,
  and the shop port moves to 8090.
- The YAML and XML files are valid.
- The router options were checked against the source code of the
  OpenTelemetry Collector v0.166.0.
- The SigNoz names (network, containers, ClickHouse user) were checked against
  the source code of the SigNoz installer (Foundry).
- The ClickStack names (database, ClickHouse user, ingestion key) were checked
  against the source code of ClickStack.

The first start is the real test of the lab.
