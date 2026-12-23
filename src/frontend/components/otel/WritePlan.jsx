// SPDX-License-Identifier: Apache-2.0
// WritePlan.jsx - shows what a write action will do before it runs: the SQL,
// the grants that it needs, and a confirmation. An action that deletes data
// also needs the table name, typed by the person.

import { useState } from "react";
import Icon from "../common/Icon.jsx";
import { Badge, Button, FormField, Input, Notice } from "../ui/index.jsx";

export function GrantList({ grants }) {
  if (!grants?.length) return null;
  return (
    <ul className="otel-grant-list">
      {grants.map((item) => (
        <li key={`${item.grant} ${item.on}`}>
          {item.granted === true && <Badge tone="success">granted</Badge>}
          {item.granted === false && <Badge tone="danger">missing</Badge>}
          {item.granted === null && <Badge tone="neutral">not checked</Badge>}
          <code>{item.grant} ON {item.on}</code>
        </li>
      ))}
    </ul>
  );
}

// Grants that the user does not have. Unknown grants do not block: ClickHouse
// itself refuses the statement then.
export function missingGrants(grants) {
  return (grants || []).filter((item) => item.granted === false);
}

// "sql" is the text to show. "tableName" is set when the action deletes data.
export default function WritePlan({ sql, grants, note, tableName, connected, running, runLabel, onRun }) {
  const [confirmed, setConfirmed] = useState(false);
  const [typed, setTyped] = useState("");
  const missing = missingGrants(grants);
  const canRun = connected && confirmed && !missing.length && (!tableName || typed === tableName) && !running;
  return (
    <div className="otel-write-plan">
      <div className="otel-detail-title">SQL that will run</div>
      <pre className="otel-stack">{sql}</pre>
      {note && <Notice tone={tableName ? "warning" : "info"} style={{ marginTop: 8 }}>{note}</Notice>}
      {grants?.length > 0 && (
        <>
          <div className="otel-detail-title" style={{ marginTop: 8 }}>Grants of your ClickHouse user</div>
          <GrantList grants={grants} />
        </>
      )}
      {missing.length > 0 && <Notice tone="danger">Your ClickHouse user does not have all the grants. Ask the ClickHouse admin for them, or connect with another user.</Notice>}
      {!connected && <Notice tone="info" style={{ marginTop: 8 }}>Connect with your ClickHouse user above to run it.</Notice>}
      {tableName && (
        <FormField label={`Type the table name "${tableName}" to confirm`} style={{ marginTop: 8 }}>
          <Input aria-label="Table name to confirm" value={typed} onChange={(event) => setTyped(event.target.value)} style={{ width: 320 }} />
        </FormField>
      )}
      <label className="otel-check" style={{ marginTop: 8 }}>
        <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> I read the SQL. Run it.
      </label>
      <div className="otel-dialog-actions">
        <Button variant={tableName ? "danger" : "primary"} disabled={!canRun} onClick={onRun}>
          <Icon className="ti ti-player-play" /> {running ? "Running..." : runLabel}
        </Button>
      </div>
    </div>
  );
}

// The result of a run: what ran, and where it stopped.
export function RunResult({ result }) {
  if (!result) return null;
  if (result.error) return <Notice tone="danger" style={{ marginTop: 8 }}>{result.error}</Notice>;
  return (
    <Notice tone={result.ok ? "success" : "danger"} style={{ marginTop: 8 }}>
      {result.ok ? `Done: ${result.ran.join(", ")}.` : (
        <span>
          Stopped at {result.failed.name}. {result.ran.length ? `These ran first: ${result.ran.join(", ")}.` : "Nothing ran before it."}
          <br />
          {result.failed.error}
        </span>
      )}
    </Notice>
  );
}
