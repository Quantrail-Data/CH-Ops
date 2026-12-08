// SPDX-License-Identifier: Apache-2.0
// otelWrite.js - the routes of the OTel write actions: connect a ClickHouse
// user, create the OTel tables, make a collector config, check data, and the
// table actions of the Storage page. Editors and admins can use them. Every
// write runs as the ClickHouse user that the person connected.

import { getClusterById } from "../services/clusterUtils.js";
import { getOtelSource } from "../services/otelSources.js";
import { log } from "../services/logger.js";
import { checkGrants, connectWriteUser, disconnectWriteUser, requireWriteUser, writeUserStatus } from "../otel/write/session.js";
import { checkData, collectorConfig, createTables, planTables } from "../otel/write/setup.js";
import { CODECS, missingIndexes, planAction, readMutations, runAction } from "../otel/write/actions.js";
import { getCredSession, CRED_CONTEXTS } from "../services/chCredStore.js";

function sendError(res, error) {
  const status = error.status || 502;
  if (status >= 500) log.warn(`OTel write request failed: ${error.message}`);
  res.status(status).json({ error: error.message });
}

async function answer(res, work) {
  try {
    res.json(await work());
  } catch (error) {
    sendError(res, error);
  }
}

function checkCluster(clusterId) {
  if (!clusterId || !getClusterById(clusterId)) {
    const error = new Error("Choose a cluster.");
    error.status = 400;
    throw error;
  }
  return clusterId;
}

function sourceOf(sourceId) {
  const number = Number.parseInt(sourceId, 10);
  const source = Number.isInteger(number) ? getOtelSource(number) : null;
  if (!source) {
    const error = new Error("Source not found.");
    error.status = 404;
    throw error;
  }
  return source;
}

// The connected user, when it is for this cluster. A dry run works without it.
function optionalSession(req, clusterId) {
  const session = getCredSession(req.user?.jti, CRED_CONTEXTS.OTEL_WRITE);
  return session && session.clusterId === clusterId ? session : null;
}

// --- The ClickHouse user ---------------------------------------------------------------

export function getWriteUser(req, res) {
  res.json(writeUserStatus(req.user));
}

export function postWriteUser(req, res) {
  const { clusterId, node, user, password } = req.body || {};
  return answer(res, () => connectWriteUser(req.user, { clusterId: checkCluster(clusterId), node, chUser: user, password }));
}

export function deleteWriteUser(req, res) {
  res.json(disconnectWriteUser(req.user));
}

// --- Setup -------------------------------------------------------------------------------

export function postPlanTables(req, res) {
  const { clusterId, options } = req.body || {};
  return answer(res, () => {
    const id = checkCluster(clusterId);
    return planTables(id, options, optionalSession(req, id));
  });
}

export function postCreateTables(req, res) {
  const { clusterId, options, confirm } = req.body || {};
  return answer(res, async () => {
    const id = checkCluster(clusterId);
    const session = requireWriteUser(req.user, id);
    const result = await createTables(id, options, session, { confirm });
    log.info(`OTel tables created by ${req.user.username} as ClickHouse user ${session.chUser}: ${result.ran.join(", ")}${result.failed ? `; failed at ${result.failed.name}` : ""}`);
    return result;
  });
}

export function postCollectorConfig(req, res) {
  return answer(res, () => collectorConfig(req.body?.options));
}

export function postCheckData(req, res) {
  const { clusterId, options, since } = req.body || {};
  return answer(res, () => checkData(checkCluster(clusterId), options, since));
}

// --- Table actions of the Storage page ----------------------------------------------------

export function postTableIndexes(req, res) {
  const { sourceId, part } = req.body || {};
  return answer(res, async () => ({ ...(await missingIndexes(sourceOf(sourceId), part)), codecs: CODECS }));
}

export function postPlanAction(req, res) {
  const { sourceId, part, action } = req.body || {};
  return answer(res, async () => {
    const source = sourceOf(sourceId);
    const plan = await planAction(source, part, action);
    const session = optionalSession(req, source.clusterId);
    return { ...plan, grants: session ? await checkGrants(session, plan.grants) : plan.grants.map((item) => ({ ...item, granted: null })), connected: Boolean(session) };
  });
}

export function postRunAction(req, res) {
  const { sourceId, part, action, confirm, confirmTable } = req.body || {};
  return answer(res, async () => {
    const source = sourceOf(sourceId);
    const session = requireWriteUser(req.user, source.clusterId);
    const result = await runAction(source, part, action, session, { confirm, confirmTable });
    log.info(`OTel table action by ${req.user.username} as ClickHouse user ${session.chUser}: ${result.sql}${result.failed ? ` (failed: ${result.failed.error.slice(0, 200)})` : ""}`);
    return result;
  });
}

export function postMutations(req, res) {
  const { sourceId, part } = req.body || {};
  return answer(res, () => readMutations(sourceOf(sourceId), part));
}
