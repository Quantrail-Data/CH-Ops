// SPDX-License-Identifier: Apache-2.0
// otel.js - REST API of the OTel pages (mounted at /api/otel).
//
// All roles can read sources and use the OTel pages. Only admins and super
// admins can detect tables, preview mappings, and add, change or delete
// sources.

import { PARTS, TIME_UNITS } from "../otel/model.js";
import { BUILT_IN_MAPPINGS } from "../otel/mappings/index.js";
import { getOtelLimits } from "../otel/limits.js";
import {
  detectSources,
  listTables,
  readColumns,
  previewDraftMapping,
  checkDraftSource,
  checkSourceSchema,
  forgetSchemaCheck,
  applyBuiltInMapping,
  readClickHouseClusters,
} from "../otel/sources.js";
import {
  listOtelSources,
  getOtelSource,
  createOtelSource,
  updateOtelSource,
  deleteOtelSource,
} from "../services/otelSources.js";
import { getClusterById } from "../services/clusterUtils.js";
import { CONFIG, getConfig } from "../services/appConfig.js";
import { readSourceStorage } from "../otel/storage.js";
import { readLogFacets, readLogHistogram, readLogLine, searchLogs, stopTail, tailLogs } from "../otel/logs.js";
import { findQueryTrace, readFacets, readRed, readServiceMap, readSpan, readTrace, searchSpans } from "../otel/traces.js";
import { listMetrics, queryMetric, readMetricKeys } from "../otel/metrics.js";
import { readLogChart, readSpanChart } from "../otel/signalCharts.js";
import { buildAlertRule } from "../otel/alertSql.js";
import { listExceptions, readEventDeltas, readExceptionGroup } from "../otel/analysis.js";
import { SavedViewError, createSavedView, deleteSavedView, listSavedViews, updateSavedView } from "../services/otelSavedViews.js";
import { log } from "../services/logger.js";
import { explainClickHouseError } from "../otel/errors.js";

function requireCluster(clusterId, res) {
  if (clusterId && getClusterById(clusterId)) return true;
  res.status(400).json({ error: "Choose a cluster." });
  return false;
}

// Errors from ClickHouse go back as 502, errors in the request as their status.
function sendError(res, error) {
  const status = error.status || 502;
  if (status >= 500) log.warn(`OTel request failed: ${error.message}`);
  const explained = status >= 500 ? explainClickHouseError(error.message) : null;
  if (explained) return res.status(status).json({ error: explained.message, reason: explained.reason });
  res.status(status).json({ error: error.message, ...(error.reason ? { reason: error.reason } : {}) });
}

export function getModel(req, res) {
  res.json({
    parts: PARTS,
    timeUnits: TIME_UNITS,
    builtInMappings: BUILT_IN_MAPPINGS.map(({ id, version, provider, part, fits, defaultTable }) => ({
      id, version, provider, part, fits, defaultTable,
    })),
    limits: getOtelLimits(),
  });
}

export async function getSources(req, res) {
  const { clusterId } = req.query;
  if (!requireCluster(clusterId, res)) return;
  try {
    const sources = listOtelSources(clusterId);
    for (const source of sources) {
      try {
        source.changedFields = await checkSourceSchema(source);
      } catch (error) {
        source.schemaCheckError = error.message;
      }
    }
    res.json(sources);
  } catch (error) {
    sendError(res, error);
  }
}

export async function postDetect(req, res) {
  const { clusterId } = req.body || {};
  if (!requireCluster(clusterId, res)) return;
  try {
    res.json(await detectSources(clusterId));
  } catch (error) {
    sendError(res, error);
  }
}

export async function getTables(req, res) {
  const { clusterId } = req.query;
  if (!requireCluster(clusterId, res)) return;
  try {
    res.json(await listTables(clusterId));
  } catch (error) {
    sendError(res, error);
  }
}

export async function getClickHouseClusters(req, res) {
  const { clusterId } = req.query;
  if (!requireCluster(clusterId, res)) return;
  try {
    res.json(await readClickHouseClusters(clusterId));
  } catch (error) {
    sendError(res, error);
  }
}

// The fields of a source type's mapping for one chosen table.
export async function postApplyMapping(req, res) {
  const { clusterId, mappingId, database, table } = req.body || {};
  if (!requireCluster(clusterId, res)) return;
  try {
    res.json(await applyBuiltInMapping(clusterId, String(mappingId ?? ""), String(database ?? ""), String(table ?? "")));
  } catch (error) {
    sendError(res, error);
  }
}

export async function getColumns(req, res) {
  const { clusterId, database, table } = req.query;
  if (!requireCluster(clusterId, res)) return;
  try {
    const columns = await readColumns(clusterId, String(database ?? ""), String(table ?? ""));
    res.json([...columns].map(([name, type]) => ({ name, type })));
  } catch (error) {
    sendError(res, error);
  }
}

