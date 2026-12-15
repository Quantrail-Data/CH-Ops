// SPDX-License-Identifier: Apache-2.0
// TableActions.jsx - "Change table" on the Storage page: change the TTL, add a
// skip index of the exporter and build it for old data, change the codec of a
// column, and see the mutations. Each change shows its SQL first.

import { useEffect, useState } from "react";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import { Button, FormField, Input, Notice, SegmentedControl } from "../ui/index.jsx";
import { Modal } from "../ui/modal.jsx";
import { apiFetch } from "../../utils/api.js";
import { DRAWER_MENU_Z_INDEX } from "./otelMapping.js";
import WritePlan, { RunResult } from "./WritePlan.jsx";
import WriteUser from "./WriteUser.jsx";

const TABS = [
  { value: "ttl", label: "TTL" },
  { value: "index", label: "Indexes" },
  { value: "codec", label: "Codec" },
  { value: "mutations", label: "Mutations" },
];

function post(path, body) {
  return apiFetch(path, { method: "POST", body: JSON.stringify(body) });
}

// Plan, then run, one action. "action" is null until the form is complete.
function ActionStep({ sourceId, part, action, connected, runLabel, onDone }) {
  const [plan, setPlan] = useState(null);
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);
  const key = JSON.stringify(action);

  useEffect(() => {
    setPlan(null);
    setResult(null);
    if (!action) return undefined;
    let cancelled = false;
    post("/api/otel/write/table/plan", { sourceId, part, action })
      .then((data) => !cancelled && setPlan(data))
      .catch((error) => !cancelled && setPlan({ error: error.message }));
    return () => {
      cancelled = true;
    };
  }, [sourceId, part, key, connected]); // eslint-disable-line react-hooks/exhaustive-deps -- "key" stands for "action".

  async function run(confirmTable) {
    setRunning(true);
    try {
      const data = await post("/api/otel/write/table/run", { sourceId, part, action, confirm: true, confirmTable });
      setResult(data);
      if (data.ok) onDone?.();
    } catch (error) {
      setResult({ error: error.message });
    } finally {
      setRunning(false);
    }
  }

  if (!action) return null;
  if (!plan) return <div className="loading-spinner" />;
  if (plan.error) return <Notice tone="danger">{plan.error}</Notice>;
  const tableName = plan.deletesData ? plan.target.table : null;
  return (
    <>
      <WritePlan key={key} sql={plan.sql} grants={plan.grants} note={plan.note} tableName={tableName} connected={connected} running={running} runLabel={runLabel} onRun={() => run(tableName)} />
      <RunResult result={result} />
    </>
  );
}

function TtlTab({ storage, sourceId, connected, onDone }) {
  const [days, setDays] = useState(String(storage.ttl?.days ?? ""));
  const number = Number(days);
  const action = Number.isInteger(number) && number >= 1 && number <= 3650 ? { kind: "ttl", days: number } : null;
  return (
    <>
      <p className="otel-small">
        Now: {storage.ttl ? <code>{storage.ttl.text}</code> : "no TTL, so the table keeps all data."}
      </p>
      <FormField label="Keep data for (days)">
        <Input aria-label="TTL days" inputMode="numeric" value={days} maxLength={4} onChange={(event) => setDays(event.target.value.replace(/\D/g, ""))} style={{ width: 160 }} />
      </FormField>
      {days !== "" && !action && <Notice tone="warning">The TTL must be a number of days from 1 to 3650.</Notice>}
      <ActionStep sourceId={sourceId} part={storage.part} action={action} connected={connected} runLabel="Change TTL" onDone={onDone} />
    </>
  );
}

function IndexTab({ storage, sourceId, connected }) {
  const [info, setInfo] = useState(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState("index");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    post("/api/otel/write/table/indexes", { sourceId, part: storage.part })
      .then(setInfo)
      .catch((error) => setInfo({ error: error.message }));
  }, [sourceId, storage.part, refresh]);

  if (!info) return <div className="loading-spinner" />;
  if (info.error) return <Notice tone="danger">{info.error}</Notice>;
  if (info.reason) return <Notice tone="info">{info.reason}</Notice>;
  const choices = kind === "index" ? info.indexes : (info.present || []).map((item) => ({ name: item }));
  return (
    <>
      <p className="otel-small">
        The skip indexes of the OpenTelemetry Collector exporter. They make filters on trace ids, attributes and text
        faster. An index needs disk space, and it makes inserts a little slower.
      </p>
      <SegmentedControl
        ariaLabel="Index action"
        options={[{ value: "index", label: "Add an index" }, { value: "materialize", label: "Build for old data" }]}
        value={kind}
        onChange={(value) => {
          setKind(value);
          setName("");
        }}
      />
      {choices.length === 0 ? (
        <p className="otel-muted otel-small" style={{ marginTop: 8 }}>
          {kind === "index" ? "The table has all the exporter indexes." : "The table has no exporter index yet."}
        </p>
      ) : (
        <FormField label="Index" style={{ marginTop: 8 }}>
          <Select aria-label="Index" value={name} onChange={(event) => setName(event.target.value)} isHigherZindex={DRAWER_MENU_Z_INDEX} style={{ width: "100%" }}>
            <option value="">Choose an index</option>
            {choices.map((item) => (
              <option key={item.name} value={item.name}>
                {item.type ? `${item.name}: ${item.expression}, ${item.type}` : item.name}
              </option>
            ))}
          </Select>
        </FormField>
      )}
      <ActionStep
        sourceId={sourceId}
        part={storage.part}
        action={name ? { kind, name } : null}
        connected={connected}
        runLabel={kind === "index" ? "Add index" : "Build index"}
        onDone={() => setRefresh((value) => value + 1)}
      />
    </>
  );
}

