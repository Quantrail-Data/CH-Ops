// SPDX-License-Identifier: Apache-2.0
// SavedViews.jsx - the "Views" menu of the Traces, Logs and Metrics pages.
//
// A view is a name and the URL query of the page. Opening a view puts its
// query in the URL, and the page reads it as usual.

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import Icon from "../common/Icon.jsx";
import { Badge, Button, FormField, Input, Notice } from "../ui/index.jsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu.jsx";
import { Modal } from "../ui/modal.jsx";
import { useToast } from "../layout/Toast.jsx";
import { apiFetch } from "../../utils/api.js";
import { useAuth, useConnection } from "../../App.jsx";

function SaveViewDialog({ title, initial, onSave, onClose }) {
  const [name, setName] = useState(initial.name);
  const [shared, setShared] = useState(initial.shared);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await onSave({ name: name.trim(), shared });
      onClose();
    } catch (saveError) {
      setError(saveError.message);
      setSaving(false);
    }
  }

  return (
    <Modal onClose={onClose} label={title} style={{ maxWidth: 460, width: "94%" }}>
      <div className="otel-dialog-title"><Icon className="ti ti-bookmark" /> {title}</div>
      <FormField label="Name">
        <Input aria-label="View name" value={name} maxLength={80} autoFocus onChange={(event) => setName(event.target.value)} onKeyDown={(event) => event.key === "Enter" && name.trim() && save()} style={{ width: "100%" }} />
      </FormField>
      <label className="otel-check" style={{ marginTop: 12 }}>
        <input type="checkbox" checked={shared} onChange={(event) => setShared(event.target.checked)} />
        Share with all users of this cluster
      </label>
      {error && <Notice tone="danger" style={{ marginTop: 12 }}>{error}</Notice>}
      <div className="otel-dialog-actions">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant="primary" onClick={save} disabled={saving || !name.trim()}>{saving ? "Saving..." : "Save"}</Button>
      </div>
    </Modal>
  );
}

function ManageViewsDialog({ views, canChange, onRename, onToggleShare, onDelete, onClose }) {
  const [renaming, setRenaming] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [error, setError] = useState(null);

  async function run(work) {
    setError(null);
    try {
      await work();
    } catch (runError) {
      setError(runError.message);
    }
  }

  return (
    <Modal onClose={onClose} label="Manage views" style={{ maxWidth: 620, width: "94%" }}>
      <div className="otel-dialog-title"><Icon className="ti ti-bookmarks" /> Manage views</div>
      {!views.length && <div className="otel-muted otel-small">There are no views on this page yet.</div>}
      <div className="otel-view-list">
        {views.map((view) => (
          <div key={view.id} className="otel-view-row">
            <span className="otel-view-name">
              {view.name}
              {view.shared && <Badge tone="info">shared</Badge>}
              {!view.mine && <span className="otel-muted otel-small">by {view.owner}</span>}
            </span>
            {canChange(view) && (
              <span className="otel-view-actions">
                {deleting === view.id ? (
                  <>
                    <span className="otel-small">Delete this view?</span>
                    <Button variant="danger" size="sm" onClick={() => run(() => onDelete(view))}>Delete</Button>
                    <Button variant="ghost" size="sm" onClick={() => setDeleting(null)}>Keep</Button>
                  </>
                ) : (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => setRenaming(view)}>Rename</Button>
                    <Button variant="ghost" size="sm" onClick={() => run(() => onToggleShare(view))}>{view.shared ? "Stop sharing" : "Share"}</Button>
                    <Button variant="ghost" size="sm" onClick={() => setDeleting(view.id)}>Delete</Button>
                  </>
                )}
              </span>
            )}
          </div>
        ))}
      </div>
      {error && <Notice tone="danger" style={{ marginTop: 12 }}>{error}</Notice>}
      <div className="otel-dialog-actions">
        <Button variant="secondary" onClick={onClose}>Close</Button>
      </div>
      {renaming && (
        <SaveViewDialog
          title="Rename view"
          initial={{ name: renaming.name, shared: renaming.shared }}
          onSave={(values) => onRename(renaming, values)}
          onClose={() => setRenaming(null)}
        />
      )}
    </Modal>
  );
}

export default function SavedViews({ page, sourceId }) {
  const toast = useToast();
  const { auth } = useAuth();
  const { selectedClusterId } = useConnection();
  const [searchParams, setSearchParams] = useSearchParams();
  const [views, setViews] = useState([]);
  const [dialog, setDialog] = useState(null);
  const isAdmin = auth?.role === "admin" || auth?.role === "superadmin";

  const load = useCallback(() => {
    if (!selectedClusterId) return;
    apiFetch(`/api/otel/views?clusterId=${encodeURIComponent(selectedClusterId)}&page=${page}`)
      .then((list) => setViews(list || []))
      .catch(() => setViews([]));
  }, [selectedClusterId, page]);

  useEffect(load, [load]);

  async function saveCurrent({ name, shared }) {
    const view = await apiFetch("/api/otel/views", {
      method: "POST",
      body: JSON.stringify({ clusterId: selectedClusterId, sourceId, page, name, shared, query: searchParams.toString() }),
    });
    toast.success(`Saved the view "${view.name}".`);
    load();
  }

  async function change(view, values) {
    await apiFetch(`/api/otel/views/${view.id}`, { method: "PUT", body: JSON.stringify(values) });
    load();
  }

  async function remove(view) {
    await apiFetch(`/api/otel/views/${view.id}`, { method: "DELETE" });
    load();
  }

  const mine = views.filter((view) => view.mine);
  const shared = views.filter((view) => !view.mine);
  const current = searchParams.toString();
  const activeView = views.find((view) => view.query === current);
  const item = (view) => (
    <DropdownMenuItem key={view.id} onClick={() => setSearchParams(new URLSearchParams(view.query))} title={view.name}>
      {view.query === current ? <Icon className="ti ti-check" /> : <Icon className="ti ti-bookmark" />}
      <span className="otel-view-menu-name">{view.name}</span>
    </DropdownMenuItem>
  );

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="secondary" size="sm" aria-label={activeView ? `Saved views, active view: ${activeView.name}` : "Saved views"} title={activeView?.name} />}
        >
          <Icon className="ti ti-bookmarks" /> {activeView ? <>Views: <span className="otel-view-button-name">{activeView.name}</span></> : "Views"}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="tw:min-w-[260px] tw:max-w-[360px]">
          {mine.length > 0 && (
            <DropdownMenuGroup>
              <DropdownMenuLabel>My views</DropdownMenuLabel>
              {mine.map(item)}
            </DropdownMenuGroup>
          )}
          {shared.length > 0 && (
            <DropdownMenuGroup>
              <DropdownMenuLabel>Shared views</DropdownMenuLabel>
              {shared.map(item)}
            </DropdownMenuGroup>
          )}
          {views.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => setDialog("save")}>
              <Icon className="ti ti-device-floppy" /> Save this view...
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setDialog("manage")}>
              <Icon className="ti ti-settings" /> Manage views...
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === "save" && <SaveViewDialog title="Save this view" initial={{ name: "", shared: false }} onSave={saveCurrent} onClose={() => setDialog(null)} />}
      {dialog === "manage" && (
        <ManageViewsDialog
          views={views}
          canChange={(view) => view.mine || isAdmin}
          onRename={(view, values) => change(view, values)}
          onToggleShare={(view) => change(view, { shared: !view.shared })}
          onDelete={remove}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}
