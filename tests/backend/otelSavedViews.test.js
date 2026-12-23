// SPDX-License-Identifier: Apache-2.0
// otelSavedViews.test.js - Unit tests for the saved views of the OTel pages
// (services/otelSavedViews.js and their handlers in controllers/otel.js).

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Each file in tests/backend runs in its own process, so this DB_PATH is used
// only by this file. It must be set before the database module is loaded.
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "chops-otel-views-"));
process.env.DB_PATH = path.join(tempDir, "chops.db");
const migration = Bun.spawnSync([process.execPath, "src/backend/db/migrate.js"], {
  env: {
    ...process.env,
    SUPER_ADMIN_1: "views-test-admin",
    SUPER_ADMIN_1_PASSWORD: "views-test-password",
    SUPER_ADMIN_1_EMAIL: "views-admin@example.com",
    ENCRYPTION_SECRET: "views-test-encryption-secret-32-ch",
  },
});
if (migration.exitCode !== 0) throw new Error(`migrate.js failed: ${migration.stderr.toString()}`);

const store = await import("../../src/backend/services/otelSources.js");
const views = await import("../../src/backend/services/otelSavedViews.js");
const controller = await import("../../src/backend/controllers/otel.js");

afterAll(() => fs.rmSync(tempDir, { recursive: true, force: true }));

const CLUSTER = "cluster_views";
const ALICE = { username: "alice", role: "editor" };
const BOB = { username: "bob", role: "readonly" };
const ADMIN = { username: "root", role: "admin" };
let sourceId;

function newSource(name) {
  return store.createOtelSource({ clusterId: CLUSTER, name, queryMode: "direct", mappings: [] }, "tester").id;
}

function view(extra = {}) {
  return { clusterId: CLUSTER, sourceId, page: "logs", name: "Errors", query: "source=1&severity=error", shared: false, ...extra };
}

async function call(handler, { user, body, query = {}, params = {} }) {
  const response = { status: 200, body: undefined };
  const res = {
    status(code) {
      response.status = code;
      return res;
    },
    json(value) {
      response.body = value;
      return res;
    },
  };
  await handler({ user, body, query, params }, res);
  return response;
}

beforeEach(() => {
  for (const source of store.listOtelSources(CLUSTER)) store.deleteOtelSource(source.id);
  sourceId = newSource("Exporter");
});

describe("saved views", () => {
  it("shows a user their own views and the shared views of others, not the private views of others", () => {
    views.createSavedView(view({ name: "Mine" }), "alice");
    views.createSavedView(view({ name: "Bob private" }), "bob");
    views.createSavedView(view({ name: "Bob shared", shared: true }), "bob");
    const seen = views.listSavedViews({ clusterId: CLUSTER, page: "logs", username: "alice" });
    expect(seen.map((item) => [item.name, item.mine])).toEqual([["Mine", true], ["Bob shared", false]]);
    // An admin does not see private views of others either.
    expect(views.listSavedViews({ clusterId: CLUSTER, page: "logs", username: "root" }).map((item) => item.name)).toEqual(["Bob shared"]);
    expect(views.listSavedViews({ clusterId: CLUSTER, page: "traces", username: "alice" })).toEqual([]);
  });

  it("checks the name, the page, the source and the size", () => {
    expect(() => views.createSavedView(view({ name: "  " }), "alice")).toThrow("A view needs a name.");
    expect(() => views.createSavedView(view({ page: "map" }), "alice")).toThrow("The page must be one of traces, logs, metrics.");
    expect(() => views.createSavedView(view({ sourceId: 9999 }), "alice")).toThrow("The OTel source is not in this cluster.");
    expect(() => views.createSavedView(view({ query: "x".repeat(5000) }), "alice")).toThrow("at most 4096 characters");
    views.createSavedView(view(), "alice");
    expect(() => views.createSavedView(view(), "alice")).toThrow('You already have a view with the name "Errors"');
    // Another user can use the same name.
    expect(views.createSavedView(view(), "bob").name).toBe("Errors");
  });

  it("lets only the owner or an admin change a shared view", async () => {
    const shared = views.createSavedView(view({ shared: true }), "alice");
    expect((await call(controller.putSavedView, { user: BOB, params: { id: shared.id }, body: { name: "Mine now" } })).status).toBe(403);
    const renamed = await call(controller.putSavedView, { user: ADMIN, params: { id: shared.id }, body: { name: "Checked" } });
    expect(renamed.body.name).toBe("Checked");
    expect((await call(controller.deleteSavedViewHandler, { user: ALICE, params: { id: shared.id } })).body).toEqual({ ok: true });
  });

  it("hides a private view from everyone else, also from an admin", async () => {
    const hidden = views.createSavedView(view(), "alice");
    const response = await call(controller.deleteSavedViewHandler, { user: ADMIN, params: { id: hidden.id } });
    expect(response.status).toBe(404);
  });

  it("deletes the views of a source with the source", () => {
    views.createSavedView(view({ shared: true }), "alice");
    store.deleteOtelSource(sourceId);
    expect(views.listSavedViews({ clusterId: CLUSTER, page: "logs", username: "alice" })).toEqual([]);
  });

  it("saves the query without a leading question mark", async () => {
    const response = await call(controller.postSavedView, { user: ALICE, body: view({ query: "?source=1&q=timeout" }) });
    expect(response.status).toBe(200);
    expect(response.body.query).toBe("source=1&q=timeout");
  });
});
