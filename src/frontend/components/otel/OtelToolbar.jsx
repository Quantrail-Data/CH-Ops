// SPDX-License-Identifier: Apache-2.0
// OtelToolbar.jsx - the source picker and the time range picker at the top of
// the OTel data pages.

import { useState } from "react";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import { Button } from "../ui/index.jsx";
import { DateTimePicker } from "../layout/DateTimePicker.jsx";
import { RANGE_PRESETS } from "./traceHelpers.js";
import SavedViews from "./SavedViews.jsx";

const CUSTOM = "custom";

function padTwo(number) {
  return String(number).padStart(2, "0");
}

// An ISO time as the local "YYYY-MM-DD HH:MM:SS" text of DateTimePicker.
function localText(iso) {
  const date = new Date(iso);
  return `${date.getFullYear()}-${padTwo(date.getMonth() + 1)}-${padTwo(date.getDate())} ${padTwo(date.getHours())}:${padTwo(date.getMinutes())}:${padTwo(date.getSeconds())}`;
}

function isoFromLocal(text) {
  return new Date(text.replace(" ", "T")).toISOString();
}

// "viewsPage" (traces, logs or metrics) adds the Views menu.
export default function OtelToolbar({ sources, sourceId, onSourceChange, range, onRangeChange, maxRangeMinutes, defaultMinutes, onRefresh, viewsPage }) {
  const presets = RANGE_PRESETS.filter((preset) => preset.minutes <= maxRangeMinutes);
  const custom = Boolean(range?.from && range?.to);
  const [draft, setDraft] = useState(null);
  const defaultPreset = presets.find((preset) => preset.minutes === defaultMinutes)?.id ?? "";
  const choice = draft ? CUSTOM : custom ? CUSTOM : range?.preset || defaultPreset;

  function chooseRange(value) {
    if (value === CUSTOM) {
      const to = new Date();
      const from = new Date(to.getTime() - defaultMinutes * 60000);
      setDraft({ from: localText(range?.from || from.toISOString()), to: localText(range?.to || to.toISOString()) });
      return;
    }
    setDraft(null);
    onRangeChange({ preset: value });
  }

  function applyCustom() {
    onRangeChange({ from: isoFromLocal(draft.from), to: isoFromLocal(draft.to) });
    setDraft(null);
  }

  return (
    <div className="otel-toolbar">
      {viewsPage && <SavedViews page={viewsPage} sourceId={sourceId} />}
      {sources.length > 1 && (
        <Select aria-label="OTel source" value={String(sourceId ?? "")} onChange={(event) => onSourceChange(Number(event.target.value))} style={{ width: 220 }}>
          {sources.map((source) => <option key={source.id} value={String(source.id)}>{source.name}</option>)}
        </Select>
      )}
      {sources.length === 1 && (
        <span className="otel-muted otel-small" title="The only OTel source of this cluster for this page">
          Source: <b>{sources[0].name}</b>
        </span>
      )}
      <Select aria-label="Time range" value={choice} onChange={(event) => chooseRange(event.target.value)} style={{ width: 170 }}>
        {!defaultPreset && !range?.preset && !custom && <option value="">Last {defaultMinutes} minutes</option>}
        {presets.map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}
        <option value={CUSTOM}>Custom range</option>
      </Select>
      {(draft || custom) && (
        <div className="otel-custom-range">
          <DateTimePicker
            label="From"
            value={draft?.from ?? localText(range.from)}
            onChange={(value) => setDraft({ ...(draft || { to: localText(range.to) }), from: value })}
          />
          <DateTimePicker
            label="To"
            value={draft?.to ?? localText(range.to)}
            onChange={(value) => setDraft({ ...(draft || { from: localText(range.from) }), to: value })}
          />
          {draft && <Button variant="primary" size="sm" onClick={applyCustom}>Apply</Button>}
        </div>
      )}
      <Button variant="secondary" size="sm" onClick={onRefresh} aria-label="Refresh" title="Refresh">
        <Icon className="ti ti-refresh" />
      </Button>
    </div>
  );
}
