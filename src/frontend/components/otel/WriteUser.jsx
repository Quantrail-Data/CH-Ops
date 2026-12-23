// SPDX-License-Identifier: Apache-2.0
// WriteUser.jsx - the ClickHouse user of the OTel write actions. The person
// types a ClickHouse user and password, as in the SQL editor. The server keeps
// the password encrypted for at most 2 hours; the browser does not keep it.

import { useEffect, useState } from "react";
import Icon from "../common/Icon.jsx";
import { Button, Input, Notice, PasswordInput } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";

// "onChange" gets { connected, chUser, clusterId } each time the state changes.
export default function WriteUser({ clusterId, onChange }) {
  const [status, setStatus] = useState(null);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  function update(next) {
    setStatus(next);
    onChange?.(next);
  }

  useEffect(() => {
    apiFetch("/api/otel/write/user")
      .then(update)
      .catch(() => update({ connected: false }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- Only once.

  async function connect(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      update(await apiFetch("/api/otel/write/user", { method: "POST", body: JSON.stringify({ clusterId, user: user.trim(), password }) }));
      setPassword("");
    } catch (connectError) {
      setError(connectError.message);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    update(await apiFetch("/api/otel/write/user", { method: "DELETE" }));
  }

  if (!status) return null;
  const forThisCluster = status.connected && status.clusterId === clusterId;
  if (forThisCluster) {
    return (
      <div className="otel-write-user">
        <Icon className="ti ti-plug-connected" />
        <span>
          Changes run as the ClickHouse user <b>{status.chUser}</b> on {status.nodeName || status.node}.
        </span>
        <Button variant="ghost" size="sm" onClick={disconnect}>Disconnect</Button>
      </div>
    );
  }
  const connectedElsewhere = status.connected && status.clusterId !== clusterId;
  return (
    <form className="otel-write-user" onSubmit={connect}>
      {connectedElsewhere && (
        <Notice tone="info" style={{ width: "100%" }}>
          You are connected as <b>{status.chUser}</b> to another cluster. Connect again for this cluster.
        </Notice>
      )}
      <Icon className="ti ti-plug" />
      <span>Changes run as your own ClickHouse user, so its grants decide what you can do.</span>
      <Input aria-label="ClickHouse user" placeholder="ClickHouse user" autoComplete="username" value={user} onChange={(event) => setUser(event.target.value)} style={{ width: 170 }} />
      <PasswordInput aria-label="ClickHouse password" placeholder="Password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} style={{ width: 170 }} />
      <Button type="submit" variant="primary" size="sm" disabled={busy || !user.trim()}>{busy ? "Connecting..." : "Connect"}</Button>
      {error && <Notice tone="danger" style={{ width: "100%" }}>{error}</Notice>}
    </form>
  );
}
