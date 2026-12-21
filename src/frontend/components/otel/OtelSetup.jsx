// SPDX-License-Identifier: Apache-2.0
// OtelSetup.jsx - the OTel Setup page. Editors and admins can create the OTel
// tables of the ClickHouse exporter, get a collector config for them, and
// check that data arrives. The tables are created as the person's own
// ClickHouse user, and the page shows every statement before it runs.

import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Icon from "../common/Icon.jsx";
import { Button, FormField, Input, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { useAuth, useConnection } from "../../App.jsx";
import { useToast } from "../layout/Toast.jsx";
import WritePlan, { RunResult } from "./WritePlan.jsx";
import WriteUser from "./WriteUser.jsx";
import "./otel.css";
import DataTable from "../layout/DataTable.jsx";

const SIGNALS = [
  ["traces", "Traces", "otel_traces", 7],
  ["logs", "Logs", "otel_logs", 7],
  ["metrics", "Metrics", "otel_metrics", 30],
];
const CHECK_EVERY_MS = 5000;
const CHECK_FOR_MS = 15 * 60000;

function post(path, body) {
  return apiFetch(path, { method: "POST", body: JSON.stringify(body) });
}

// The options as the server wants them.
export function tableOptions(form) {
  const signals = SIGNALS.map(([id]) => id).filter((id) => form.signals[id]);
  return {
    database: form.database.trim(),
    cluster: form.cluster.trim(),
    signals,
    names: Object.fromEntries(signals.map((id) => [id, form.names[id].trim()])),
    ttlDays: Object.fromEntries(
      signals.map((id) => [id, Number(form.ttlDays[id] || 0)]),
    ),
  };
}

function CodeBlock({ label, text }) {
  const toast = useToast();
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied the ${label.toLowerCase()}.`);
    } catch {
      toast.error(
        "The browser did not allow the copy. Select the text and copy it.",
      );
    }
  }
  return (
    <div className="otel-code-block" style={{ marginTop: 12 }}>
      <div
        className="otel-detail-title"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <span>{label}</span>
        <Button
          className="otel-copy"
          variant="ghost"
          size="sm"
          onClick={copy}
          aria-label={`Copy the ${label.toLowerCase()}`}
          style={{ position: "static", flexShrink: 0 }}
        >
          <Icon className="ti ti-copy" /> Copy
        </Button>
      </div>
      <pre className="otel-stack" style={{ marginTop: 8 }}>
        {text}
      </pre>
    </div>
  );
}

function TablesForm({ form, setForm }) {
  const set = (part) => setForm({ ...form, ...part });
  const setFor = (field, id, value) =>
    set({ [field]: { ...form[field], [id]: value } });
  return (
    <>
      <div className="otel-setup-grid">
        <FormField label="Database">
          <Input
            aria-label="Database"
            value={form.database}
            maxLength={63}
            onChange={(event) => set({ database: event.target.value })}
          />
        </FormField>
        <FormField
          label="ClickHouse cluster (empty for one server)"
          hint="The name in system.clusters. Then the tables are Replicated tables with Distributed tables in front."
        >
          <Input
            aria-label="ClickHouse cluster"
            value={form.cluster}
            maxLength={128}
            onChange={(event) => set({ cluster: event.target.value })}
          />
        </FormField>
      </div>
      <div className="otel-table-scroll" style={{ marginTop: 12 }}>
        <table className="data-table otel-compact-table">
          <thead>
            <tr>
              <th>Signal</th>
              <th>Table name</th>
              <th>Keep data for (days, 0 keeps all)</th>
            </tr>
          </thead>
          <tbody>
            {SIGNALS.map(([id, label]) => (
              <tr key={id}>
                <td>
                  <label className="otel-check">
                    <input
                      type="checkbox"
                      aria-label={label}
                      checked={form.signals[id]}
                      onChange={(event) =>
                        setFor("signals", id, event.target.checked)
                      }
                    />{" "}
                    {label}
                  </label>
                </td>
                <td>
                  <Input
                    aria-label={`${label} table name`}
                    value={form.names[id]}
                    maxLength={63}
                    disabled={!form.signals[id]}
                    onChange={(event) =>
                      setFor("names", id, event.target.value)
                    }
                    style={{ width: 240 }}
                  />
                  {id === "metrics" && (
                    <div className="otel-muted otel-small">
                      Five tables: {form.names.metrics}_gauge, _sum, _histogram,
                      _exponential_histogram, _summary.
                    </div>
                  )}
                </td>
                <td>
                  <Input
                    aria-label={`${label} TTL days`}
                    inputMode="numeric"
                    value={form.ttlDays[id]}
                    maxLength={4}
                    disabled={!form.signals[id]}
                    onChange={(event) =>
                      setFor(
                        "ttlDays",
                        id,
                        event.target.value.replace(/\D/g, ""),
                      )
                    }
                    style={{ width: 120 }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function CreateTables({ clusterId, options, connected }) {
  const [plan, setPlan] = useState(null);
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const key = JSON.stringify(options);

  // A new form makes the shown SQL old.
  useEffect(() => {
    setPlan(null);
    setResult(null);
  }, [key, connected]);

  async function showSql() {
    setResult(null);
    try {
      setPlan(
        await post("/api/otel/write/tables/plan", { clusterId, options }),
      );
    } catch (error) {
      setPlan({ error: error.message });
    }
  }

  async function run() {
    setRunning(true);
    try {
      setResult(
        await post("/api/otel/write/tables", {
          clusterId,
          options,
          confirm: true,
        }),
      );
    } catch (error) {
      setResult({ error: error.message });
    } finally {
      setRunning(false);
    }
  }

  return (
    <>
      <div
        className="otel-dialog-actions"
        style={{ justifyContent: "flex-start" }}
      >
        <Button
          variant="secondary"
          onClick={showSql}
          disabled={!options.signals.length}
        >
          <Icon className="ti ti-code" /> Show the SQL
        </Button>
      </div>
      {plan?.error && (
        <Notice tone="danger" style={{ marginTop: 8 }}>
          {plan.error}
        </Notice>
      )}
      {plan && !plan.error && (
        <>
          <p className="otel-muted otel-small" style={{ marginTop: 8 }}>
            {plan.statements.length} statements for ClickHouse{" "}
            {plan.serverVersion}, from the table templates of the ClickHouse
            exporter{" "}
            {plan.fullTextSearch
              ? "with text indexes (ClickHouse 26.2 and up)."
              : "with bloom filter indexes."}{" "}
            Each statement has IF NOT EXISTS, so tables that exist already do
            not change.
          </p>
          <WritePlan
            key={key}
            sql={plan.statements
              .map(
                (statement) => `-- ${statement.name}\n${statement.sql.trim()};`,
              )
              .join("\n\n")}
            grants={plan.grants}
            connected={connected}
            running={running}
            runLabel="Create tables"
            onRun={run}
          />
        </>
      )}
      <RunResult result={result} />
    </>
  );
}

function CollectorConfig({ options }) {
  const [endpoint, setEndpoint] = useState("tcp://clickhouse:9000");
  const [createdByChops, setCreatedByChops] = useState(true);
  const [data, setData] = useState(null);
  const key = JSON.stringify({ options, endpoint, createdByChops });

  useEffect(() => {
    if (!options.signals.length) return undefined;
    let cancelled = false;
    const timer = setTimeout(() => {
      post("/api/otel/write/collector-config", {
        options: { ...options, endpoint: endpoint.trim(), createdByChops },
      })
        .then((result) => !cancelled && setData(result))
        .catch((error) => !cancelled && setData({ error: error.message }));
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- "key" stands for the inputs.

  return (
    <>
      <div className="otel-setup-grid">
        <FormField
          label="ClickHouse address, as the collector sees it"
          hint="CHOps cannot know it. Native port: tcp://host:9000. HTTPS: https://host:8443."
        >
          <Input
            aria-label="ClickHouse address"
            value={endpoint}
            maxLength={300}
            onChange={(event) => setEndpoint(event.target.value)}
          />
        </FormField>
      </div>
      <label className="otel-check" style={{ marginTop: 8 }}>
        <input
          type="checkbox"
          checked={createdByChops}
          onChange={(event) => setCreatedByChops(event.target.checked)}
        />{" "}
        CHOps creates the tables (the collector does not)
      </label>
      {data?.error && (
        <Notice tone="danger" style={{ marginTop: 8 }}>
          {data.error}
        </Notice>
      )}
      {data && !data.error && (
        <>
          <CodeBlock
            label="Collector config (otel-collector.yaml)"
            text={data.config}
          />
          <CodeBlock
            label="ClickHouse user for the collector"
            text={data.grantsSql}
          />
          <CodeBlock label="Run with Docker" text={data.docker} />
          <CodeBlock label="Run on Kubernetes" text={data.kubernetes} />
        </>
      )}
    </>
  );
}

function CheckData({ clusterId, options, isAdmin }) {
  const navigate = useNavigate();
  const [since, setSince] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!since) return undefined;
    let stopped = false;
    async function check() {
      try {
        const result = await post("/api/otel/write/check-data", {
          clusterId,
          options,
          since,
        });
        if (!stopped) {
          setData(result);
          setError(null);
        }
      } catch (checkError) {
        if (!stopped) setError(checkError.message);
      }
    }
    check();
    const timer = setInterval(() => {
      if (Date.now() - Date.parse(since) > CHECK_FOR_MS) {
        clearInterval(timer);
        setSince(null);
        return;
      }
      if (document.visibilityState === "visible") check();
    }, CHECK_EVERY_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [since]); // eslint-disable-line react-hooks/exhaustive-deps -- A new check starts only with the button.

  const anyRows = data?.tables.some((table) => table.rows > 0);

  return (
    <>
      <p className="otel-small">
        Start the collector, then click Check. CHOps looks for new rows every 5
        seconds, for 15 minutes.
      </p>
      <div
        className="otel-dialog-actions"
        style={{
          justifyContent: "flex-start",
          alignItems: "center",
          // flexWrap: "wrap",
          overflowX:"auto"
        }}
      >
        {since ? (
          <Button variant="secondary" onClick={() => setSince(null)}>
            <Icon className="ti ti-player-stop" /> Stop
          </Button>
        ) : (
          <Button
            variant="secondary"
            onClick={() => setSince(new Date(Date.now() - 60000).toISOString())}
            disabled={!options.signals.length}
          >
            <Icon className="ti ti-search" /> Check
          </Button>
        )}
        {since && (
          <span
            className="otel-muted otel-small"
            style={{ display: "inline-flex", alignItems: "center" }}
          >
            Looking for rows since {since.slice(11, 19)} UTC...
          </span>
        )}
      </div>
      {error && (
        <Notice tone="danger" style={{ marginTop: 8 }}>
          {error}
        </Notice>
      )}
      {data && (
        <div className="w-[90%]" style={{ marginTop: 8}}>
        
          <DataTable columns={["signal","table","new rows","newest"]} rows={data?.tables} OtelCheck={true} />
        </div>
      )}
      {anyRows && (
        <Notice tone="success" style={{ marginTop: 8 }}>
          Data arrives.{" "}
          {isAdmin ? (
            <button
              type="button"
              className="otel-link"
              onClick={() => navigate("/admin/otel-sources")}
            >
              Add a source in OTel Sources
            </button>
          ) : (
            "Ask an admin to add a source in Control panel > OTel Sources"
          )}{" "}
          with the type OpenTelemetry Collector exporter and the database{" "}
          {options.database}.
        </Notice>
      )}
    </>
  );
}

export default function OtelSetup() {
  const { auth } = useAuth();
  const { selectedClusterId } = useConnection();
  const [connected, setConnected] = useState(false);
  const [form, setForm] = useState({
    database: "otel",
    cluster: "",
    signals: Object.fromEntries(SIGNALS.map(([id]) => [id, true])),
    names: Object.fromEntries(SIGNALS.map(([id, , name]) => [id, name])),
    ttlDays: Object.fromEntries(
      SIGNALS.map(([id, , , days]) => [id, String(days)]),
    ),
  });
  const role = auth?.role;
  const canWrite = ["editor", "admin", "superadmin"].includes(role);
  const isAdmin = role === "admin" || role === "superadmin";
  const options = tableOptions(form);

  return (
    <div className="page-content">
      <div className="section-header">
        <h2 className="section-title">
          <Icon className="ti ti-tool" /> OTel Setup
        </h2>
      </div>
      <p className="otel-intro">
        Send OpenTelemetry data to ClickHouse with the OpenTelemetry Collector.
        1. Create the tables. 2. Run the collector with the config below. 3.
        Check that data arrives, then add a source.
      </p>
      {!canWrite && (
        <Notice tone="info">Only editors and admins can use this page.</Notice>
      )}
      {canWrite && (
        <>
          <WriteUser
            clusterId={selectedClusterId}
            onChange={(status) =>
              setConnected(
                Boolean(
                  status?.connected && status.clusterId === selectedClusterId,
                ),
              )
            }
          />
          <div className="card otel-section">
            <div className="otel-section-title">
              <span>1. Create the OTel tables</span>
            </div>
            <TablesForm form={form} setForm={setForm} />
            <CreateTables
              clusterId={selectedClusterId}
              options={options}
              connected={connected}
            />
          </div>
          <div className="card otel-section">
            <div className="otel-section-title">
              <span>2. Collector config</span>
            </div>
            <CollectorConfig options={options} />
          </div>
          <div className="card otel-section">
            <div className="otel-section-title">
              <span>3. Check data</span>
            </div>
            <CheckData
              clusterId={selectedClusterId}
              options={options}
              isAdmin={isAdmin}
            />
          </div>
        </>
      )}
    </div>
  );
}
