// SPDX-License-Identifier: Apache-2.0
// MappingReview.jsx - review and edit the mapping of one OTel table.
//
// One row for each field of the common model: the column it reads, its key or
// unit, sample values before and after conversion, and its status. The
// preview runs again shortly after each change.

import { useEffect, useState } from "react";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import { Badge, Button, Input } from "../ui/index.jsx";
import { apiFetch } from "../../utils/api.js";
import {
  DRAWER_MENU_Z_INDEX,
  NOT_MAPPED,
  FIXED_VALUE,
  COMBINED,
  choiceOf,
  describeCombined,
  specForChoice,
  withKey,
  isMapOrJsonType,
  isNumberType,
  previewText,
} from "./otelMapping.js";

const PREVIEW_DELAY_MS = 500;
const SAMPLES_SHOWN = 2;

function FieldStatus({ required, mapped, messages }) {
  if (messages?.length) return <Badge tone="warning" title={messages.join(" ")}>Check</Badge>;
  if (!mapped) return required ? <Badge tone="danger">Missing</Badge> : <Badge tone="neutral">Not mapped</Badge>;
  return <Badge tone="success">OK</Badge>;
}

function Samples({ preview }) {
  if (!preview) return <span className="otel-muted">-</span>;
  const raws = preview.raw.slice(0, SAMPLES_SHOWN);
  return (
    <div className="otel-samples">
      {raws.map((raw, index) => (
        <div key={index} className="otel-sample">
          <span className="otel-sample-raw" title={previewText(raw)}>{previewText(raw)}</span>
          {preview.value && (
            <>
              <Icon className="ti ti-chevron-right" />
              <span className="otel-sample-value" title={previewText(preview.value[index])}>
                {previewText(preview.value[index])}
              </span>
            </>
          )}
        </div>
      ))}
      {raws.length === 0 && <span className="otel-muted">No rows</span>}
    </div>
  );
}

export default function MappingReview({ clusterId, queryMode, chClusterName, draft, model, timeUnits, saveProblems, onChange, onRemove }) {
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState(null);
  const [loading, setLoading] = useState(false);
  const part = model.parts[draft.part];

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const result = await apiFetch("/api/otel/sources/preview", {
          method: "POST",
          body: JSON.stringify({ clusterId, queryMode, chClusterName, mapping: draft }),
        });
        if (!cancelled) {
          setPreview(result);
          setPreviewError(null);
        }
      } catch (error) {
        if (!cancelled) setPreviewError(error.message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, PREVIEW_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [clusterId, queryMode, chClusterName, draft]);

  const columns = preview?.columns || [];
  const columnType = (name) => columns.find((column) => column.name === name)?.type;
  const previewOf = (field) => preview?.fields?.find((item) => item.field === field);

  // Problems of the preview check, and of the last save, for each field.
  const messagesOf = (field) => [
    ...(preview?.problems || []).filter((problem) => problem.field === field).map((problem) => problem.message),
    ...(saveProblems?.[field] || []),
  ];
  const tableMessages = [
    ...(preview?.problems || []).filter((problem) => problem.field === null).map((problem) => problem.message),
    ...(saveProblems?.table || []),
  ];

  function setField(field, spec) {
    onChange({ ...draft, fields: { ...draft.fields, [field]: spec } });
  }

  return (
    <div className="card otel-mapping">
      <div className="otel-mapping-header">
        <div>
          <div className="otel-mapping-title">
            {part.label} <span className="otel-muted">from</span> <code>{draft.database}.{draft.table}</code>
          </div>
          <div className="otel-muted otel-small">
            {draft.provider ? `${draft.provider}. ${draft.fits ? `${draft.fits}.` : ""}` : "Custom mapping."}
            {preview && ` Sample rows from the last ${Math.round(preview.rangeMinutes / 60)} hours.`}
          </div>
        </div>
        <div className="otel-mapping-actions">
          {loading && <span className="otel-muted otel-small">Updating preview...</span>}
          <Button variant="secondary" size="sm" onClick={onRemove} title="Remove this table from the source">
            <Icon className="ti ti-trash" />
          </Button>
        </div>
      </div>

      {previewError && <div className="otel-problem">{previewError}</div>}
      {tableMessages.map((message) => <div key={message} className="otel-problem">{message}</div>)}

      <div className="otel-table-scroll">
        <table className="data-table otel-review-table">
          <thead>
            <tr>
              <th>Field</th>
              <th>Column</th>
              <th>Key, unit or value</th>
              <th>Sample: stored, then shown</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {Object.entries(part.fields).map(([field, fieldModel]) => {
              const spec = draft.fields[field];
              const choice = choiceOf(spec);
              const type = spec?.column ? columnType(spec.column) : undefined;
              const guessedUnit = preview?.guessedUnits?.[field];
              const showKey = spec?.column && isMapOrJsonType(type) && fieldModel.kind !== "attributes";
              const showUnit = spec?.column && (fieldModel.kind === "duration" || (fieldModel.kind === "time" && isNumberType(type)));
              return (
                <tr key={field}>
                  <td>
                    {fieldModel.label}
                    {fieldModel.required && <span className="otel-required" title="Required"> *</span>}
                  </td>
                  <td>
                    <Select isHigherZindex={DRAWER_MENU_Z_INDEX}
                      aria-label={`Column for ${fieldModel.label}`}
                      value={choice}
                      onChange={(event) => setField(field, specForChoice(event.target.value, spec, fieldModel.kind))}
                      style={{ minWidth: 200 }}
                    >
                      <option value={NOT_MAPPED}>Not mapped</option>
                      {choice === COMBINED && <option value={COMBINED}>Combined: {describeCombined(spec)}</option>}
                      <option value={FIXED_VALUE}>Fixed value</option>
                      {columns.map((column) => (
                        <option key={column.name} value={column.name}>{column.name} ({column.type})</option>
                      ))}
                      {spec?.column && !columnType(spec.column) && <option value={spec.column}>{spec.column}</option>}
                    </Select>
                  </td>
                  <td>
                    {choice === FIXED_VALUE && (
                      <Input
                        aria-label={`Fixed value for ${fieldModel.label}`}
                        value={spec.constant}
                        maxLength={200}
                        onChange={(event) => setField(field, { constant: event.target.value })}
                        style={{ width: 160 }}
                      />
                    )}
                    {showKey && (
                      <Input
                        aria-label={`Key for ${fieldModel.label}`}
                        placeholder="key, for example service.name"
                        value={spec.key ?? ""}
                        maxLength={200}
                        onChange={(event) => setField(field, withKey(spec, event.target.value))}
                        style={{ width: 200 }}
                      />
                    )}
                    {showUnit && (
                      <div className="otel-unit">
                        <Select isHigherZindex={DRAWER_MENU_Z_INDEX}
                          aria-label={`Unit for ${fieldModel.label}`}
                          value={spec.unit || "auto"}
                          onChange={(event) => setField(field, { ...spec, unit: event.target.value })}
                          style={{ width: 90 }}
                        >
                          {timeUnits.map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                        </Select>
                        {guessedUnit && guessedUnit !== spec.unit && (
                          <Button variant="secondary" size="sm" onClick={() => setField(field, { ...spec, unit: guessedUnit })}>
                            Use {guessedUnit}
                          </Button>
                        )}
                      </div>
                    )}
                  </td>
                  <td><Samples preview={previewOf(field)} /></td>
                  <td>
                    <FieldStatus required={fieldModel.required} mapped={Boolean(spec)} messages={messagesOf(field)} />
                    {messagesOf(field).map((message) => <div key={message} className="otel-problem otel-small">{message}</div>)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
