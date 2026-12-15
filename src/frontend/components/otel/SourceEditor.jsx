// SPDX-License-Identifier: Apache-2.0
// SourceEditor.jsx - add or change an OTel source, in a drawer.
//
// 1. The admin chooses the type of the source: the OpenTelemetry Collector
//    exporter, SigNoz, the ClickHouse span log, or Custom. The type gives the
//    parts (traces, logs, metrics) and the mapping of each part.
// 2. For each part, the admin chooses a database and a table. A table with the
//    usual name of the type is filled in first. The admin can change it.
// 3. Each chosen table gets a review card (MappingReview.jsx).
// 4. Save sends the whole source. The server checks it again against the
//    real columns, and the problems it finds show on the cards.

import { useEffect, useMemo, useState } from "react";
import Icon from "../common/Icon.jsx";
import Select from "../common/Select.jsx";
import { Button, FormField, Input, Notice } from "../ui/index.jsx";
import { Modal } from "../ui/modal.jsx";
import { apiFetch } from "../../utils/api.js";
import { useToast } from "../layout/Toast.jsx";
import MappingReview from "./MappingReview.jsx";
import {
  CUSTOM_TYPE,
  DRAWER_MENU_Z_INDEX,
  cleanFields,
  databasesOf,
  guessTable,
  problemsByPart,
  sourceTypes,
  tableKey,
  uniqueName,
} from "./otelMapping.js";

function draftFromSavedMapping(mapping, model) {
  const builtIn = model.builtInMappings.find((item) => item.id === mapping.baseMappingId);
  return {
    part: mapping.part,
    baseMappingId: mapping.baseMappingId,
    provider: builtIn?.provider,
    fits: builtIn?.fits,
    database: mapping.database,
    table: mapping.table,
    fields: mapping.fields,
  };
}

function typeOfSource(source, model) {
  const builtIn = model.builtInMappings.find((item) => item.id === source?.mappings[0]?.baseMappingId);
  return builtIn?.provider ?? CUSTOM_TYPE;
}

