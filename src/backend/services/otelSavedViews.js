// SPDX-License-Identifier: Apache-2.0
// otelSavedViews.js - the saved views of the OTel pages.
//
// A view is a name and the URL query of a Traces, Logs or Metrics page. All
// the state of these pages is in the URL, so a view needs nothing else. The
// page reads the query with its normal URL readers, so a bad value is ignored.

import { and, eq, or, sql } from "drizzle-orm";
import { db, otelSavedViews } from "../db/index.js";
import { getOtelSource } from "./otelSources.js";

export const VIEW_PAGES = ["traces", "logs", "metrics"];
const MAX_NAME_LENGTH = 80;
const MAX_QUERY_LENGTH = 4096;
const MAX_VIEWS_PER_USER = 200;

export class SavedViewError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function toView(row, username) {
  return {
    id: row.id,
    clusterId: row.clusterId,
    sourceId: row.sourceId,
    page: row.page,
    name: row.name,
    query: row.query,
    owner: row.owner,
    shared: Boolean(row.shared),
    mine: row.owner === username,
    updatedAt: row.updatedAt,
  };
}

function checkName(name) {
  const text = String(name ?? "").trim();
  if (!text) throw new SavedViewError("A view needs a name.");
  if (text.length > MAX_NAME_LENGTH) throw new SavedViewError(`A view name can have at most ${MAX_NAME_LENGTH} characters.`);
  return text;
}

function checkQuery(query) {
  const text = String(query ?? "").replace(/^\?/, "");
  if (text.length > MAX_QUERY_LENGTH) throw new SavedViewError(`The filters of a view can have at most ${MAX_QUERY_LENGTH} characters.`);
  return text;
}

// The views that a user sees on one page of a cluster: their own views and the
// shared views of other users. An admin does not see the private views of others.
export function listSavedViews({ clusterId, page, username }) {
  const rows = db
    .select()
    .from(otelSavedViews)
    .where(
      and(
        eq(otelSavedViews.clusterId, String(clusterId)),
        eq(otelSavedViews.page, String(page)),
        or(eq(otelSavedViews.owner, username), eq(otelSavedViews.shared, true)),
      ),
    )
    .all();
  return rows
    .map((row) => toView(row, username))
    .sort((a, b) => Number(b.mine) - Number(a.mine) || a.name.localeCompare(b.name));
}

function sameName({ clusterId, owner, page, name }, exceptId = null) {
  const rows = db
    .select({ id: otelSavedViews.id })
    .from(otelSavedViews)
    .where(and(eq(otelSavedViews.clusterId, clusterId), eq(otelSavedViews.owner, owner), eq(otelSavedViews.page, page), eq(otelSavedViews.name, name)))
    .all();
  return rows.some((row) => row.id !== exceptId);
}

export function createSavedView({ clusterId, sourceId, page, name, query, shared }, username) {
  if (!VIEW_PAGES.includes(page)) throw new SavedViewError(`The page must be one of ${VIEW_PAGES.join(", ")}.`);
  const source = getOtelSource(Number(sourceId));
  if (!source || source.clusterId !== String(clusterId)) throw new SavedViewError("The OTel source is not in this cluster.", 404);
  const view = { clusterId: String(clusterId), sourceId: source.id, page, name: checkName(name), query: checkQuery(query), owner: username, shared: Boolean(shared) };
  const [{ count }] = db.select({ count: sql`count(*)` }).from(otelSavedViews).where(eq(otelSavedViews.owner, username)).all();
  if (Number(count) >= MAX_VIEWS_PER_USER) throw new SavedViewError(`You have ${MAX_VIEWS_PER_USER} saved views. Delete one first.`);
  if (sameName(view)) throw new SavedViewError(`You already have a view with the name "${view.name}" on this page.`, 409);
  const row = db.insert(otelSavedViews).values(view).returning().get();
  return toView(row, username);
}

function ownedView(id, user) {
  const row = db.select().from(otelSavedViews).where(eq(otelSavedViews.id, Number(id))).get();
  if (!row) throw new SavedViewError("The view does not exist.", 404);
  const isAdmin = user.role === "admin" || user.role === "superadmin";
  // Another user's private view is hidden, so it is "not found" for everyone else.
  if (row.owner !== user.username && !row.shared) throw new SavedViewError("The view does not exist.", 404);
  if (row.owner !== user.username && !isAdmin) throw new SavedViewError("Only the owner of a view or an admin can change it.", 403);
  return row;
}

export function updateSavedView(id, { name, query, shared }, user) {
  const row = ownedView(id, user);
  const changes = { updatedAt: new Date().toISOString() };
  if (name !== undefined) changes.name = checkName(name);
  if (query !== undefined) changes.query = checkQuery(query);
  if (shared !== undefined) changes.shared = Boolean(shared);
  if (changes.name && sameName({ ...row, name: changes.name }, row.id)) {
    throw new SavedViewError(`A view with the name "${changes.name}" already exists on this page.`, 409);
  }
  const updated = db.update(otelSavedViews).set(changes).where(eq(otelSavedViews.id, row.id)).returning().get();
  return toView(updated, user.username);
}

export function deleteSavedView(id, user) {
  const row = ownedView(id, user);
  db.delete(otelSavedViews).where(eq(otelSavedViews.id, row.id)).run();
}
