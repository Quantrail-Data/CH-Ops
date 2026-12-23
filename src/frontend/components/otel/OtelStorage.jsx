// SPDX-License-Identifier: Apache-2.0
// OtelStorage.jsx - the OTel Storage page: what the OTel tables of a source
// cost on disk, and whether they are healthy.

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import ChartCard from "../layout/ChartCard.jsx";
import { Button, KpiCard, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { chartPalette } from "../../utils/echarts.js";
import { formatBytes, formatRows } from "../../utils/exportApi.js";
import { useAuth, useConnection } from "../../App.jsx";
import { useToast } from "../layout/Toast.jsx";
import {
  columnsChartHeight,
  columnsOption,
  columnsWithSize,
  compressionRatio,
  partitionsOption,
  partsHealth,
  ttlText,
  writesOption,
} from "./storageCharts.js";
import { rememberSource, rememberedSource, useThemeKey } from "./otelHooks.js";
import TableActions from "./TableActions.jsx";
import "./otel.css";

function TableStorage({ storage, partLabel, themeKey, onChangeTable }) {
  const palette = chartPalette();
  const ratio = compressionRatio(storage.totals);
  const health = partsHealth(storage.maxPartsInPartition, storage.partsLimits);
  const options = useMemo(
    () => ({
      partitions: partitionsOption(storage.partitions, palette[0]),
      columns: columnsOption(storage.columns, palette[1]),
      writes: storage.writesPerHour?.length ? writesOption(storage.writesPerHour, palette[2]) : null,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- New options when the data or the theme changes.
    [storage, themeKey],
  );

  if (storage.missing) {
    return (
      <div className="card otel-mapping">
        <div className="otel-mapping-title">{partLabel}</div>
        <Notice tone="danger">The table {storage.database}.{storage.table} does not exist any more.</Notice>
      </div>
    );
  }

  const physical = storage.physical;
  const range = storage.dataRange;
  return (
    <div className="card otel-mapping">
      <div className="otel-mapping-header">
        <div>
          <div className="otel-mapping-title">
            {partLabel} <span className="otel-muted">in</span> <code>{storage.database}.{storage.table}</code>
          </div>
          <div className="otel-muted otel-small">
            {physical.distributed
              ? `A Distributed table. The sizes are of ${physical.database}.${physical.table} on every shard of ${physical.cluster}.`
              : physical.cluster
                ? `The sizes are of every shard of ${physical.cluster}.`
                : "The sizes are of this server."}
            {range && ` Data from ${String(range.oldest).slice(0, 16)} to ${String(range.newest).slice(0, 16)}.`}
          </div>
        </div>
        {onChangeTable && (
          <Button variant="secondary" size="sm" onClick={onChangeTable}>
            <Icon className="ti ti-adjustments" /> Change table
          </Button>
        )}
      </div>

      {health === "danger" && (
        <Notice tone="danger" style={{ marginBottom: 8 }}>
          A partition has {storage.maxPartsInPartition} active parts. ClickHouse slows inserts down from{" "}
          {storage.partsLimits.delayInsert} (parts_to_delay_insert). Check the merges and the insert batch size.
        </Notice>
      )}
      {health === "warning" && (
        <Notice tone="warning" style={{ marginBottom: 8 }}>
          A partition has {storage.maxPartsInPartition} active parts. ClickHouse slows inserts down from{" "}
          {storage.partsLimits.delayInsert}.
        </Notice>
      )}

      <div className="otel-kpis">
        <KpiCard compact label="Rows" value={formatRows(storage.totals.rows)} />
        <KpiCard compact label="On disk" value={formatBytes(storage.totals.bytesOnDisk)} />
        <KpiCard compact label="Compression" value={ratio ? `${ratio.toFixed(1)}x` : "-"} />
        <KpiCard compact label="Parts" value={Number(storage.totals.parts).toLocaleString()} foot={`${storage.totals.partitions} partitions`} />
        <KpiCard compact label="TTL" value={ttlText(storage.ttl)} title={storage.ttl?.text} />
        <KpiCard compact label="Merges now" value={Number(storage.merges?.running ?? 0).toLocaleString()} />
      </div>

      <div className="otel-charts">
        <ChartCard key={`partitions-${themeKey}`} title="Size on disk of each partition" option={options.partitions} height={220} />
        {columnsWithSize(storage.columns) > 0 ? (
          <ChartCard
            key={`columns-${themeKey}`}
            title="Largest columns"
            option={options.columns}
            height={Math.min(columnsChartHeight(storage.columns), 360)}
            scrollToHeight={220}
          />
        ) : (
          <div className="card otel-no-chart otel-muted otel-small">
            ClickHouse does not count the size of each column in small (compact) parts. The largest columns show when
            the table has larger parts.
          </div>
        )}
        {options.writes ? (
          <ChartCard key={`writes-${themeKey}`} title="Rows written each hour" option={options.writes} height={220} />
        ) : (
          <div className="card otel-no-chart otel-muted otel-small">
            Rows written each hour needs system.part_log. It is off on this server, or it has no rows for this table in
            the last 24 hours.
          </div>
        )}
      </div>

      {storage.hosts.length > 1 && (
        <table className="data-table">
          <thead>
            <tr><th>Server</th><th>Rows</th><th>On disk</th><th>Parts</th></tr>
          </thead>
          <tbody>
            {storage.hosts.map((host) => (
              <tr key={host.host}>
                <td>{host.host}</td>
                <td>{formatRows(host.rows)}</td>
                <td>{formatBytes(host.bytesOnDisk)}</td>
                <td>{Number(host.parts).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export default function OtelStorage() {
  const toast = useToast();
  const navigate = useNavigate();
  const { auth } = useAuth();
  const { selectedClusterId } = useConnection();
  const themeKey = useThemeKey();
  const [model, setModel] = useState(null);
  const [sources, setSources] = useState(null);
  const [sourceId, setSourceId] = useState(null);
  const [storage, setStorage] = useState(null);
  const [loading, setLoading] = useState(false);
  const [changing, setChanging] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!selectedClusterId) return;
    Promise.all([apiFetch("/api/otel/model"), apiFetch(`/api/otel/sources?clusterId=${encodeURIComponent(selectedClusterId)}`)])
      .then(([nextModel, nextSources]) => {
        setModel(nextModel);
        setSources(nextSources);
        const remembered = nextSources.find((source) => String(source.id) === rememberedSource());
        setSourceId(remembered?.id ?? nextSources[0]?.id ?? null);
      })
      .catch((error) => toast.error(error.message));
  }, [selectedClusterId, toast]);

  useEffect(() => {
    if (!sourceId) return;
    let cancelled = false;
    // A reload after a change keeps the old numbers until the new ones come.
    setLoading(true);
    apiFetch(`/api/otel/sources/${sourceId}/storage`)
      .then((result) => !cancelled && setStorage(result))
      .catch((error) => !cancelled && toast.error(error.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [sourceId, toast, reloadKey]);

  const isAdmin = auth?.role === "admin" || auth?.role === "superadmin";
  // Editors and admins can change a table, as their own ClickHouse user.
  const canChange = isAdmin || auth?.role === "editor";
  // The dialog keeps the part, so it shows the new numbers after a change.
  const changingStorage = storage?.mappings.find((item) => item.part === changing) ?? null;

  if (!sources || !model) {
    return (
      <div className="page-content">
        <div className="loading-spinner" />
      </div>
    );
  }

  return (
    <div className="page-content">
      <div className="section-header">
        <h2 className="section-title"><Icon className="ti ti-database" /> OTel Storage</h2>
        {sources.length > 0 && (
          <Select
            aria-label="OTel source"
            value={String(sourceId ?? "")}
            onChange={(event) => {
              setStorage(null);
              setSourceId(Number(event.target.value));
              rememberSource(event.target.value);
            }}
            style={{ width: 260 }}
          >
            {sources.map((source) => <option key={source.id} value={String(source.id)}>{source.name}</option>)}
          </Select>
        )}
      </div>

      <p className="otel-intro">
        What the OTel tables cost on disk, and whether they are healthy. Large attribute columns and a long TTL are the
        usual reasons for a large table. Editors and admins can change the TTL, the indexes and the codecs with
        Change table.
      </p>

      {sources.length === 0 && (
        <div className="empty-state" style={{ padding: 40 }}>
          <Icon className="ti ti-topology-star-3" />
          <p>
            No OTel source on this cluster yet.{" "}
            {isAdmin ? (
              <button type="button" className="otel-link" onClick={() => navigate("/admin/otel-sources")}>Add one in OTel Sources.</button>
            ) : (
              "Ask an admin to add one in Control panel > OTel Sources."
            )}
          </p>
        </div>
      )}

      {storage?.highLimitsInUse?.length > 0 && (
        <Notice tone="warning" style={{ marginBottom: 12 }}>
          Some OTel limits in App Config are above their safe value ({storage.highLimitsInUse.join(", ")}). Heavy OTel
          queries can slow down the cluster for everyone.
        </Notice>
      )}

      {loading && !storage && <div className="loading-spinner" />}

      {storage?.mappings.map((item) => (
        <TableStorage
          key={item.part}
          storage={item}
          partLabel={model.parts[item.part]?.label ?? item.part}
          themeKey={themeKey}
          onChangeTable={canChange && !item.missing ? () => setChanging(item.part) : null}
        />
      ))}

      {changingStorage && (
        <TableActions
          storage={changingStorage}
          sourceId={sourceId}
          clusterId={selectedClusterId}
          partLabel={model.parts[changing]?.label ?? changing}
          onClose={() => setChanging(null)}
          onChanged={() => setReloadKey((value) => value + 1)}
        />
      )}
    </div>
  );
}
