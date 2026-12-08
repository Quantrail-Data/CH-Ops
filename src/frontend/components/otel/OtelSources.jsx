// SPDX-License-Identifier: Apache-2.0
// OtelSources.jsx - Control panel page: the OTel sources of the current cluster.
//
// A source is a set of OTel tables (traces, logs, metrics) with a confirmed
// mapping for each. The OTel pages read the data through these mappings.
// Only admins and super admins can add, change or delete a source.

import { useCallback, useEffect, useState } from "react";
import Icon from "../common/Icon.jsx";
import { Badge, Button, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { useToast } from "../layout/Toast.jsx";
import ConfirmModal from "../layout/ConfirmModal.jsx";
import { useAuth, useConnection } from "../../App.jsx";
import SourceEditor from "./SourceEditor.jsx";
import "./otel.css";

function isAdmin(auth) {
  return auth?.role === "admin" || auth?.role === "superadmin";
}

function MappingLine({ mapping, model, changedFields }) {
  const part = model.parts[mapping.part];
  const builtIn = model.builtInMappings.find((item) => item.id === mapping.baseMappingId);
  const changed = changedFields?.[mapping.part] || [];
  return (
    <div className="otel-mapping-line">
      <span className="otel-part-label">{part?.label ?? mapping.part}</span>
      <code>{mapping.database}.{mapping.table}</code>
      <span className="otel-muted otel-small">{builtIn ? builtIn.provider : "Custom mapping"}</span>
      {changed.length ? (
        <Badge tone="warning" title={`Changed columns for: ${changed.join(", ")}`}>Needs review</Badge>
      ) : (
        <Badge tone="success">OK</Badge>
      )}
    </div>
  );
}

export default function OtelSources() {
  const toast = useToast();
  const { auth } = useAuth();
  const { selectedClusterId } = useConnection();
  const [model, setModel] = useState(null);
  const [sources, setSources] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const load = useCallback(async () => {
    if (!selectedClusterId) return;
    setLoading(true);
    try {
      const [nextModel, nextSources] = await Promise.all([
        apiFetch("/api/otel/model"),
        apiFetch(`/api/otel/sources?clusterId=${encodeURIComponent(selectedClusterId)}`),
      ]);
      setModel(nextModel);
      setSources(nextSources);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setLoading(false);
    }
  }, [selectedClusterId, toast]);

  useEffect(() => {
    if (isAdmin(auth)) load();
    else setLoading(false);
  }, [auth, load]);

  async function remove(source) {
    try {
      await apiFetch(`/api/otel/sources/${source.id}`, { method: "DELETE" });
      toast.success("Source deleted.");
      setDeleting(null);
      load();
    } catch (error) {
      toast.error(error.message);
    }
  }

  if (!isAdmin(auth)) {
    return (
      <div className="page-content">
        <div className="section-header">
          <h2 className="section-title"><Icon className="ti ti-topology-star-3" /> OTel Sources</h2>
        </div>
        <Notice tone="info" icon="ti-lock">OTel Sources is only available for administrators.</Notice>
      </div>
    );
  }

  if (loading || !model) {
    return (
      <div className="page-content">
        <div className="loading-spinner" />
      </div>
    );
  }

  return (
    <div className="page-content">
      <div className="section-header">
        <h2 className="section-title"><Icon className="ti ti-topology-star-3" /> OTel Sources</h2>
        <Button variant="primary" size="sm" onClick={() => setEditing("new")}>
          <Icon className="ti ti-plus" /> Add source
        </Button>
      </div>

      <p className="otel-intro">
        An OTel source tells CHOps where the OpenTelemetry traces, logs and metrics of this cluster are, and how to
        read their columns. Choose the type (the OpenTelemetry Collector exporter, SigNoz or the ClickHouse span log)
        and the tables. You check the mapping and confirm it. CHOps only reads these tables.
      </p>

      {sources.length === 0 && (
        <div className="empty-state" style={{ padding: 40 }}>
          <Icon className="ti ti-topology-star-3" />
          <p>No OTel source on this cluster yet. Use Add source to choose the OTel tables.</p>
        </div>
      )}

      {sources.map((source) => {
        const needsReview = Object.values(source.changedFields || {}).some((fields) => fields.length);
        return (
          <div key={source.id} className="card otel-source">
            <div className="otel-source-header">
              <div>
                <div className="otel-source-name">{source.name}</div>
                <div className="otel-muted otel-small">
                  {source.queryMode === "cluster" ? `Reads each shard of ${source.chClusterName} with cluster()` : "Reads the tables directly"}
                  {" · "}confirmed by {source.mappings[0]?.confirmedBy ?? source.createdBy}
                </div>
              </div>
              <div className="otel-mapping-actions">
                <Button variant="secondary" size="sm" onClick={() => setEditing(source)}>
                  <Icon className="ti ti-edit" /> {needsReview ? "Review" : "Edit"}
                </Button>
                <Button variant="danger" size="sm" onClick={() => setDeleting(source)} aria-label={`Delete ${source.name}`}>
                  <Icon className="ti ti-trash" />
                </Button>
              </div>
            </div>
            {needsReview && (
              <Notice tone="warning" style={{ margin: "8px 0" }}>
                The schema of a table changed. Review the mapping. Until then, the fields of the changed columns are off.
              </Notice>
            )}
            {source.schemaCheckError && (
              <Notice tone="danger" style={{ margin: "8px 0" }}>Could not check the tables: {source.schemaCheckError}</Notice>
            )}
            {source.mappings.map((mapping) => (
              <MappingLine key={mapping.id} mapping={mapping} model={model} changedFields={source.changedFields} />
            ))}
          </div>
        );
      })}

      {editing && (
        <SourceEditor
          clusterId={selectedClusterId}
          model={model}
          source={editing === "new" ? null : editing}
          otherSources={sources.filter((item) => item !== editing)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}

      {deleting && (
        <ConfirmModal
          title="Delete this OTel source?"
          message={`CHOps forgets "${deleting.name}" and its mappings. The OTel tables and their data in ClickHouse do not change.`}
          confirmText="Delete"
          danger
          onConfirm={() => remove(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}
