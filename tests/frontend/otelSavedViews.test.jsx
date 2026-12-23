// SPDX-License-Identifier: Apache-2.0
// otelSavedViews.test.jsx - the Views button shows the name of the saved view
// that matches the page, and only then.

import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const VIEWS = [
  { id: 1, name: "Checkout errors", query: "service=checkout&status=error", mine: true },
  { id: 2, name: "Slow frontend", query: "service=frontend&minMs=500", mine: false },
];

vi.mock("../../src/frontend/utils/api.js", () => ({
  apiFetch: vi.fn(async () => VIEWS),
}));
vi.mock("../../src/frontend/App.jsx", () => ({
  useAuth: () => ({ auth: { role: "admin" } }),
  useConnection: () => ({ selectedClusterId: "c1" }),
}));
vi.mock("../../src/frontend/components/layout/Toast.jsx", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock("../../src/frontend/components/common/Icon.jsx", () => ({
  default: ({ className }) => <span data-icon={className} />,
}));

import SavedViews from "../../src/frontend/components/otel/SavedViews.jsx";
import { apiFetch } from "../../src/frontend/utils/api.js";

function renderAt(search) {
  return render(
    <MemoryRouter initialEntries={[`/otel/traces?${search}`]}>
      <SavedViews page="traces" sourceId="s1" />
    </MemoryRouter>,
  );
}

afterEach(cleanup);

describe("SavedViews button", () => {
  it("shows the name of the view that matches the page", async () => {
    renderAt("service=checkout&status=error");
    expect(await screen.findByText("Checkout errors")).toBeTruthy();
    expect(screen.getByRole("button", { name: /active view: Checkout errors/ })).toBeTruthy();
  });

  it("shows only 'Views' when the page matches no saved view", async () => {
    renderAt("service=cart");
    // Wait until the views are loaded, so the check is not done too early.
    await waitFor(() => expect(apiFetch).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    const button = screen.getByRole("button", { name: "Saved views" });
    expect(button.textContent).toContain("Views");
    expect(screen.queryByText("Checkout errors")).toBeNull();
  });
});
