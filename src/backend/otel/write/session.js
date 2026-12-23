// SPDX-License-Identifier: Apache-2.0
// session.js - the ClickHouse user of the OTel write actions.
//
// Each write action runs as a ClickHouse user that the person types in, as in
// the SQL editor and Schema Studio. The password is kept encrypted in the
// credential store (chCredStore), for at most 2 hours, and is tied to the
// login. So ClickHouse grants decide what each person can do. The ClickHouse
// user of the cluster config is never used to write.

import { executeQuery, executeQueryWithBody } from "../../services/clickhouse.js";
import { resolveTargetNode } from "../../services/clusterUtils.js";
import { CRED_CONTEXTS, clearCredSession, getCredSession, getCredSessionStatus, setCredSession } from "../../services/chCredStore.js";

// Time for one DDL statement. ON CLUSTER waits for every node.
const DDL_SECONDS = 300;

export class WriteError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function connectWriteUser(user, { clusterId, node, chUser, password }) {
  if (!chUser) throw new WriteError("Type the ClickHouse user.");
  const target = resolveTargetNode(clusterId, node);
  // A test query shows a wrong password now, not at the first action.
  await executeQuery({ host: target.host, port: target.port || 8123, secure: Boolean(target.secure), user: chUser, password: password ?? "", sql: "SELECT 1" });
  setCredSession({
    jti: user.jti,
    context: CRED_CONTEXTS.OTEL_WRITE,
    appUser: user.username,
    clusterId,
    node: target.name,
    port: target.port || 8123,
    chUser,
    password: password ?? "",
    nodeName: target.name ?? "",
  });
  return getCredSessionStatus(user.jti, CRED_CONTEXTS.OTEL_WRITE);
}

export function writeUserStatus(user) {
  return getCredSessionStatus(user?.jti, CRED_CONTEXTS.OTEL_WRITE);
}

export function disconnectWriteUser(user) {
  clearCredSession(user?.jti, CRED_CONTEXTS.OTEL_WRITE);
  return { connected: false };
}

// The stored user for a cluster, or an error that asks the person to connect.
export function requireWriteUser(user, clusterId) {
  const session = getCredSession(user?.jti, CRED_CONTEXTS.OTEL_WRITE);
  if (!session) throw new WriteError("Connect with your ClickHouse user first.", 401);
  if (session.clusterId !== clusterId) throw new WriteError("You are connected to another cluster. Connect again for this cluster.", 401);
  return session;
}

function runAs(session, sql, { rows = false, seconds = DDL_SECONDS } = {}) {
  const target = resolveTargetNode(session.clusterId, session.node);
  return executeQueryWithBody({
    host: target.host,
    port: session.port || target.port || 8123,
    secure: Boolean(target.secure),
    user: session.chUser,
    password: session.password,
    query: sql,
    jsonEachRow: rows,
    maxExecutionTime: seconds,
  });
}

// Checks grants with CHECK GRANT. Gives one item for each grant:
// { grant, on, granted } where granted is true, false or null (unknown).
export async function checkGrants(session, needed) {
  const results = [];
  for (const { grant, on } of needed) {
    try {
      // CHECK GRANT takes no FORMAT clause, so its answer is plain text: 1 or 0.
      const { text } = await runAs(session, `CHECK GRANT ${grant} ON ${on}`, { seconds: 30 });
      results.push({ grant, on, granted: text.trim() === "1" });
    } catch {
      // An old server without CHECK GRANT. The statement itself shows a missing grant.
      results.push({ grant, on, granted: null });
    }
  }
  return results;
}

// Runs the statements one after another, and stops at the first error.
export async function runStatements(session, statements) {
  const ran = [];
  for (const statement of statements) {
    try {
      await runAs(session, statement.sql);
      ran.push(statement.name);
    } catch (error) {
      return { ok: false, ran, failed: { name: statement.name, error: error.message.slice(0, 2000) } };
    }
  }
  return { ok: true, ran };
}