export async function postPreview(req, res) {
  const { clusterId } = req.body || {};
  if (!requireCluster(clusterId, res)) return;
  try {
    res.json(await previewDraftMapping(clusterId, req.body));
  } catch (error) {
    sendError(res, error);
  }
}

async function saveSource(req, res, existingId) {
  const { clusterId, source: draft } = req.body || {};
  if (!requireCluster(clusterId, res)) return;
  try {
    if (existingId) {
      const existing = getOtelSource(existingId);
      if (!existing || existing.clusterId !== clusterId) return res.status(404).json({ error: "Source not found." });
    }
    const { problems, source } = await checkDraftSource(clusterId, draft || {});
    if (problems.length) return res.status(422).json({ error: "The source has problems.", problems });
    const username = req.user?.username || null;
    const saved = existingId ? updateOtelSource(existingId, source, username) : createOtelSource(source, username);
    forgetSchemaCheck(saved.id);
    log.info(`OTel source ${existingId ? "changed" : "added"}: ${saved.name} (cluster ${clusterId}) by ${username}`);
    res.status(existingId ? 200 : 201).json(saved);
  } catch (error) {
    sendError(res, error);
  }
}

export function postSource(req, res) {
  return saveSource(req, res, null);
}

export function putSource(req, res) {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid source id." });
  return saveSource(req, res, id);
}

// OTel limits that an admin set above their safe value.
function highLimitsInUse() {
  return Object.entries(CONFIG)
    .filter(([key, spec]) => key.startsWith("otel.") && spec.warnAbove && getConfig(key) > spec.warnAbove)
    .map(([key]) => key);
}

export async function getStorage(req, res) {
  const id = Number.parseInt(req.params.id, 10);
  const source = Number.isInteger(id) ? getOtelSource(id) : null;
  if (!source) return res.status(404).json({ error: "Source not found." });
  try {
    res.json({ ...(await readSourceStorage(source)), highLimitsInUse: highLimitsInUse() });
  } catch (error) {
    sendError(res, error);
  }
}

export function removeSource(req, res) {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Invalid source id." });
  const source = getOtelSource(id);
  if (!source) return res.status(404).json({ error: "Source not found." });
  deleteOtelSource(id);
  forgetSchemaCheck(id);
  log.info(`OTel source deleted: ${source.name} (cluster ${source.clusterId}) by ${req.user?.username}`);
  res.json({ deleted: true });
}

// --- Traces ------------------------------------------------------------------
// All users can read OTel data. ClickHouse grants of the cluster user decide
// what the queries can read.

function sourceOf(id) {
  const number = Number.parseInt(id, 10);
  return Number.isInteger(number) ? getOtelSource(number) : null;
}

// Runs one trace query and sends its result, or 404 when the source is unknown.
async function answer(res, sourceId, read) {
  const source = sourceOf(sourceId);
  if (!source) return res.status(404).json({ error: "Source not found." });
  try {
    res.json(await read(source));
  } catch (error) {
    sendError(res, error);
  }
}

export function postTraceSpans(req, res) {
  const { sourceId, range, filters, limit } = req.body || {};
  return answer(res, sourceId, (source) => searchSpans(source, { range, filters, limit }));
}

export function postTraceRed(req, res) {
  const { sourceId, range, filters } = req.body || {};
  return answer(res, sourceId, (source) => readRed(source, { range, filters }));
}

export function postTraceFacets(req, res) {
  const { sourceId, range, service } = req.body || {};
  return answer(res, sourceId, (source) => readFacets(source, { range, service }));
}

export function getTrace(req, res) {
  return answer(res, req.query.sourceId, (source) => readTrace(source, req.params.traceId, { around: req.query.around }));
}

export function getTraceSpan(req, res) {
  return answer(res, req.query.sourceId, (source) => readSpan(source, req.params.traceId, req.params.spanId, req.query.startNs));
}

export function postServiceMap(req, res) {
  const { sourceId, range } = req.body || {};
  return answer(res, sourceId, (source) => readServiceMap(source, { range }));
}

// The trace of one ClickHouse query, from the span log sources of the cluster.
export async function getQueryTrace(req, res) {
  const { clusterId, queryId } = req.query;
  const spanLogs = listOtelSources(String(clusterId || "")).filter((source) =>
    source.mappings.some((mapping) => mapping.part === "traces" && mapping.baseMappingId === "clickhouse-span-log"),
  );
  if (!spanLogs.length) {
    return res.status(404).json({ error: "This cluster has no ClickHouse span log source. An admin can add one in OTel Sources.", reason: "no-source" });
  }
  try {
    for (const source of spanLogs) {
      const found = await findQueryTrace(source, queryId);
      if (found) return res.json({ sourceId: source.id, ...found });
    }
    res.status(404).json({ error: "The span log has no trace of this query.", reason: "no-trace" });
  } catch (error) {
    sendError(res, error);
  }
}

