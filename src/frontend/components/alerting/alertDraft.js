// SPDX-License-Identifier: Apache-2.0
// alertDraft.js - hands a filled-in alert rule from another page (for example
// "Create alert" on the OTel pages) to the Alert Rules page.
//
// The draft lives in memory only. The Alert Rules page takes it once, so a
// reload of the page does not open it again.

let pendingDraft = null;

export function setAlertDraft(draft) {
  pendingDraft = draft;
}

export function takeAlertDraft() {
  const draft = pendingDraft;
  pendingDraft = null;
  return draft;
}
