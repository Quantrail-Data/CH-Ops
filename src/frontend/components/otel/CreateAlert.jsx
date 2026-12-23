// SPDX-License-Identifier: Apache-2.0
// CreateAlert.jsx - the "Create alert" dialog of the OTel charts. The server
// makes one SQL statement for the last N minutes with the filters of the page.
// The dialog then opens the alert rule editor with the rule filled in.

import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import { Button, FormField, Input, Notice } from "../ui/index.jsx";
import { Modal } from "../ui/modal.jsx";
import { apiFetch } from "../../utils/api.js";
import { useConnection } from "../../App.jsx";
import { setAlertDraft } from "../alerting/alertDraft.js";
import { DRAWER_MENU_Z_INDEX } from "./otelMapping.js";
import { SqlButton } from "./TraceExplorer.jsx";
import { formatMetricValue } from "./metricHelpers.js";

const WINDOWS = [5, 10, 15, 30, 60];

// The first node of the cluster. Rules choose nodes by name.
export function firstNodeName(clusters, clusterId) {
  const node = (clusters || []).find((cluster) => cluster.id === clusterId)?.nodes?.[0];
  return node ? node.name || node.host : null;
}

// A threshold to start from: the value now, with 3 significant digits.
export function startThreshold(value) {
  return Number.isFinite(value) && value !== 0 ? Number(value.toPrecision(3)) : 0;
}

// "request" is the body of the chart request plus "signal" and "sourceId".
export default function CreateAlert({ request, defaultName, onClose }) {
  const navigate = useNavigate();
  // The OTel pages show the sources of the selected cluster.
  const { clusters, selectedClusterId: clusterId } = useConnection();
  const [minutes, setMinutes] = useState(5);
  const [state, setState] = useState({ data: null, error: null });
  const [threshold, setThreshold] = useState("");
  const body = JSON.stringify({ ...request, minutes });
  const node = firstNodeName(clusters, clusterId);

  useEffect(() => {
    let cancelled = false;
    setState({ data: null, error: null });
    apiFetch("/api/otel/alert-rule", { method: "POST", body })
      .then((data) => {
        if (cancelled) return;
        setState({ data, error: null });
        setThreshold(String(startThreshold(data.value)));
      })
      .catch((error) => !cancelled && setState({ data: null, error: error.message }));
    return () => {
      cancelled = true;
    };
  }, [body]);

  const data = state.data;
  const valueText = data ? formatMetricValue(data.value, data.unit, data.perSecond) : "";
  const thresholdNumber = Number(threshold);
  const canOpen = data && node && threshold.trim() !== "" && Number.isFinite(thresholdNumber);

  function openEditor() {
    setAlertDraft({
      name: defaultName,
      description: data.description,
      sql: data.sql,
      schedule: data.schedule,
      threshold: thresholdNumber,
      operator: "gt",
      severity: "warning",
      cluster_id: clusterId,
      nodes: [node],
      otel: { minutes: data.minutes, valueText },
    });
    navigate("/alerting/rules");
  }

  return (
    <Modal onClose={onClose} label="Create alert" style={{ maxWidth: 560, width: "94%" }}>
      <div className="otel-dialog-title"><Icon className="ti ti-bell-plus" /> Create alert</div>
      <FormField label="Check every">
        <Select aria-label="Check every" value={String(minutes)} onChange={(event) => setMinutes(Number(event.target.value))} isHigherZindex={DRAWER_MENU_Z_INDEX} style={{ width: "100%" }}>
          {WINDOWS.map((item) => <option key={item} value={String(item)}>{item} minutes</option>)}
        </Select>
      </FormField>
      {!data && !state.error && <div className="loading-spinner" />}
      {data && (
        <>
          <p className="otel-small" style={{ marginTop: 12 }}>
            The value of the last {data.minutes} minutes is <b>{valueText}</b>.{" "}
            <SqlButton sql={data.sql} />
          </p>
          <FormField label="Fire when the value is greater than" style={{ marginTop: 12 }}>
            <Input aria-label="Threshold" value={threshold} inputMode="decimal" maxLength={20} onChange={(event) => setThreshold(event.target.value)} style={{ width: "100%" }} />
          </FormField>
          <p className="otel-muted otel-small" style={{ marginTop: 12 }}>
            {data.description} You can change the SQL, the threshold, the channels and the rest in the alert rule editor.
          </p>
        </>
      )}
      {!node && <Notice tone="danger" style={{ marginTop: 12 }}>The cluster of this source has no nodes.</Notice>}
      {state.error && <Notice tone="danger" style={{ marginTop: 12 }}>{state.error}</Notice>}
      <div className="otel-dialog-actions">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={openEditor} disabled={!canOpen}>Open in alert editor</Button>
      </div>
    </Modal>
  );
}
