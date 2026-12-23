// SPDX-License-Identifier: Apache-2.0
// liveTail.js - counts the open live tails of each cluster.
//
// CHOps runs as one process, so the count is kept in memory. A browser sends
// one refresh every few seconds for each live tail. A live tail with no
// refresh for TAIL_IDLE_MS is no longer counted, so a closed browser tab frees
// its place without a stop message.

import { OtelRequestError } from "./sourceContext.js";

export const TAIL_IDLE_MS = 30 * 1000;
// A refresh may come this much earlier than the interval, for timer drift.
const INTERVAL_SLACK_MS = 1000;

// clusterId -> Map(tailId -> time of the last refresh)
const tails = new Map();

function openTailsOf(clusterId, now) {
  const open = tails.get(clusterId) || new Map();
  for (const [tailId, lastRefresh] of open) if (now - lastRefresh > TAIL_IDLE_MS) open.delete(tailId);
  tails.set(clusterId, open);
  return open;
}

export function countOpenTails(clusterId, now = Date.now()) {
  return openTailsOf(clusterId, now).size;
}

// Counts one refresh of a live tail. Refuses a new live tail above the limit,
// and a refresh that comes sooner than the shortest interval of App Config.
export function claimTailRefresh(clusterId, tailId, { maxTails, minIntervalSeconds }, now = Date.now()) {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(String(tailId ?? ""))) {
    throw new OtelRequestError('"tailId" must be 8 to 64 letters, digits or "-".');
  }
  const open = openTailsOf(clusterId, now);
  const lastRefresh = open.get(tailId);
  if (lastRefresh === undefined && open.size >= maxTails) {
    const error = new OtelRequestError(
      `This cluster already has ${open.size} live tails, the maximum of App Config. Stop another live tail, or try again later.`,
      429,
    );
    error.reason = "live-tail-limit";
    throw error;
  }
  if (lastRefresh !== undefined && now - lastRefresh < minIntervalSeconds * 1000 - INTERVAL_SLACK_MS) {
    const error = new OtelRequestError(`A live tail can refresh at most every ${minIntervalSeconds} seconds.`, 429);
    error.reason = "live-tail-too-often";
    throw error;
  }
  open.set(tailId, now);
}

export function releaseTail(clusterId, tailId) {
  tails.get(clusterId)?.delete(tailId);
}

export function forgetAllTails() {
  tails.clear();
}
