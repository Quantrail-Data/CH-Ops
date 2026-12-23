// SPDX-License-Identifier: Apache-2.0
// openInSqlEditor.js - adds a SQL Editor tab with the SQL of an OTel chart or
// table. The page then goes to the SQL Editor, which opens the new tab.

import { MAX_TABS, TABS_KEY, makeTab, nextTabName } from "../editor/useQueryTabs.js";

export const SQL_EDITOR_ROUTE = "/editor/query";

function storedTabs() {
  try {
    const stored = JSON.parse(localStorage.getItem(TABS_KEY));
    return Array.isArray(stored?.tabs) ? stored.tabs : [];
  } catch {
    return [];
  }
}

// Gives false when the editor has no room for one more tab, or when the
// browser does not let the page save it.
export function addSqlEditorTab(sql) {
  const tabs = storedTabs();
  if (tabs.length >= MAX_TABS) return false;
  const tab = makeTab({ name: nextTabName(tabs), sql });
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify({ tabs: [...tabs, tab], activeId: tab.id }));
    return true;
  } catch {
    return false;
  }
}
