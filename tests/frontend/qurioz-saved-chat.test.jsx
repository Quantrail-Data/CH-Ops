// qurioz-saved-chat.test.jsx - A saved chat runs its SQL only after the ClickHouse login is known.
// Copyright (C) 2026 Quantrail Data Private Limited

import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import QuriozChatComponent from "../../src/frontend/components/qurioz/QuriozChatComponent.jsx";

const mockApiFetch = vi.fn();
const mockRunQuery = vi.fn();
const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };

vi.mock("../../src/frontend/utils/api.js", () => ({
  apiFetch: (...args) => mockApiFetch(...args),
  runQuery: (...args) => mockRunQuery(...args),
}));

vi.mock("../../src/frontend/components/layout/Toast.jsx", () => ({
  useToast: () => mockToast,
}));

vi.mock("../../src/frontend/App.jsx", () => ({
  useConnection: () => ({
    clusters: [],
    clusterName: "local-pair",
    selectedClusterId: "local-pair",
    user: "",
    password: "",
    port: 8123,
    connected: true,
    selectedNode: "ch-node-1",
    nodeName: "ch-node-1",
  }),
  useTheme: () => ({ theme: "light" }),
}));

const SAVED_SQL = "SELECT 1 AS answer";
let hasLogin;

function answerFor(path) {
  if (path === "/api/ai/connect") return hasLogin ? { connected: true, chUser: "chops" } : { connected: false };
  if (path === "/api/ai/chats/1") {
    return { messages: [{ id: 1, chatId: 1, instruction: "What is the answer?", sql: SAVED_SQL }] };
  }
  if (path === "/api/ai/databases") return { databases: [] };
  if (path === "/api/qurioz/api-keys/active") return { apiKey: null };
  if (path === "/api/qurioz/api-keys") return { apiKeys: [] };
  return {};
}

function openSavedChat() {
  render(
    <MemoryRouter initialEntries={["/qurioz/1"]}>
      <Routes>
        <Route path="/qurioz/:session_id" element={<QuriozChatComponent ScrollBottomAuto={() => {}} sidebar={false} />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mockToast.error.mockReset();
  mockApiFetch.mockReset();
  mockApiFetch.mockImplementation(async (path) => answerFor(path));
  mockRunQuery.mockReset();
  mockRunQuery.mockResolvedValue({ rows: [{ answer: 1 }], columns: ["answer"] });
});

afterEach(() => cleanup());

describe("a saved Qurioz chat", () => {
  it("runs its SQL when the ClickHouse login arrives, with no error message", async () => {
    hasLogin = true;
    openSavedChat();
    await waitFor(() => expect(mockRunQuery).toHaveBeenCalled());
    expect(mockRunQuery.mock.calls[0][0]).toBe(SAVED_SQL);
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it("shows no error message and runs nothing without a login", async () => {
    hasLogin = false;
    openSavedChat();
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledWith("/api/ai/chats/1", { method: "GET" }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mockRunQuery).not.toHaveBeenCalled();
    expect(mockToast.error).not.toHaveBeenCalled();
  });
});