// --- Logs ----------------------------------------------------------------------

export function postLogSearch(req, res) {
  const { sourceId, range, filters, limit } = req.body || {};
  return answer(res, sourceId, (source) => searchLogs(source, { range, filters, limit }));
}

export function postLogHistogram(req, res) {
  const { sourceId, range, filters } = req.body || {};
  return answer(res, sourceId, (source) => readLogHistogram(source, { range, filters }));
}

export function postLogFacets(req, res) {
  const { sourceId, range } = req.body || {};
  return answer(res, sourceId, (source) => readLogFacets(source, { range }));
}

export function postLogLine(req, res) {
  const { sourceId, timeNs, key } = req.body || {};
  return answer(res, sourceId, (source) => readLogLine(source, { timeNs, key }));
}

export function postLogTail(req, res) {
  const { sourceId, tailId, filters, afterNs, afterKeys } = req.body || {};
  return answer(res, sourceId, (source) => tailLogs(source, { tailId, filters, afterNs, afterKeys }));
}

export function deleteLogTail(req, res) {
  return answer(res, req.query.sourceId, (source) => {
    stopTail(source, req.params.tailId);
    return { stopped: true };
  });
}

// --- Metrics -------------------------------------------------------------------

export function postMetricList(req, res) {
  const { sourceId, range } = req.body || {};
  return answer(res, sourceId, (source) => listMetrics(source, { range }));
}

export function postMetricKeys(req, res) {
  const { sourceId, range, metric } = req.body || {};
  return answer(res, sourceId, (source) => readMetricKeys(source, { range, metric }));
}

export function postMetricQuery(req, res) {
  const { sourceId, range, metric, aggregation, filters, groupBy } = req.body || {};
  return answer(res, sourceId, (source) => queryMetric(source, { range, metric, aggregation, filters, groupBy }));
}

// --- Saved views ---------------------------------------------------------------

function viewAnswer(res, work) {
  try {
    return res.json(work());
  } catch (error) {
    if (error instanceof SavedViewError) return res.status(error.status).json({ error: error.message });
    log.error(`OTel saved view: ${error.message}`);
    return res.status(500).json({ error: "CHOps could not save the view." });
  }
}

export function getSavedViews(req, res) {
  const { clusterId, page } = req.query;
  return viewAnswer(res, () => listSavedViews({ clusterId, page, username: req.user?.username }));
}

export function postSavedView(req, res) {
  return viewAnswer(res, () => createSavedView(req.body || {}, req.user?.username));
}

export function putSavedView(req, res) {
  return viewAnswer(res, () => updateSavedView(req.params.id, req.body || {}, req.user));
}

export function deleteSavedViewHandler(req, res) {
  return viewAnswer(res, () => {
    deleteSavedView(req.params.id, req.user);
    return { ok: true };
  });
}

// --- Charts of spans and log lines ---------------------------------------------------

export function postSpanChart(req, res) {
  const { sourceId, range, filters, measure, groupBy } = req.body || {};
  return answer(res, sourceId, (source) => readSpanChart(source, { range, filters, measure, groupBy }));
}

export function postLogChart(req, res) {
  const { sourceId, range, filters, measure, groupBy } = req.body || {};
  return answer(res, sourceId, (source) => readLogChart(source, { range, filters, measure, groupBy }));
}

// --- Exceptions and event deltas ---------------------------------------------------------

export function postExceptions(req, res) {
  const { sourceId, range, filters } = req.body || {};
  return answer(res, sourceId, (source) => listExceptions(source, { range, filters }));
}

export function postExceptionGroup(req, res) {
  const { sourceId, range, filters, group } = req.body || {};
  return answer(res, sourceId, (source) => readExceptionGroup(source, { range, filters, group }));
}

export function postEventDeltas(req, res) {
  const { sourceId, range, filters, mode, thresholdMs } = req.body || {};
  return answer(res, sourceId, (source) => readEventDeltas(source, { range, filters, mode, thresholdMs }));
}

// --- Create alert ------------------------------------------------------------------------
// Only admins can save alert rules, so only they get the SQL for one.

export function postAlertRule(req, res) {
  const { sourceId, signal, minutes, range, filters, measure, groupBy, metric, aggregation } = req.body || {};
  return answer(res, sourceId, (source) => buildAlertRule(source, { signal, minutes, range, filters, measure, groupBy, metric, aggregation }));
}
