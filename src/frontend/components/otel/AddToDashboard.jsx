// SPDX-License-Identifier: Apache-2.0
// AddToDashboard.jsx - the dialog that saves a chart of the OTel pages on a
// custom dashboard. The chart is the "dashboardSql" of the server answer.

import { useEffect, useState } from "react";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import { Button, FormField, Input, Notice } from "../ui/index.jsx";
import { Modal } from "../ui/modal.jsx";
import { useToast } from "../layout/Toast.jsx";
import { apiFetch } from "../../utils/api.js";
import { DRAWER_MENU_Z_INDEX } from "./otelMapping.js";
import { TIME_WINDOW_LABEL, dashboardChart, filtersWithTimeWindowLabel, freeGridPosition, rangeMinutes } from "./metricHelpers.js";

function stepText(seconds) {
  if (seconds >= 3600) return `${seconds / 3600} h`;
  if (seconds >= 60) return `${seconds / 60} min`;
  return `${seconds} s`;
}

export default function AddToDashboard({ result, range, defaultName, onClose }) {
  const toast = useToast();
  const [dashboards, setDashboards] = useState(null);
  const [dashboardId, setDashboardId] = useState("");
  const [name, setName] = useState(defaultName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const minutes = rangeMinutes(range) || 60;

  useEffect(() => {
    apiFetch("/api/dashboards")
      .then((list) => {
        setDashboards(list || []);
        if (list?.length) setDashboardId(String(list[0].id));
      })
      .catch((loadError) => setError(loadError.message));
  }, []);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const id = Number(dashboardId);
      const charts = await apiFetch(`/api/dashboards/${id}/charts`);
      const dashboard = dashboards.find((item) => item.id === id);
      const chart = dashboardChart({ result, name: name.trim(), dashboardId: id, minutes, position: freeGridPosition(charts || [], dashboard?.columns || 2) });
      await apiFetch("/api/dashboards/charts", { method: "POST", body: JSON.stringify(chart) });
      // The chart is saved. A failed label is not worth an error message.
      const labelledFilters = filtersWithTimeWindowLabel(dashboard?.filters);
      if (labelledFilters) {
        await apiFetch(`/api/dashboards/${id}`, { method: "PUT", body: JSON.stringify({ filters: labelledFilters }) }).catch(() => {});
      }
      toast.success(`Added "${chart.name}" to the dashboard "${dashboard?.name ?? ""}".`);
      onClose();
    } catch (saveError) {
      setError(saveError.message);
      setSaving(false);
    }
  }

  return (
    <Modal onClose={onClose} label="Add to dashboard" style={{ maxWidth: 520, width: "94%" }}>
      <div className="otel-dialog-title"><Icon className="ti ti-layout-dashboard" /> Add to dashboard</div>
      {dashboards === null && !error && <div className="loading-spinner" />}
      {dashboards?.length === 0 && <Notice tone="info">There is no dashboard yet. Create one in Custom Dashboards first.</Notice>}
      {dashboards?.length > 0 && (
        <>
          <FormField label="Dashboard">
            <Select aria-label="Dashboard" value={dashboardId} onChange={(event) => setDashboardId(event.target.value)} isHigherZindex={DRAWER_MENU_Z_INDEX} style={{ width: "100%" }}>
              {dashboards.map((dashboard) => <option key={dashboard.id} value={String(dashboard.id)}>{dashboard.name}</option>)}
            </Select>
          </FormField>
          <FormField label="Chart name" style={{ marginTop: 12 }}>
            <Input aria-label="Chart name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} style={{ width: "100%" }} />
          </FormField>
          <p className="otel-muted otel-small" style={{ marginTop: 12 }}>
            The chart shows the last {minutes.toLocaleString()} minutes. On the dashboard, the filter &quot;{TIME_WINDOW_LABEL}&quot; changes that.
            Each point is {stepText(result.dashboardStepSeconds)}, so the chart has at most 30 points.
          </p>
        </>
      )}
      {error && <Notice tone="danger" style={{ marginTop: 12 }}>{error}</Notice>}
      <div className="otel-dialog-actions">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={save} disabled={saving || !dashboardId || !name.trim()}>{saving ? "Adding..." : "Add"}</Button>
      </div>
    </Modal>
  );
}
