// SPDX-License-Identifier: Apache-2.0
// otel.js - routes of the OTel pages. See controllers/otel.js.
// All users can read the sources and their storage. Only admins can find,
// check and change sources.

import { Router } from "express";
import {
  getModel,
  getSources,
  postDetect,
  getTables,
  getColumns,
  postPreview,
  postSource,
  putSource,
  removeSource,
  getStorage,
  postTraceSpans,
  postTraceRed,
  postTraceFacets,
  getTrace,
  getTraceSpan,
  postServiceMap,
  getQueryTrace,
  getClickHouseClusters,
  postApplyMapping,
  postLogSearch,
  postLogHistogram,
  postLogFacets,
  postLogLine,
  postLogTail,
  deleteLogTail,
  postMetricKeys,
  postMetricList,
  postMetricQuery,
  postSpanChart,
  postAlertRule,
  postLogChart,
  postExceptions,
  postExceptionGroup,
  postEventDeltas,
  getSavedViews,
  postSavedView,
  putSavedView,
  deleteSavedViewHandler,
} from "../controllers/otel.js";
import { requireAdmin, requireEditor } from "../controllers/users.js";
import {
  getWriteUser,
  postWriteUser,
  deleteWriteUser,
  postPlanTables,
  postCreateTables,
  postCollectorConfig,
  postCheckData,
  postTableIndexes,
  postPlanAction,
  postRunAction,
  postMutations,
} from "../controllers/otelWrite.js";

const router = Router();

router.get("/model", getModel);
router.get("/sources", getSources);
router.post("/sources/detect", requireAdmin, postDetect);
router.get("/tables", requireAdmin, getTables);
router.get("/columns", requireAdmin, getColumns);
router.get("/clickhouse-clusters", requireAdmin, getClickHouseClusters);
router.post("/sources/apply-mapping", requireAdmin, postApplyMapping);
router.post("/sources/preview", requireAdmin, postPreview);
router.post("/sources", requireAdmin, postSource);
router.put("/sources/:id", requireAdmin, putSource);
router.delete("/sources/:id", requireAdmin, removeSource);
router.get("/sources/:id/storage", getStorage);

// Trace data. These only read, so they use POST only for the size of the filters.
router.post("/traces/spans", postTraceSpans);
router.post("/traces/red", postTraceRed);
router.post("/traces/facets", postTraceFacets);
router.post("/traces/service-map", postServiceMap);
router.get("/traces/by-query", getQueryTrace);
router.get("/traces/:traceId", getTrace);
router.get("/traces/:traceId/spans/:spanId", getTraceSpan);

// Log data. These only read; POST carries the filters.
router.post("/logs/search", postLogSearch);
router.post("/logs/histogram", postLogHistogram);
router.post("/logs/facets", postLogFacets);
router.post("/logs/line", postLogLine);
router.post("/logs/tail", postLogTail);
router.delete("/logs/tail/:tailId", deleteLogTail);

// Metric data. These only read; POST carries the filters.
router.post("/metrics/list", postMetricList);
router.post("/metrics/keys", postMetricKeys);
router.post("/metrics/query", postMetricQuery);
router.post("/traces/chart", postSpanChart);
router.post("/logs/chart", postLogChart);
router.post("/exceptions", postExceptions);
router.post("/exceptions/group", postExceptionGroup);
router.post("/traces/deltas", postEventDeltas);
router.post("/alert-rule", requireAdmin, postAlertRule);

// Saved views. Each user can save views; only the owner or an admin can change one.
router.get("/views", getSavedViews);
router.post("/views", postSavedView);
router.put("/views/:id", putSavedView);
router.delete("/views/:id", deleteSavedViewHandler);

// Write actions. Editors and admins; each write runs as the ClickHouse user
// that the person connects (controllers/otelWrite.js).
router.get("/write/user", requireEditor, getWriteUser);
router.post("/write/user", requireEditor, postWriteUser);
router.delete("/write/user", requireEditor, deleteWriteUser);
router.post("/write/tables/plan", requireEditor, postPlanTables);
router.post("/write/tables", requireEditor, postCreateTables);
router.post("/write/collector-config", requireEditor, postCollectorConfig);
router.post("/write/check-data", requireEditor, postCheckData);
router.post("/write/table/indexes", requireEditor, postTableIndexes);
router.post("/write/table/plan", requireEditor, postPlanAction);
router.post("/write/table/run", requireEditor, postRunAction);
router.post("/write/table/mutations", requireEditor, postMutations);

export default router;
