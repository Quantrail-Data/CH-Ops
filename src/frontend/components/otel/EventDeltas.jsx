// SPDX-License-Identifier: Apache-2.0
// EventDeltas.jsx - "Compare slow and fast" on the Traces page: the attribute
// values whose share differs most between two groups of the filtered spans.
// A click on a value adds it as a filter.

import { useEffect, useState } from "react";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import { Button, Notice } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import { CommitInput, SqlButton } from "./TraceExplorer.jsx";

const MODES = [
  ["duration", "Slow and fast spans"],
  ["errors", "Spans with and without an error"],
];

function percent(share) {
  return `${(share * 100).toFixed(share >= 0.1 ? 0 : 1)}%`;
}

// The filter that a result adds to the Traces page.
export function filterForDelta(filters, result) {
  if (result.scope === "field" && result.key === "service")
    return { ...filters, service: result.value, name: "" };
  if (result.scope === "field" && result.key === "span name")
    return { ...filters, name: result.value };
  const attributes = (filters.attributes || []).filter(
    (item) =>
      !(
        item.key === result.key &&
        item.resource === (result.scope === "resource")
      ),
  );
  return {
    ...filters,
    attributes: [
      ...attributes,
      {
        key: result.key,
        value: result.value,
        resource: result.scope === "resource",
      },
    ],
  };
}

export default function EventDeltas({
  sourceId,
  range,
  filters,
  onFiltersChange,
  refreshKey,
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState("duration");
  const [thresholdMs, setThresholdMs] = useState("");
  const [state, setState] = useState({
    data: null,
    error: null,
    loading: false,
  });
  const body = JSON.stringify({
    sourceId,
    range,
    filters,
    mode,
    thresholdMs:
      mode === "duration" && thresholdMs !== "" ? Number(thresholdMs) : null,
  });

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setState((previous) => ({ ...previous, loading: true, error: null }));
    apiFetch("/api/otel/traces/deltas", { method: "POST", body })
      .then(
        (data) => !cancelled && setState({ data, error: null, loading: false }),
      )
      .catch(
        (error) =>
          !cancelled &&
          setState({ data: null, error: error.message, loading: false }),
      );
    return () => {
      cancelled = true;
    };
  }, [open, body, refreshKey]);

  if (!open) {
    return (
      <div className="otel-section-title otel-chart-closed">
        <span>Compare</span>
        <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
          <Icon className="ti ti-arrows-diff" /> Compare slow and fast spans
        </Button>
      </div>
    );
  }

  const data = state.data;
  const groupA = mode === "duration" ? "Slow" : "Error";
  const groupB = mode === "duration" ? "Fast" : "No error";
  return (
    <div className="card otel-section otel-deltas">
      <div className="otel-section-title">
        <span>
          What differs between{" "}
          {mode === "duration"
            ? "slow and fast spans"
            : "spans with and without an error"}
          {data && (
            <span className="otel-muted otel-small">
              {" "}
              {mode === "duration" &&
                `slow is ${data.thresholdMs} ms or more, `}
              {data.spans.a.toLocaleString()} and{" "}
              {data.spans.b.toLocaleString()} spans
              {(data.spans.a > data.sampled.a ||
                data.spans.b > data.sampled.b) &&
                `, a sample of ${data.sampled.a.toLocaleString()} and ${data.sampled.b.toLocaleString()}`}
            </span>
          )}
        </span>
        <span className="otel-mapping-actions">
          {state.loading && (
            <span className="otel-muted otel-small">Loading...</span>
          )}
          <SqlButton sql={data?.sql} />
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setOpen(false)}
            aria-label="Close the comparison"
          >
            <Icon className="ti ti-x" />
          </Button>
        </span>
      </div>
      <div className="otel-filter-row">
        <Select
          aria-label="Compare"
          value={mode}
          onChange={(event) => setMode(event.target.value)}
          style={{ width: 260 }}
        >
          {MODES.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
        {mode === "duration" && (
          <CommitInput
            aria-label="Slow from (ms)"
            placeholder="Slow from ms (p90)"
            value={thresholdMs}
            maxLength={12}
            onCommit={(value) =>
              setThresholdMs(
                value.trim() === "" || Number.isFinite(Number(value))
                  ? value.trim()
                  : thresholdMs,
              )
            }
            style={{ width: 170 }}
          />
        )}
      </div>
      {state.error && (
        <Notice tone="danger" style={{ marginTop: 8 }}>
          {state.error}
        </Notice>
      )}
      {data && !data.results.length && (
        <div className="otel-muted otel-small">
          There are not enough spans in both groups to compare.
        </div>
      )}
      {data?.results.length > 0 && (
        <div className="otel-table-scroll">
          <table className="data-table otel-compact-table otel-deltas-table">
            <thead>
              <tr>
                <th>Value</th>
                <th>{groupA}</th>
                <th>{groupB}</th>
                <th aria-label="Add as a filter" />
              </tr>
            </thead>
            <tbody>
              {data.results.map((result) => (
                <tr key={`${result.scope}:${result.key}:${result.value}`}>
                  <td className="otel-deltas-value">
                    <span className="otel-muted">
                      {result.key}
                      {result.scope === "resource" ? " (resource)" : ""} =
                    </span>{" "}
                    {result.value}
                  </td>
                  <td>
                    <span className="otel-share">
                      <span
                        className="otel-share-bar is-a"
                        style={{ width: `${Math.round(result.shareA * 100)}%` }}
                      />
                    </span>{" "}
                    {percent(result.shareA)}
                  </td>
                  <td>
                    <span className="otel-share">
                      <span
                        className="otel-share-bar is-b"
                        style={{ width: `${Math.round(result.shareB * 100)}%` }}
                      />
                    </span>{" "}
                    {percent(result.shareB)}
                  </td>
                  <td>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        onFiltersChange(filterForDelta(filters, result))
                      }
                    >
                      Filter
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