function CodecTab({ storage, sourceId, connected, codecs, onDone }) {
  const [column, setColumn] = useState("");
  const [codec, setCodec] = useState("");
  const current = storage.columns.find((item) => item.name === column);
  return (
    <>
      <p className="otel-small">The largest columns of the table. A new codec applies to new parts only.</p>
      <div className="otel-filter-row">
        <Select aria-label="Column" value={column} onChange={(event) => setColumn(event.target.value)} isHigherZindex={DRAWER_MENU_Z_INDEX} style={{ width: 280 }}>
          <option value="">Choose a column</option>
          {storage.columns.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
        </Select>
        <Select aria-label="Codec" value={codec} onChange={(event) => setCodec(event.target.value)} isHigherZindex={DRAWER_MENU_Z_INDEX} style={{ width: 220 }}>
          <option value="">Choose a codec</option>
          {codecs.map((item) => <option key={item} value={item}>{item}</option>)}
        </Select>
      </div>
      {current && <p className="otel-muted otel-small">Now: {current.codec || "the default codec of the server"}</p>}
      <ActionStep sourceId={sourceId} part={storage.part} action={column && codec ? { kind: "codec", column, codec } : null} connected={connected} runLabel="Change codec" onDone={onDone} />
    </>
  );
}

function MutationsTab({ storage, sourceId }) {
  const [data, setData] = useState(null);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    post("/api/otel/write/table/mutations", { sourceId, part: storage.part })
      .then(setData)
      .catch((error) => setData({ error: error.message }));
  }, [sourceId, storage.part, refresh]);
  if (!data) return <div className="loading-spinner" />;
  if (data.error) return <Notice tone="danger">{data.error}</Notice>;
  return (
    <>
      <div className="otel-section-title">
        <span className="otel-small">The 50 newest mutations of the table, on every shard.</span>
        <Button variant="ghost" size="sm" onClick={() => setRefresh((value) => value + 1)}><Icon className="ti ti-refresh" /> Refresh</Button>
      </div>
      {data.mutations.length === 0 ? (
        <p className="otel-muted otel-small">No mutations.</p>
      ) : (
        <div className="otel-table-scroll">
          <table className="data-table otel-compact-table">
            <thead>
              <tr><th>Created</th><th>Host</th><th>Command</th><th className="otel-right">Parts to do</th><th>State</th></tr>
            </thead>
            <tbody>
              {data.mutations.map((item) => (
                <tr key={`${item.host}-${item.id}`}>
                  <td className="otel-nowrap">{item.created}</td>
                  <td>{item.host}</td>
                  <td className="otel-exception-message">{item.command}</td>
                  <td className="otel-right">{item.partsToDo}</td>
                  <td>{item.done ? "done" : item.failReason ? `failing: ${item.failReason}` : "running"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export default function TableActions({ storage, sourceId, clusterId, partLabel, onClose, onChanged }) {
  const [tab, setTab] = useState("ttl");
  const [connected, setConnected] = useState(false);
  const [codecs, setCodecs] = useState([]);
  useEffect(() => {
    post("/api/otel/write/table/indexes", { sourceId, part: storage.part })
      .then((data) => setCodecs(data.codecs || []))
      .catch(() => setCodecs([]));
  }, [sourceId, storage.part]);

  const physical = storage.physical;
  return (
    <Modal onClose={onClose} label="Change table" closeOnBackdrop={false} style={{ maxWidth: 760, width: "94%" }}>
      <div className="otel-dialog-title">
        <Icon className="ti ti-adjustments" /> Change {partLabel}: <code>{physical.database}.{physical.table}</code>
      </div>
      {physical.cluster && <p className="otel-muted otel-small">The changes run ON CLUSTER {physical.cluster}, so every node gets them.</p>}
      <WriteUser clusterId={clusterId} onChange={(status) => setConnected(Boolean(status?.connected && status.clusterId === clusterId))} />
      <SegmentedControl ariaLabel="Change" options={TABS} value={tab} onChange={setTab} />
      <div style={{ marginTop: 12 }}>
        {tab === "ttl" && <TtlTab storage={storage} sourceId={sourceId} connected={connected} onDone={onChanged} />}
        {tab === "index" && <IndexTab storage={storage} sourceId={sourceId} connected={connected} />}
        {tab === "codec" && <CodecTab storage={storage} sourceId={sourceId} connected={connected} codecs={codecs} onDone={onChanged} />}
        {tab === "mutations" && <MutationsTab storage={storage} sourceId={sourceId} />}
      </div>
      <div className="otel-dialog-actions">
        <Button variant="secondary" onClick={onClose}>Close</Button>
      </div>
    </Modal>
  );
}
