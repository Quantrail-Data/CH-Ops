// SPDX-License-Identifier: Apache-2.0
// otelSources.js - saves and reads OTel sources and their mappings in SQLite.
//
// This file only stores. The checks against ClickHouse (does the table exist,
// does the mapping fit its columns) are in src/backend/otel/sources.js and
// run before anything here is called.

import { and, eq, inArray } from "drizzle-orm";
import { db, rawSqlite, otelSources, otelMappings, otelSavedViews } from "../db/index.js";
import { getAllClusters } from "./clusterUtils.js";

function toMapping(row) {
  return {
    id: row.id,
    part: row.part,
    baseMappingId: row.baseMappingId,
    baseMappingVersion: row.baseMappingVersion,
    database: row.databaseName,
    table: row.tableName,
    fields: JSON.parse(row.fieldsJson),
    columnTypes: JSON.parse(row.columnTypesJson),
    confirmedBy: row.confirmedBy,
    confirmedAt: row.confirmedAt,
  };
}

function toSource(row, mappingRows) {
  return {
    id: row.id,
    clusterId: row.clusterId,
    name: row.name,
    queryMode: row.queryMode,
    chClusterName: row.chClusterName,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    mappings: mappingRows.filter((mapping) => mapping.sourceId === row.id).map(toMapping),
  };
}

// Sources of a cluster that was removed are deleted here. A cluster can be
// removed in more than one way, so this is simpler than a hook in each one.
function removeSourcesOfRemovedClusters() {
  const clusterIds = new Set(getAllClusters().map((cluster) => cluster.id));
  const orphans = db.select({ id: otelSources.id, clusterId: otelSources.clusterId }).from(otelSources).all()
    .filter((source) => !clusterIds.has(source.clusterId));
  for (const source of orphans) deleteOtelSource(source.id);
}

export function listOtelSources(clusterId) {
  removeSourcesOfRemovedClusters();
  const rows = db.select().from(otelSources).where(eq(otelSources.clusterId, clusterId)).all();
  if (!rows.length) return [];
  const mappingRows = db.select().from(otelMappings)
    .where(inArray(otelMappings.sourceId, rows.map((row) => row.id))).all();
  return rows.map((row) => toSource(row, mappingRows));
}

export function getOtelSource(id) {
  const row = db.select().from(otelSources).where(eq(otelSources.id, id)).get();
  if (!row) return null;
  const mappingRows = db.select().from(otelMappings).where(eq(otelMappings.sourceId, id)).all();
  return toSource(row, mappingRows);
}

// Called when an admin deletes a cluster. The data in ClickHouse does not change.
export function deleteOtelSourcesOfCluster(clusterId) {
  const rows = db.select({ id: otelSources.id }).from(otelSources).where(eq(otelSources.clusterId, clusterId)).all();
  for (const row of rows) deleteOtelSource(row.id);
  return rows.length;
}

function insertMappings(sourceId, mappings, username) {
  for (const mapping of mappings) {
    db.insert(otelMappings).values({
      sourceId,
      part: mapping.part,
      baseMappingId: mapping.baseMappingId ?? null,
      baseMappingVersion: mapping.baseMappingVersion ?? null,
      databaseName: mapping.database,
      tableName: mapping.table,
      fieldsJson: JSON.stringify(mapping.fields),
      columnTypesJson: JSON.stringify(mapping.columnTypes),
      confirmedBy: username,
    }).run();
  }
}

function inTransaction(work) {
  rawSqlite.exec("BEGIN TRANSACTION");
  try {
    const result = work();
    rawSqlite.exec("COMMIT");
    return result;
  } catch (error) {
    rawSqlite.exec("ROLLBACK");
    throw error;
  }
}

function nameIsTaken(clusterId, name, exceptId = null) {
  const rows = db.select({ id: otelSources.id }).from(otelSources)
    .where(and(eq(otelSources.clusterId, clusterId), eq(otelSources.name, name))).all();
  return rows.some((row) => row.id !== exceptId);
}

export class SourceError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// "source" has clusterId, name, queryMode, chClusterName and mappings. The
// mappings are already checked against ClickHouse.
export function createOtelSource(source, username) {
  if (nameIsTaken(source.clusterId, source.name)) {
    throw new SourceError("A source with this name already exists on this cluster.", 409);
  }
  return inTransaction(() => {
    const row = db.insert(otelSources).values({
      clusterId: source.clusterId,
      name: source.name,
      queryMode: source.queryMode,
      chClusterName: source.chClusterName,
      createdBy: username,
    }).returning().get();
    insertMappings(row.id, source.mappings, username);
    return getOtelSource(row.id);
  });
}

// Replaces the name, the query mode and all mappings of a source.
export function updateOtelSource(id, source, username) {
  const existing = getOtelSource(id);
  if (!existing) throw new SourceError("Source not found.", 404);
  if (nameIsTaken(existing.clusterId, source.name, id)) {
    throw new SourceError("A source with this name already exists on this cluster.", 409);
  }
  return inTransaction(() => {
    db.update(otelSources).set({
      name: source.name,
      queryMode: source.queryMode,
      chClusterName: source.chClusterName,
      updatedAt: new Date().toISOString(),
    }).where(eq(otelSources.id, id)).run();
    db.delete(otelMappings).where(eq(otelMappings.sourceId, id)).run();
    insertMappings(id, source.mappings, username);
    return getOtelSource(id);
  });
}

export function deleteOtelSource(id) {
  return inTransaction(() => {
    db.delete(otelMappings).where(eq(otelMappings.sourceId, id)).run();
    db.delete(otelSavedViews).where(eq(otelSavedViews.sourceId, id)).run();
    const result = db.delete(otelSources).where(eq(otelSources.id, id)).run();
    return result.changes > 0;
  });
}