export default function SourceEditor({ clusterId, model, source, otherSources = [], onClose, onSaved }) {
  const toast = useToast();
  const types = useMemo(() => sourceTypes(model.builtInMappings, model.parts), [model]);
  const [typeName, setTypeName] = useState(() => (source ? typeOfSource(source, model) : ""));
  const [drafts, setDrafts] = useState(() => (source ? source.mappings.map((mapping) => draftFromSavedMapping(mapping, model)) : []));
  // The database chosen for a part before its table is chosen.
  const [databaseOf, setDatabaseOf] = useState(() => Object.fromEntries((source?.mappings || []).map((mapping) => [mapping.part, mapping.database])));
  // Tables that do not have the required columns of the type: part -> labels.
  const [missing, setMissing] = useState({});
  const [name, setName] = useState(source?.name ?? "");
  const [nameChanged, setNameChanged] = useState(Boolean(source));
  const [queryMode, setQueryMode] = useState(source?.queryMode ?? "direct");
  const [chClusterName, setChClusterName] = useState(source?.chClusterName ?? "");
  const [clickHouseClusters, setClickHouseClusters] = useState([]);
  const [tables, setTables] = useState(null);
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState({});

  const type = types.find((item) => item.name === typeName);
  const databases = useMemo(() => databasesOf(tables || []), [tables]);
  const takenNames = otherSources.map((other) => other.name);
  const usedBy = useMemo(() => {
    const result = new Map();
    for (const other of otherSources) for (const mapping of other.mappings) result.set(tableKey(mapping), other.name);
    return result;
  }, [otherSources]);

  useEffect(() => {
    const query = `clusterId=${encodeURIComponent(clusterId)}`;
    apiFetch(`/api/otel/tables?${query}`).then(setTables).catch((error) => toast.error(error.message));
    apiFetch(`/api/otel/clickhouse-clusters?${query}`).then(setClickHouseClusters).catch(() => setClickHouseClusters([]));
  }, [clusterId, toast]);

  // The draft of one part with the mapping of the type applied to the table.
  async function draftFor(partType, database, table) {
    if (!partType.mappingId) return { draft: { part: partType.part, baseMappingId: null, database, table, fields: {} }, missingRequired: [] };
    const result = await apiFetch("/api/otel/sources/apply-mapping", {
      method: "POST",
      body: JSON.stringify({ clusterId, mappingId: partType.mappingId, database, table }),
    });
    const { missingRequired, ...draft } = result;
    return { draft, missingRequired };
  }

  async function chooseType(nextName) {
    const nextType = types.find((item) => item.name === nextName);
    setTypeName(nextName);
    setDrafts([]);
    setMissing({});
    if (!nameChanged) setName(nextName ? uniqueName(nextName, takenNames) : "");
    if (!nextType) return;

    // Fill in the tables with the usual names of this type. A table that
    // another source reads is not filled in.
    const firstDatabase = Object.values(databaseOf).find(Boolean) || null;
    const guesses = nextType.parts
      .map((partType) => ({ partType, guess: guessTable(partType.defaultTable, tables || [], firstDatabase) }))
      .filter(({ guess }) => guess && !usedBy.has(tableKey(guess)));
    setDatabaseOf(Object.fromEntries(guesses.map(({ partType, guess }) => [partType.part, guess.database])));
    try {
      const results = await Promise.all(guesses.map(({ partType, guess }) => draftFor(partType, guess.database, guess.table)));
      setDrafts(results.map((result) => result.draft));
      setMissing(Object.fromEntries(results.filter((result) => result.missingRequired.length).map((result) => [result.draft.part, result.missingRequired])));
    } catch (error) {
      toast.error(error.message);
    }
  }

  async function chooseTable(partType, database, table) {
    const others = drafts.filter((draft) => draft.part !== partType.part);
    const otherMissing = { ...missing };
    delete otherMissing[partType.part];
    if (!table) {
      setDrafts(others);
      setMissing(otherMissing);
      return;
    }
    try {
      const { draft, missingRequired } = await draftFor(partType, database, table);
      setDrafts([...others, draft]);
      setMissing(missingRequired.length ? { ...otherMissing, [partType.part]: missingRequired } : otherMissing);
    } catch (error) {
      toast.error(error.message);
    }
  }

  function chooseDatabase(partType, database) {
    setDatabaseOf({ ...databaseOf, [partType.part]: database });
    const draft = drafts.find((item) => item.part === partType.part);
    if (draft && draft.database !== database) chooseTable(partType, database, "");
  }

  function replaceDraft(part, next) {
    setDrafts((current) => current.map((draft) => (draft.part === part ? next : draft)));
  }

  async function save() {
    setSaving(true);
    setProblems({});
    const body = {
      clusterId,
      source: {
        name,
        queryMode,
        chClusterName: queryMode === "cluster" ? chClusterName : null,
        mappings: drafts.map((draft) => ({
          part: draft.part,
          baseMappingId: draft.baseMappingId,
          database: draft.database,
          table: draft.table,
          fields: cleanFields(draft.fields),
        })),
      },
    };
    try {
      const saved = await apiFetch(source ? `/api/otel/sources/${source.id}` : "/api/otel/sources", {
        method: source ? "PUT" : "POST",
        body: JSON.stringify(body),
      });
      toast.success(source ? "Source saved." : "Source added.");
      onSaved(saved);
    } catch (error) {
      if (error.status === 422) setProblems(problemsByPart(error.data?.problems));
      toast.error(error.message);
    } finally {
      setSaving(false);
    }
  }

  const sourceProblems = Object.values(problems.source || {}).flat();
  // The parts in the order of the model, so the review cards do not jump.
  const orderedDrafts = Object.keys(model.parts).flatMap((part) => drafts.filter((draft) => draft.part === part));

  return (
    <Modal kind="drawer" label={source ? "Change OTel source" : "Add OTel source"} onClose={onClose} closeOnBackdrop={false} style={{ width: "min(1180px, 96vw)" }}>
      <div className="drawer-header">
        <div className="drawer-title">{source ? `Change ${source.name}` : "Add an OTel source"}</div>
        <Button variant="secondary" size="sm" onClick={onClose} aria-label="Close">
          <Icon className="ti ti-x" />
        </Button>
      </div>

      <div className="otel-editor-body">
        <div className="card otel-settings">
          <FormField label="Type" hint="The program that writes the OTel tables.">
            <Select isHigherZindex={DRAWER_MENU_Z_INDEX} aria-label="Type" value={typeName} onChange={(event) => chooseType(event.target.value)} disabled={!tables} style={{ width: 300 }}>
              <option value="">Choose a type</option>
              {types.map((item) => <option key={item.name} value={item.name}>{item.name === CUSTOM_TYPE ? "Custom: map the columns yourself" : item.name}</option>)}
            </Select>
          </FormField>
          <FormField label="Name">
            <Input
              aria-label="Name"
              value={name}
              maxLength={100}
              onChange={(event) => {
                setName(event.target.value);
                setNameChanged(true);
              }}
              style={{ width: 300 }}
            />
          </FormField>
          <FormField label="How to read the tables" hint="Use cluster() for local tables on a server with more than one shard.">
            <Select isHigherZindex={DRAWER_MENU_Z_INDEX} aria-label="How to read the tables" value={queryMode} onChange={(event) => setQueryMode(event.target.value)} style={{ width: 260 }}>
              <option value="direct">Read the table directly</option>
              <option value="cluster">Read each shard with cluster()</option>
            </Select>
          </FormField>
          {queryMode === "cluster" && (
            <FormField label="ClickHouse cluster">
              <Select isHigherZindex={DRAWER_MENU_Z_INDEX} aria-label="ClickHouse cluster" value={chClusterName} onChange={(event) => setChClusterName(event.target.value)} style={{ width: 220 }}>
                <option value="">Choose</option>
                {clickHouseClusters.map((cluster) => (
                  <option key={cluster.name} value={cluster.name}>{cluster.name} ({cluster.shards} shards)</option>
                ))}
                {chClusterName && !clickHouseClusters.some((cluster) => cluster.name === chClusterName) && <option value={chClusterName}>{chClusterName}</option>}
              </Select>
            </FormField>
          )}
        </div>

        {sourceProblems.map((message) => <Notice key={message} tone="danger" style={{ marginBottom: 8 }}>{message}</Notice>)}

        {!tables && <div className="loading-spinner" />}
        {tables && !type && <p className="otel-muted otel-small">Choose a type to choose its tables.</p>}
        {tables && type && (
          <div className="card otel-tables">
            <div className="otel-section-title">Tables</div>
            <div className="otel-muted otel-small otel-tables-hint">
              Choose the database and the table of each part. Choose &quot;Do not use&quot; for a part that you do not have.
            </div>
            {type.parts.map((partType) => {
              const draft = drafts.find((item) => item.part === partType.part);
              const database = draft?.database ?? databaseOf[partType.part] ?? "";
              const tablesOfDatabase = (tables || []).filter((table) => table.database === database);
              return (
                <div key={partType.part} className="otel-part-row">
                  <span className="otel-part-label">{model.parts[partType.part].label}</span>
                  <Select
                    isHigherZindex={DRAWER_MENU_Z_INDEX}
                    aria-label={`Database for ${model.parts[partType.part].label}`}
                    value={database}
                    onChange={(event) => chooseDatabase(partType, event.target.value)}
                    style={{ width: "100%" }}
                  >
                    <option value="">Choose a database</option>
                    {databases.map((item) => <option key={item} value={item}>{item}</option>)}
                  </Select>
                  <Select
                    isHigherZindex={DRAWER_MENU_Z_INDEX}
                    aria-label={`Table for ${model.parts[partType.part].label}`}
                    value={draft?.table ?? ""}
                    onChange={(event) => chooseTable(partType, database, event.target.value)}
                    disabled={!database}
                    style={{ width: "100%" }}
                  >
                    <option value="">Do not use</option>
                    {tablesOfDatabase.map((table) => {
                      const user = usedBy.get(tableKey(table));
                      return (
                        <option key={table.table} value={table.table}>
                          {user ? `${table.table} (in "${user}")` : table.table}
                        </option>
                      );
                    })}
                  </Select>
                  {missing[partType.part] && (
                    <div className="otel-problem otel-small otel-part-problem">
                      This table does not have the columns of a {type.name} {model.parts[partType.part].label.toLowerCase()} table:{" "}
                      {missing[partType.part].join(", ")}. Choose another table, or choose the columns in the review below.
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {orderedDrafts.map((draft) => (
          <MappingReview
            key={`${draft.part}:${draft.database}.${draft.table}`}
            clusterId={clusterId}
            queryMode={queryMode}
            chClusterName={queryMode === "cluster" ? chClusterName : null}
            draft={draft}
            model={model}
            timeUnits={model.timeUnits}
            saveProblems={problems[draft.part]}
            onChange={(next) => replaceDraft(draft.part, next)}
            onRemove={() => chooseTable({ part: draft.part }, draft.database, "")}
          />
        ))}
      </div>

      <div className="otel-editor-footer">
        <span className="otel-muted otel-small">
          {!name.trim() ? "Give the source a name." : drafts.length === 0 ? "Add at least one table." : "CHOps checks every mapping against the table again when you save."}
        </span>
        <Button variant="secondary" size="sm" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="primary" size="sm" onClick={save} disabled={saving || drafts.length === 0 || !name.trim()}>
          {saving ? "Saving..." : source ? "Save" : "Add source"}
        </Button>
      </div>
    </Modal>
  );
}
