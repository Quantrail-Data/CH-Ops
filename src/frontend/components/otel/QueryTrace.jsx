// SPDX-License-Identifier: Apache-2.0
// QueryTrace.jsx - opens the trace of one ClickHouse query. The Queries page
// links here with ?qid=<query id>. CHOps looks for the query in the span log
// sources of the cluster, then shows the trace.

import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import Icon from "../common/Icon.jsx";
import { Button, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { useAuth, useConnection } from "../../App.jsx";
import { spanStartIso } from "./traceHelpers.js";
import "./otel.css";

export default function QueryTrace() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { auth } = useAuth();
  const { selectedClusterId } = useConnection();
  const [problem, setProblem] = useState(null);
  const queryId = searchParams.get("qid") || "";
  const isAdmin = auth?.role === "admin" || auth?.role === "superadmin";

  useEffect(() => {
    if (!selectedClusterId || !queryId) return undefined;
    let cancelled = false;
    const query = new URLSearchParams({ clusterId: selectedClusterId, queryId });
    apiFetch(`/api/otel/traces/by-query?${query}`)
      .then((found) => {
        if (cancelled) return;
        const target = new URLSearchParams({ source: String(found.sourceId), around: spanStartIso(found.startNs) });
        navigate(`/otel/traces/${found.traceId}?${target}`, { replace: true });
      })
      .catch((error) => !cancelled && setProblem({ message: error.message, reason: error.data?.reason }));
    return () => {
      cancelled = true;
    };
  }, [selectedClusterId, queryId, navigate]);

  return (
    <div className="page-content">
      <div className="section-header">
        <h2 className="section-title"><Icon className="ti ti-list-tree" /> Trace of a query</h2>
      </div>
      <p className="otel-intro">
        Query <code>{queryId || "(none)"}</code>
      </p>
      {!queryId && <Notice tone="warning">Open this page from the Queries page: choose Trace in the Open in list.</Notice>}
      {queryId && !problem && <div className="loading-spinner" />}
      {problem && (
        <Notice tone={problem.reason ? "warning" : "danger"}>
          <p>{problem.message}</p>
          {problem.reason === "no-trace" && (
            <p>
              ClickHouse writes a query to the span log only when tracing is on for that query. In the SQL editor, add{" "}
              <code>SETTINGS opentelemetry_start_trace_probability = 1</code> to the query and run it again. Other HTTP
              clients must send a <code>traceparent</code> header.
            </p>
          )}
          {problem.reason === "no-source" && isAdmin && (
            <Button variant="secondary" size="sm" onClick={() => navigate("/admin/otel-sources")}>Open OTel Sources</Button>
          )}
        </Notice>
      )}
    </div>
  );
}
