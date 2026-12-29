// SPDX-License-Identifier: Apache-2.0
// OtelTraces.jsx - the Traces page. Without a trace id in the route it shows
// the explorer; with one, it shows that trace. The filters live in the URL.

import { useMemo, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import Icon from "../common/Icon.jsx";
import { Notice } from "../ui/index.jsx";
import { useAuth, useConnection } from "../../App.jsx";
import OtelToolbar from "./OtelToolbar.jsx";
import TraceExplorer from "./TraceExplorer.jsx";
import TraceView from "./TraceView.jsx";
import { pickSource, rememberSource, useOtelSources, useThemeKey } from "./otelHooks.js";
import { readTraceQuery, writeTraceQuery } from "./traceHelpers.js";
import "./otel.css";

export const SPAN_LOG_MAPPING = "clickhouse-span-log";

// Same rule as isSpanLogSource in src/backend/otel/model.js.
export function isSpanLogSource(source) {
  return (source?.mappings || []).some(
    (mapping) =>
      mapping.part === "traces" &&
      (mapping.baseMappingId === SPAN_LOG_MAPPING ||
        (mapping.database === "system" && mapping.table === "opentelemetry_span_log")),
  );
}

export function NoSourceYet({ isAdmin, what }) {
  const navigate = useNavigate();
  return (
    <div className="empty-state" style={{ padding: 40,height:"80vh" }}>
      <Icon className="ti ti-topology-star-3" />
      <p>
        No OTel source with {what} on this cluster yet.{" "}
        {isAdmin ? (
          <button type="button" className="otel-link" onClick={() => navigate("/admin/otel-sources")}>Add one in OTel Sources.</button>
        ) : (
          "Ask an admin to add one in Control panel > OTel Sources."
        )}
      </p>
    </div>
  );
}

export default function OtelTraces() {
  const { traceId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const { auth } = useAuth();
  const { selectedClusterId } = useConnection();
  const { model, sources, allSources, error } = useOtelSources(selectedClusterId, "traces");
  const themeKey = useThemeKey();
  const [refreshKey, setRefreshKey] = useState(0);
  const query = useMemo(() => readTraceQuery(searchParams), [searchParams]);
  const source = pickSource(sources, query.sourceId);
  const isAdmin = auth?.role === "admin" || auth?.role === "superadmin";

  function changeQuery(next) {
    setSearchParams(writeTraceQuery({ ...next, sourceId: next.sourceId ?? source?.id }));
  }

  if (error) {
    return (
      <div className="page-content">
        <Notice tone="danger">{error}</Notice>
      </div>
    );
  }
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
        <h2 className="section-title"><Icon className="ti ti-list-tree" /> Traces</h2>
        {source && !traceId && (
          <OtelToolbar
            viewsPage="traces"
            sources={sources}
            sourceId={source.id}
            onSourceChange={(id) => {
              rememberSource(id);
              changeQuery({ sourceId: id, range: query.range, filters: {} });
            }}
            range={query.range}
            onRangeChange={(range) => changeQuery({ ...query, range })}
            maxRangeMinutes={model.limits.maxRangeMinutes}
            defaultMinutes={model.limits.defaultRangeMinutes}
            onRefresh={() => setRefreshKey((value) => value + 1)}
          />
        )}
      </div>

      {!source && <NoSourceYet isAdmin={isAdmin} what="traces" />}
      {source && traceId && (
        <TraceView
          key={traceId}
          source={source}
          allSources={allSources || []}
          traceId={traceId}
          around={searchParams.get("around")}
          refreshKey={refreshKey}
          themeKey={themeKey}
        />
      )}
      {source && !traceId && (
        <TraceExplorer
          key={source.id}
          source={source}
          isSpanLog={isSpanLogSource(source)}
          query={query}
          onQueryChange={changeQuery}
          refreshKey={refreshKey}
          themeKey={themeKey}
        />
      )}
    </div>
  );
}
