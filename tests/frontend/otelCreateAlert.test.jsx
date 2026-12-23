// SPDX-License-Identifier: Apache-2.0
// otelCreateAlert.test.jsx - "Create alert" on the OTel pages: the helpers of
// the dialog, and the Alert Rules page that opens the filled-in rule.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import AlertRules from "../../src/frontend/components/alerting/AlertRules.jsx";
import { setAlertDraft, takeAlertDraft } from "../../src/frontend/components/alerting/alertDraft.js";
import { firstNodeName, startThreshold } from "../../src/frontend/components/otel/CreateAlert.jsx";

const mockUseAuth = vi.fn();

vi.mock("../../src/frontend/utils/api.js", () => ({
  apiFetch: vi.fn(async () => []),
  runQuery: vi.fn(async () => ({ rows: [] })),
}));

const CLUSTERS = [
  { id: "plain", name: "plain", nodes: [{ host: "node-a1" }, { host: "node-a2" }] },
  { id: "k8s", name: "k8s", nodes: [{ name: "replica-1", host: "shared" }] },
  { id: "empty", name: "empty", nodes: [] },
];

vi.mock("../../src/frontend/App.jsx", () => ({
  useAuth: () => mockUseAuth(),
  useConnection: () => ({ clusters: CLUSTERS, selectedClusterId: "plain" }),
}));

vi.mock("../../src/frontend/components/editor/SqlEditor.jsx", () => ({
  default: ({ value }) => <textarea aria-label="SQL" value={value} readOnly />,
}));

const DRAFT = {
  name: "OTel spans: p99 duration by service",
  description: "From the OTel pages.",
  sql: "SELECT 1 AS value",
  schedule: "*/15 * * * *",
  threshold: 500,
  operator: "gt",
  severity: "warning",
  cluster_id: "plain",
  nodes: ["node-a1"],
  otel: { minutes: 15, valueText: "712 ms" },
};

describe("Create alert helpers", () => {
  it("takes the first node of the cluster, by name", () => {
    expect(firstNodeName(CLUSTERS, "plain")).toBe("node-a1");
    expect(firstNodeName(CLUSTERS, "k8s")).toBe("replica-1");
    expect(firstNodeName(CLUSTERS, "empty")).toBeNull();
    expect(firstNodeName(CLUSTERS, "gone")).toBeNull();
  });

  it("starts the threshold at the value now, with 3 digits", () => {
    expect(startThreshold(711.6392)).toBe(712);
    expect(startThreshold(0.074444)).toBe(0.0744);
    expect(startThreshold(0)).toBe(0);
    expect(startThreshold(Number.NaN)).toBe(0);
  });

  it("gives a draft only once", () => {
    setAlertDraft(DRAFT);
    expect(takeAlertDraft()).toBe(DRAFT);
    expect(takeAlertDraft()).toBeNull();
  });
});

describe("Alert Rules page with a draft", () => {
  beforeEach(() => {
    cleanup();
    takeAlertDraft();
  });
  afterEach(() => cleanup());

  it("opens the form with the rule and the note about one node", async () => {
    mockUseAuth.mockReturnValue({ auth: { role: "admin" } });
    setAlertDraft(DRAFT);
    render(<AlertRules />);
    expect(await screen.findByDisplayValue("OTel spans: p99 duration by service")).toBeInTheDocument();
    expect(screen.getByDisplayValue("*/15 * * * *")).toBeInTheDocument();
    expect(screen.getByDisplayValue("500")).toBeInTheDocument();
    expect(screen.getByText(/This rule comes from the OTel pages/).textContent).toContain("keep the schedule at every 15 minutes");
    expect(screen.getByText(/The rule runs on one node only/)).toBeInTheDocument();
  });

  it("does not open the form for a user who is not an admin", async () => {
    mockUseAuth.mockReturnValue({ auth: { role: "editor" } });
    setAlertDraft(DRAFT);
    render(<AlertRules />);
    await screen.findByText(/only available for administrators/);
    expect(screen.queryByDisplayValue("OTel spans: p99 duration by service")).toBeNull();
  });
});
