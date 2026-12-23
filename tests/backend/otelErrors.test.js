// SPDX-License-Identifier: Apache-2.0
// otelErrors.test.js - Unit tests for the short messages of ClickHouse errors (otel/errors.js).

import { describe, expect, it, mock } from "bun:test";

mock.module("../../src/backend/services/appConfig.js", () => ({
  getConfig: (key) => (key === "otel.queryTimeoutSeconds" ? 30 : 24),
}));

const { explainClickHouseError } = await import("../../src/backend/otel/errors.js");

const SHARD_DOWN =
  "Code: 279. DB::Exception: All connection tries failed. Log: \n\nCode: 210. DB::NetException: Connection refused (ch2:9000, local address: 172.18.0.5:41234). (NETWORK_ERROR) (version 26.8.60.11 (official build))";
const HOST_UNKNOWN =
  "Code: 279. DB::Exception: All connection tries failed. Log: \n\nCode: 198. DB::NetException: Not found address of host: ch2: (ch2:9000). (DNS_ERROR)";
const TOO_SLOW = "Code: 159. DB::Exception: Timeout exceeded: elapsed 5.01 seconds, maximum: 5. (TIMEOUT_EXCEEDED)";

describe("explainClickHouseError", () => {
  it("names the server that does not answer", () => {
    const result = explainClickHouseError(SHARD_DOWN);
    expect(result.reason).toBe("server-not-reached");
    expect(result.message).toContain("(ch2:9000)");
    expect(result.message).not.toContain("DB::");
  });

  it("knows a host name that does not resolve, as after docker compose stop", () => {
    expect(explainClickHouseError(HOST_UNKNOWN).message).toContain("(ch2:9000)");
  });

  it("explains the query time limit with the limit of App Config", () => {
    expect(explainClickHouseError(TOO_SLOW, 5).message).toContain("query time limit of 5 seconds");
    expect(explainClickHouseError(TOO_SLOW).message).toContain("query time limit of 30 seconds");
    expect(explainClickHouseError("Query timed out after 35000ms.", 30).reason).toBe("query-time-limit");
  });

  it("keeps other errors as they are", () => {
    expect(explainClickHouseError("Code: 60. DB::Exception: Unknown table otel.x. (UNKNOWN_TABLE)")).toBeNull();
    expect(explainClickHouseError(undefined)).toBeNull();
  });
});
