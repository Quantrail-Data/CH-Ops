// SPDX-License-Identifier: Apache-2.0
// SpanDetails.jsx - all data of one span: times, status, attributes, resource
// and events. The waterfall loads only the light fields of each span, so this
// panel reads the rest when a span is selected.

import { useEffect, useState } from "react";
import Icon from "../common/Icon.jsx";
import { Badge, Button, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { SqlButton } from "./TraceExplorer.jsx";
import { formatDurationMs, formatDurationNs, formatSpanTime } from "./traceHelpers.js";

function KeyValueTable({ title, values }) {
  const entries = Object.entries(values || {}).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div className="otel-detail-block">
      <div className="otel-detail-title">{title} <span className="otel-muted">({entries.length})</span></div>
      {entries.length === 0 ? (
        <div className="otel-muted otel-small">None</div>
      ) : (
        <table className="otel-kv-table">
          <tbody>
            {entries.map(([key, value]) => (
              <tr key={key}>
                <td className="otel-kv-key">{key}</td>
                <td className="otel-kv-value">{typeof value === "string" ? value : JSON.stringify(value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Events({ events, startNs }) {
  if (!events.length) return null;
  return (
    <div className="otel-detail-block">
      <div className="otel-detail-title">Events <span className="otel-muted">({events.length})</span></div>
      {events.map((event, index) => (
        <div key={index} className="otel-event">
          <div>
            <b>{event.name}</b>
            {event.timeNs && (
              <span className="otel-muted otel-small"> at {formatDurationMs(Number(BigInt(event.timeNs) - BigInt(startNs)) / 1e6)} into the span</span>
            )}
          </div>
          <KeyValueTable title="Attributes" values={event.attributes} />
        </div>
      ))}
    </div>
  );
}

// Links point to spans of other traces, or of the same trace. SigNoz does
// not keep link attributes, so its links show none.
function Links({ links, traceId, onOpenLink }) {
  if (!links?.length) return null;
  return (
    <div className="otel-detail-block">
      <div className="otel-detail-title">Links <span className="otel-muted">({links.length})</span></div>
      {links.map((link, index) => (
        <div key={`${link.traceId}-${link.spanId}-${index}`} className="otel-event">
          <div className="otel-link-row">
            <span>
              {link.traceId === traceId ? "Span in this trace" : "Trace"} <code>{link.traceId}</code>
              {link.spanId && <> span <code>{link.spanId}</code></>}
            </span>
            <Button variant="ghost" size="sm" onClick={() => onOpenLink(link)}>
              <Icon className="ti ti-external-link" /> Open
            </Button>
          </div>
          {Object.keys(link.attributes || {}).length > 0 && <KeyValueTable title="Attributes" values={link.attributes} />}
        </div>
      ))}
    </div>
  );
}

export default function SpanDetails({ sourceId, traceId, span, offsetMs, onOpenLink }) {
  const [state, setState] = useState({ data: null, error: null });

  useEffect(() => {
    let cancelled = false;
    setState({ data: null, error: null });
    const query = new URLSearchParams({ sourceId: String(sourceId), startNs: span.startNs });
    apiFetch(`/api/otel/traces/${traceId}/spans/${span.spanId}?${query}`)
      .then((data) => !cancelled && setState({ data, error: null }))
      .catch((error) => !cancelled && setState({ data: null, error: error.message }));
    return () => {
      cancelled = true;
    };
  }, [sourceId, traceId, span.spanId, span.startNs]);

  const details = state.data;
  return (
    <div className="card otel-span-details p-3 " style={{padding:"10px"}}>
      <div className="otel-section-title">
        <span className="otel-ellipsis" title={span.name}>{span.name}</span>
        <SqlButton sql={details?.sql} />
      </div>
      <div className="otel-span-facts">
        <span className="otel-muted">Service</span><span>{span.service}</span>
        <span className="otel-muted">Duration</span><span>{formatDurationNs(span.durationNs)}</span>
        <span className="otel-muted">Starts</span><span>{formatSpanTime(span.startNs)} ({formatDurationMs(offsetMs)} into the trace)</span>
        {span.kind && <><span className="otel-muted">Kind</span><span>{span.kind}</span></>}
        <span className="otel-muted">Status</span>
        <span>
          {span.status === "error" ? <Badge tone="danger">error</Badge> : span.status}
          {span.statusMessage && <span className="otel-error-text"> {span.statusMessage}</span>}
        </span>
        <span className="otel-muted">Span id</span><code>{span.spanId}</code>
        <span className="otel-muted">Parent id</span><code>{span.parentSpanId || "none (root span)"}</code>
      </div>
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {!details && !state.error && <div className="loading-spinner" />}
      {details && (
        <>
          <Links links={details.links} traceId={traceId} onOpenLink={onOpenLink} />
          <Events events={details.events} startNs={span.startNs} />
          <KeyValueTable title="Span attributes" values={details.attributes} />
          <KeyValueTable title="Resource attributes" values={details.resource} />
        </>
      )}
    </div>
  );
}
