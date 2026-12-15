// SPDX-License-Identifier: Apache-2.0
// errors.js - turns common ClickHouse errors into short messages for the OTel pages.
//
// The full ClickHouse text stays in the CHOps log.

import { getOtelLimits } from "./limits.js";

const SERVER_NOT_REACHED = /ALL_CONNECTION_TRIES_FAILED|NETWORK_ERROR|DNS_ERROR|Connection refused|Not found address of host/;
const TIME_LIMIT = /TIMEOUT_EXCEEDED|Timeout exceeded|Query timed out after/;

// The first "host:port" in the error, for example "ch2:9000".
function serverInError(message) {
  const match = String(message).match(/\(([A-Za-z0-9_.:-]+:\d+)[,)]/);
  return match ? match[1] : null;
}

// Gives { message, reason } for a known error, or null. "queryTimeoutSeconds"
// is the time limit of App Config; the tests pass it.
export function explainClickHouseError(message, queryTimeoutSeconds) {
  const text = String(message ?? "");
  if (SERVER_NOT_REACHED.test(text)) {
    const server = serverInError(text);
    return {
      message:
        `CHOps cannot get the data, because a ClickHouse server of the cluster does not answer${server ? ` (${server})` : ""}. ` +
        "A query on a Distributed table or with cluster() needs every shard. Start that server or check the network, then click Refresh.",
      reason: "server-not-reached",
    };
  }
  if (TIME_LIMIT.test(text)) {
    const seconds = queryTimeoutSeconds ?? getOtelLimits().queryTimeoutSeconds;
    return {
      message: `The query ran longer than the query time limit of ${seconds} seconds. Choose a shorter time range or add filters. An admin can change the limit in App Config > OTel.`,
      reason: "query-time-limit",
    };
  }
  return null;
}
