// SPDX-License-Identifier: Apache-2.0
// clickhouse.js - runs OTel queries on a cluster.
//
// Every query runs as the cluster's connection user, read-only, with the time
// limit from App Config (limits.js). Only hosts in the cluster configuration
// are used (resolveTargetNode).

import { executeQuery } from "../services/clickhouse.js";
import { resolveTargetNode } from "../services/clusterUtils.js";
import { queryOptions } from "./limits.js";
import { quoteIdentifier, quoteString } from "./expressions.js";

export async function runOtelQuery(clusterId, sql, params = {}) {
  const node = resolveTargetNode(clusterId);
  const options = queryOptions();
  const result = await executeQuery({
    host: node.host,
    port: node.port,
    secure: node.secure,
    user: node.user,
    password: node.password,
    sql,
    params,
    ...options,
  });
  return result.rows;
}

// The table of a mapping, as the FROM part of a query. In "cluster" mode, a
// local table is read on one replica of every shard.
export function tableReference(source, mapping) {
  if (source.queryMode === "cluster") {
    return `cluster(${quoteString(source.chClusterName)}, ${quoteString(mapping.database)}, ${quoteString(mapping.table)})`;
  }
  return `${quoteIdentifier(mapping.database)}.${quoteIdentifier(mapping.table)}`;
}
