// SPDX-License-Identifier: Apache-2.0
// otelWritePlan.test.jsx - the confirmation of the OTel write actions, and the
// options of the Setup page.

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import WritePlan, { missingGrants } from "../../src/frontend/components/otel/WritePlan.jsx";

vi.mock("../../src/frontend/App.jsx", () => ({ useAuth: () => ({ auth: { role: "editor" } }), useConnection: () => ({ selectedClusterId: "c1", clusters: [] }) }));
vi.mock("../../src/frontend/utils/api.js", () => ({ apiFetch: vi.fn(async () => ({})) }));
vi.mock("../../src/frontend/components/layout/Toast.jsx", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));

const { tableOptions } = await import("../../src/frontend/components/otel/OtelSetup.jsx");

afterEach(() => cleanup());

const runButton = () => screen.getByRole("button", { name: /Change TTL/ });

describe("WritePlan", () => {
  it("runs only after the confirmation", () => {
    const onRun = vi.fn();
    render(<WritePlan sql="ALTER TABLE t MODIFY TTL x" grants={[{ grant: "ALTER MODIFY TTL", on: "d.t", granted: true }]} connected runLabel="Change TTL" onRun={onRun} />);
    expect(runButton()).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(runButton());
    expect(onRun).toHaveBeenCalledTimes(1);
  });

  it("needs the table name when the action deletes data", () => {
    render(<WritePlan sql="ALTER TABLE t MODIFY TTL x" grants={[]} tableName="otel_logs" connected runLabel="Change TTL" onRun={() => {}} />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(runButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Table name to confirm"), { target: { value: "otel_log" } });
    expect(runButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Table name to confirm"), { target: { value: "otel_logs" } });
    expect(runButton()).toBeEnabled();
  });

  it("does not run without a connection or with a missing grant", () => {
    const { rerender } = render(<WritePlan sql="x" grants={[]} connected={false} runLabel="Change TTL" onRun={() => {}} />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(runButton()).toBeDisabled();
    rerender(<WritePlan sql="x" grants={[{ grant: "ALTER", on: "d.t", granted: false }]} connected runLabel="Change TTL" onRun={() => {}} />);
    expect(runButton()).toBeDisabled();
    expect(screen.getByText(/does not have all the grants/)).toBeInTheDocument();
  });

  it("counts only grants that are surely missing", () => {
    expect(missingGrants([{ granted: true }, { granted: null }, { granted: false, grant: "A" }])).toEqual([{ granted: false, grant: "A" }]);
  });
});

describe("Setup options", () => {
  it("sends only the chosen signals, with numbers for the days", () => {
    const options = tableOptions({
      database: " otel ",
      cluster: "",
      signals: { traces: true, logs: false, metrics: true },
      names: { traces: "otel_traces", logs: "otel_logs", metrics: "m " },
      ttlDays: { traces: "3", logs: "7", metrics: "" },
    });
    expect(options).toEqual({ database: "otel", cluster: "", signals: ["traces", "metrics"], names: { traces: "otel_traces", metrics: "m" }, ttlDays: { traces: 3, metrics: 0 } });
  });
});
