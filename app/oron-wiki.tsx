"use client";
import { useConfirm, EmptyState } from "./oron-ui";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { Alert, AlertDescription } from "@/components/ui/alert";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";

import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronRight,
  Download,
  FolderOpen,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";

type Page = {
  id: string;
  title: string;
  content: string;
  sourceIds: string[];
  links: string[];
  reviewed: boolean;
};
type VaultConflict = {
  id: string;
  pageId?: string;
  path: string;
  reason: string;
  incoming?: { title: string; content: string };
  status?: string;
};

type DirectoryPicker = (options: {
  mode: string;
}) => Promise<FileSystemDirectoryHandle>;

async function api(path: string, method = "GET", body?: unknown) {
  const response = await fetch("/api/wiki" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = (await response.json()) as {
    error?: string;
    pages?: Page[];
    files?: { path: string; content: string; baseHash?: string }[];
    imported?: string[];
    conflicts?: VaultConflict[];
  };
  if (!response.ok)
    throw new Error(data.error || "The wiki could not be updated.");
  return data;
}

type BusyAction =
  | "compile"
  | "review"
  | "delete"
  | "export-folder"
  | "download"
  | "load"
  | null;

type ConflictResolution = {
  id: string;
  decision: "keep-current" | "import-unreviewed" | "copy";
};

const MAX_VAULT_FILES = 50;
const MAX_VAULT_FILE_BYTES = 25_000;

function vaultFilename(file: File) {
  const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath || "";
  return relative.split("/").filter(Boolean).pop() || file.name;
}

function vaultSelectionError(files: File[]) {
  if (files.length > MAX_VAULT_FILES) {
    return `Select no more than ${MAX_VAULT_FILES} exported notes at a time.`;
  }
  const unsupported = files.find((file) => !/^[a-zA-Z0-9_-]+\.md$/.test(vaultFilename(file)));
  if (unsupported) {
    return `${unsupported.name} is not an exported Oron note. Choose .md files from the exported pages folder.`;
  }
  const tooLarge = files.find((file) => file.size > MAX_VAULT_FILE_BYTES);
  if (tooLarge) {
    return `${tooLarge.name} exceeds the 25 KB limit. Choose a smaller exported note.`;
  }
  return "";
}

export default function Wiki({ sourceCount }: { sourceCount?: number }) {
  const confirm = useConfirm();
  const [pages, setPages] = useState<Page[]>([]);
  const [busyAction, setBusyAction] = useState<BusyAction>("load");
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState("");
  const [vaultConflicts, setVaultConflicts] = useState<VaultConflict[]>([]);
  const [conflictLoadError, setConflictLoadError] = useState("");
  const [importingVault, setImportingVault] = useState(false);
  const [selectedVaultFiles, setSelectedVaultFiles] = useState<File[]>([]);
  const [resolvingConflict, setResolvingConflict] = useState<ConflictResolution | null>(null);
  const vaultInputRef = useRef<HTMLInputElement>(null);
  const wikiRowRefs = useRef(new Map<string, HTMLButtonElement>());
  const editorReturnFocusId = useRef<string | null>(null);
  const [selected, setSelected] = useState<Page | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const importReturnFocusRef = useRef<"button" | "picker" | null>(null);
  const editorWasOpen = useRef(false);
  const wikiSectionRef = useRef<HTMLElement>(null);
  const wikiBusy = busyAction !== null || importingVault || resolvingConflict !== null;

  const selectedPage = selected
    ? pages.find((page) => page.id === selected.id)
    : null;
  const editorDirty = Boolean(
    selected &&
      selectedPage &&
      (selected.title !== selectedPage.title ||
        selected.content !== selectedPage.content),
  );

  async function loadPages() {
    setBusyAction("load");
    setInitialLoading(true);
    setLoadError("");
    try {
      const data = await api("");
      setPages(data.pages || []);
      await loadVaultConflicts();
    } catch (loadFailure) {
      setLoadError(
        loadFailure instanceof Error
          ? loadFailure.message
          : "The wiki could not be loaded.",
      );
    } finally {
      setInitialLoading(false);
      setBusyAction(null);
    }
  }

  async function loadVaultConflicts() {
    try {
      const data = await api("/conflicts");
      setVaultConflicts(data.conflicts || []);
      setConflictLoadError("");
      return true;
    } catch (failure) {
      setConflictLoadError(
        failure instanceof Error
          ? failure.message
          : "Vault conflicts could not be loaded.",
      );
      return false;
    }
  }

  async function importVaultFiles(files: File[]) {
    if (!files.length || importingVault || busyAction || resolvingConflict) return;
    const invalidSelection = vaultSelectionError(files);
    if (invalidSelection) {
      setError(invalidSelection);
      return;
    }
    importReturnFocusRef.current = document.activeElement === importButtonRef.current
      ? "button"
      : null;
    setImportingVault(true);
    setError("");
    setProgress("Checking note revisions and preserving conflicts…");
    try {
      const payload = await Promise.all(files.map(async (file) => {
        const name = vaultFilename(file);
        return { path: `pages/${name}`, content: await file.text() };
      }));
      const result = await api("/import", "POST", { files: payload });
      setSelectedVaultFiles([]);
      if (vaultInputRef.current) vaultInputRef.current.value = "";
      if (importReturnFocusRef.current) importReturnFocusRef.current = "picker";
      await loadPages();
      setNotice(`${(result.imported || []).length} note${result.imported?.length === 1 ? "" : "s"} imported for review. ${result.conflicts?.length || 0} conflict${result.conflicts?.length === 1 ? " was" : "s were"} preserved.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Vault notes could not be imported.");
    } finally {
      setProgress("");
      setImportingVault(false);
    }
  }

  async function resolveVaultConflict(conflict: VaultConflict, decision: "keep-current" | "import-unreviewed" | "copy") {
    if (resolvingConflict || busyAction || importingVault || !conflict.pageId) return;
    setResolvingConflict({ id: conflict.id, decision });
    setError("");
    const action = decision === "keep-current"
      ? "Keeping the current note…"
      : decision === "copy"
        ? "Saving the external edit as a separate note…"
        : "Importing the external edit for review…";
    setProgress(action);
    try {
      await api(`/conflicts/${encodeURIComponent(conflict.id)}/resolve`, "POST", { decision });
      if (decision !== "keep-current") await loadPages();
      else await loadVaultConflicts();
      setNotice(decision === "keep-current" ? "Kept the current app note." : decision === "copy" ? "External text kept as a separate unreviewed note." : "External edit imported for review.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The vault conflict could not be resolved.");
    } finally {
      setResolvingConflict(null);
      setProgress("");
    }
  }

  useEffect(() => {
    let current = true;
    async function bootstrap() {
      try {
        const data = await api("");
        if (!current) return;
        setPages(data.pages || []);
        await loadVaultConflicts();
      } catch (loadFailure) {
        if (current) setLoadError(
          loadFailure instanceof Error
            ? loadFailure.message
            : "The wiki could not be loaded.",
        );
      } finally {
        if (current) {
          setInitialLoading(false);
          setBusyAction(null);
        }
      }
    }
    void bootstrap();
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const selectedId = selected?.id;
  useEffect(() => {
    if (selectedId) {
      editorWasOpen.current = true;
      titleInputRef.current?.focus();
      return;
    }
    if (editorWasOpen.current && !wikiBusy) {
      editorWasOpen.current = false;
      const targetId = editorReturnFocusId.current;
      editorReturnFocusId.current = null;
      const focusTarget = targetId ? wikiRowRefs.current.get(targetId) : undefined;
      (focusTarget || wikiSectionRef.current)?.focus();
    }
  }, [selectedId, wikiBusy]);

  useEffect(() => {
    if (wikiBusy || !importReturnFocusRef.current) return;
    const target = importReturnFocusRef.current;
    importReturnFocusRef.current = null;
    if (document.activeElement !== document.body) return;
    const element = target === "picker" ? vaultInputRef.current : importButtonRef.current;
    if (element && !element.disabled) element.focus();
  }, [wikiBusy, selectedVaultFiles.length]);

  async function compile() {
    if (wikiBusy || sourceCount === 0) return;
    setBusyAction("compile");
    setError("");
    setProgress("Compiling connected sources into reviewable notes…");
    try {
      const d = await api("/compile", "POST", {});
      setPages(d.pages || []);
      setNotice("New notes are ready for review.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress("");
      setBusyAction(null);
    }
  }

  async function review() {
    if (!selected || wikiBusy) return;
    setBusyAction("review");
    setError("");
    setProgress("Saving your reviewed note…");
    try {
      const d = await api("/" + selected.id, "POST", {
        ...selected,
        reviewed: true,
      });
      setPages(d.pages || []);
      editorReturnFocusId.current = selected.id;
      setSelected(null);
      setNotice("Note accepted. Oron can now use it.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress("");
      setBusyAction(null);
    }
  }

  async function remove(id: string) {
    if (wikiBusy) return;
    if (!(await confirm("Delete this compiled note?"))) return;
    setBusyAction("delete");
    setError("");
    setProgress("Deleting note…");
    try {
      const d = await api("/" + id, "DELETE");
      setPages(d.pages || []);
      const removedIndex = pages.findIndex((page) => page.id === id);
      const remainingPages = d.pages || [];
      const nextPage = remainingPages.length
        ? remainingPages[Math.min(Math.max(removedIndex, 0), remainingPages.length - 1)]
        : undefined;
      editorReturnFocusId.current = nextPage?.id || null;
      setSelected(null);
      setNotice("Compiled note deleted.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress("");
      setBusyAction(null);
    }
  }

  async function exportFolder() {
    if (wikiBusy) return;
    setBusyAction("export-folder");
    setError("");
    setProgress("Choose a folder to save your linked Markdown notes…");
    try {
      const picker = (window as unknown as { showDirectoryPicker?: DirectoryPicker })
        .showDirectoryPicker;
      if (!picker) {
        setError(
          "Folder access needs Chrome or Edge. You can download Markdown instead in this browser.",
        );
        return;
      }
      const handle = await picker({ mode: "readwrite" });
      setProgress("Saving linked Markdown notes to your folder…");
      const d = await api("/vault");
      const folder = await handle.getDirectoryHandle(
        "Oron-" + new Date().toISOString().replace(/[:.]/g, "-"),
        { create: true },
      );
      for (const file of d.files || []) {
        const parts = file.path.split("/");
        let directory = folder;
        for (const part of parts.slice(0, -1))
          directory = await directory.getDirectoryHandle(part, { create: true });
        const entry = await directory.getFileHandle(parts[parts.length - 1], {
          create: true,
        });
        const writable = await entry.createWritable();
        await writable.write(file.content);
        await writable.close();
      }
      setNotice(
        "Linked Markdown notes saved in a new Oron folder. Existing notes were preserved.",
      );
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setProgress("");
      setBusyAction(null);
    }
  }

  async function download() {
    if (wikiBusy) return;
    setBusyAction("download");
    setError("");
    setProgress("Preparing your Markdown download…");
    try {
      const d = await api("/vault");
      const md = (d.files || [])
        .map((f) => `<!-- ${f.path} -->\n${f.content}`)
        .join("\n\n---\n\n");
      const href = URL.createObjectURL(
        new Blob([md], { type: "text/markdown" }),
      );
      const a = document.createElement("a");
      a.href = href;
      a.download = "Oron-wiki.md";
      a.click();
      URL.revokeObjectURL(href);
      setNotice("Markdown download started.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress("");
      setBusyAction(null);
    }
  }

  async function selectPage(page: Page) {
    if (wikiBusy || selected?.id === page.id) return;
    if (
      editorDirty &&
      !(await confirm("Discard your unsaved changes and open another note?"))
    )
      return;
    editorReturnFocusId.current = page.id;
    setSelected(page);
  }

  async function closeEditor() {
    if (wikiBusy) return;
    if (editorDirty && !(await confirm("Discard your unsaved changes?"))) return;
    setSelected(null);
  }

  const unreviewed = pages.filter((p) => !p.reviewed).length;
  const selectionError = vaultSelectionError(selectedVaultFiles);

  return (
    <section ref={wikiSectionRef} tabIndex={-1} className="wiki-section editorial-wiki" aria-labelledby="wiki-title">
      <div className="section-head">
        <div>
          <p className="section-kicker">Reference desk</p>
          <h2>
            <BookOpen size={18} aria-hidden="true" /> <span id="wiki-title">Knowledge wiki</span>
          </h2>
        </div>
        <Button variant="outline" size="default"
          className={`secondary-button${busyAction === "compile" ? " is-busy" : ""}`}
          onClick={compile}
          disabled={wikiBusy || sourceCount === 0}
          aria-describedby={sourceCount === 0 ? "wiki-compile-help" : undefined}
        >
          {busyAction === "compile" ? (
            <Spinner className="spin" size={15} aria-hidden="true" />
          ) : (
            <RefreshCw size={15} aria-hidden="true" />
          )}
          {busyAction === "compile" ? "Compiling…" : "Compile sources"}
        </Button>
      </div>

      {sourceCount === 0 && (
        <p className="field-hint" id="wiki-compile-help">
          Add a source before compiling the wiki.
        </p>
      )}

      {(loadError || error) && (
        <Alert variant="error" role="alert"><AlertDescription>
          {loadError || error}
          {loadError && (
            <Button variant="ghost" size="default"
              className="quiet-button"
              type="button"
              onClick={() => void loadPages()}
              disabled={busyAction !== null}
            >
              {busyAction === "load" ? "Retrying…" : "Retry"}
            </Button>
          )}
        </AlertDescription></Alert>
      )}
      {conflictLoadError && (
        <Alert variant="error" role="alert"><AlertDescription>
          Vault changes could not be checked: {conflictLoadError}
          <Button variant="ghost" size="default" className="quiet-button" type="button" onClick={() => void loadVaultConflicts()} disabled={wikiBusy}>
            Retry
          </Button>
        </AlertDescription></Alert>
      )}
      {progress && (
        <Alert variant="info" role="status"><AlertDescription>
          <Spinner className="spin" size={15} aria-hidden="true" />
          {progress}
        </AlertDescription></Alert>
      )}
      {notice && (
        <Alert variant="info" role="status"><AlertDescription>
          <Check size={15} aria-hidden="true" />
          {notice}
        </AlertDescription></Alert>
      )}

      <Card render={<section />} className="vault-import-card" aria-labelledby="vault-import-title">
        <div className="vault-import-intro">
          <span className="vault-import-icon"><FolderOpen size={19} aria-hidden="true" /></span>
          <div>
            <h3 id="vault-import-title">Import from Obsidian</h3>
            <p>Bring back edits to exported Oron notes for review.</p>
          </div>
        </div>
        <div className="vault-import-controls">
          <Field>
            <FieldLabel htmlFor="vault-markdown-files">Choose exported note files</FieldLabel>
            <Input
              id="vault-markdown-files"
              ref={vaultInputRef}
              type="file"
              accept=".md,text/markdown"
              multiple
              disabled={wikiBusy}
              onChange={(event) => {
                const files = Array.from(event.target.files || []);
                setSelectedVaultFiles(files);
                setError(vaultSelectionError(files));
              }}
              aria-invalid={Boolean(selectionError)}
              aria-describedby="vault-import-help vault-selection-status"
            />
            <small id="vault-import-help" className="field-hint">Exported .md notes only · 50 files max · 25 KB each. Keep frontmatter intact.</small>
          </Field>
          <div className="vault-import-actions">
            <p id="vault-selection-status" className="vault-selection-status" role="status" aria-live="polite">
              {selectedVaultFiles.length === 0
                ? "No files selected."
                : `${selectedVaultFiles.length} ${selectedVaultFiles.length === 1 ? "file" : "files"} selected${selectionError ? ` — ${selectionError}` : "."}`}
            </p>
            <div className="button-row">
              <Button
                variant="outline"
                size="default"
                className="secondary-button"
                ref={importButtonRef}
                type="button"
                onClick={() => void importVaultFiles(selectedVaultFiles)}
                disabled={wikiBusy || selectedVaultFiles.length === 0 || Boolean(selectionError)}
              >
                {importingVault ? <Spinner className="spin" size={15} aria-hidden="true" /> : <Upload size={15} aria-hidden="true" />}
                {importingVault
                  ? "Checking revisions…"
                  : selectedVaultFiles.length === 0
                    ? "Import notes"
                    : `Import ${selectedVaultFiles.length} ${selectedVaultFiles.length === 1 ? "note" : "notes"}`}
              </Button>
              {selectedVaultFiles.length > 0 && (
                <Button
                  variant="ghost"
                  size="default"
                  className="vault-clear-button"
                  type="button"
                  onClick={() => {
                    setSelectedVaultFiles([]);
                    setError("");
                    if (vaultInputRef.current) {
                      vaultInputRef.current.value = "";
                      vaultInputRef.current.focus();
                    }
                  }}
                  disabled={wikiBusy}
                >
                  <X size={15} aria-hidden="true" /> Clear selection
                </Button>
              )}
            </div>
          </div>
        </div>
      </Card>
      {vaultConflicts.length > 0 && <section className="vault-conflicts" aria-labelledby="vault-conflicts-title">
        <div className="vault-conflicts-heading"><h3 id="vault-conflicts-title">Changes to resolve <span>{vaultConflicts.length}</span></h3><p>Review each external edit before deciding what Oron should keep.</p></div>
        {vaultConflicts.map((conflict) => <Card render={<article />} className="vault-conflict-card" key={conflict.id}>
          <div className="vault-conflict-summary"><div><h4>{conflict.incoming?.title || "External note edit"}</h4><p className="vault-conflict-path">{conflict.path}</p></div><p>{conflict.reason}</p></div>
          {conflict.incoming?.content && <details><summary><span>Review external edit</span><ChevronRight size={15} aria-hidden="true" /></summary><pre>{conflict.incoming.content}</pre></details>}
          <div className="button-row vault-conflict-actions">
            <Button variant="outline" size="default" className="secondary-button" disabled={wikiBusy || !conflict.pageId} aria-label={`Keep current note for ${conflict.incoming?.title || conflict.path}`} onClick={() => void resolveVaultConflict(conflict, "keep-current")}>
              {resolvingConflict?.id === conflict.id && resolvingConflict.decision === "keep-current" ? <Spinner className="spin" size={15} aria-hidden="true" /> : null}
              {resolvingConflict?.id === conflict.id && resolvingConflict.decision === "keep-current" ? "Keeping current…" : "Keep current note"}
            </Button>
            <Button variant="outline" size="default" className="secondary-button" disabled={wikiBusy || !conflict.pageId} aria-label={`Import external edit for review: ${conflict.incoming?.title || conflict.path}`} onClick={() => void resolveVaultConflict(conflict, "import-unreviewed")}>
              {resolvingConflict?.id === conflict.id && resolvingConflict.decision === "import-unreviewed" ? <Spinner className="spin" size={15} aria-hidden="true" /> : null}
              {resolvingConflict?.id === conflict.id && resolvingConflict.decision === "import-unreviewed" ? "Importing for review…" : "Import edit for review"}
            </Button>
            <Button variant="outline" size="default" className="secondary-button" disabled={wikiBusy || !conflict.pageId} aria-label={`Save external edit as a separate note: ${conflict.incoming?.title || conflict.path}`} onClick={() => void resolveVaultConflict(conflict, "copy")}>
              {resolvingConflict?.id === conflict.id && resolvingConflict.decision === "copy" ? <Spinner className="spin" size={15} aria-hidden="true" /> : null}
              {resolvingConflict?.id === conflict.id && resolvingConflict.decision === "copy" ? "Saving separate note…" : "Keep as separate note"}
            </Button>
          </div>
        </Card>)}
      </section>}

      {initialLoading ? (
        <div className="empty-panel" role="status" aria-live="polite">
          <Spinner className="empty-icon spin" aria-hidden="true" />
          <h2>Loading compiled notes</h2>
          <p>Your wiki is being checked.</p>
        </div>
      ) : !loadError && pages.length === 0 ? (
        <EmptyState page="memory" title="No compiled notes yet" text="Compiling reads your connected sources and writes linked notes you can review, edit and export." />
      ) : (
        <>
          <div className="wiki-list" aria-label="Compiled notes">
            {pages.map((p) => (
              <Button variant="ghost" size="default"
                className="wiki-row"
                key={p.id}
                ref={(node) => {
                  if (node) wikiRowRefs.current.set(p.id, node);
                  else wikiRowRefs.current.delete(p.id);
                }}
                aria-expanded={selected?.id === p.id}
                aria-controls={selected?.id === p.id ? "wiki-review-panel" : undefined}
                onClick={() => selectPage(p)}
                disabled={wikiBusy}
              >
                <span>
                  <strong>{p.title}</strong>
                  <small>
                    {p.sourceIds.length} source
                    {p.sourceIds.length === 1 ? "" : "s"}
                  </small>
                </span>
                <span className="row-actions">
                  <span
                    className={`badge ${p.reviewed ? "is-positive" : "is-pending"}`}
                  >
                    {p.reviewed ? "Reviewed" : "Needs review"}
                  </span>
                  <ChevronRight size={17} aria-hidden="true" />
                </span>
              </Button>
            ))}
          </div>
          <div className="button-row">
            <Button variant="outline" size="default"
              className={`secondary-button${busyAction === "export-folder" ? " is-busy" : ""}`}
              onClick={exportFolder}
              disabled={wikiBusy}
            >
              {busyAction === "export-folder" ? <Spinner className="spin" size={15} aria-hidden="true" /> : <FolderOpen size={15} aria-hidden="true" />} Save to Obsidian folder
            </Button>
            <Button variant="outline" size="default"
              className={`secondary-button${busyAction === "download" ? " is-busy" : ""}`}
              onClick={download}
              disabled={wikiBusy}
            >
              {busyAction === "download" ? <Spinner className="spin" size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />} Download Markdown
            </Button>
            {unreviewed > 0 && (
              <Badge variant="warning">
                {unreviewed} awaiting review
              </Badge>
            )}
          </div>
        </>
      )}

      {selected && (
        <Card render={<div />} id="wiki-review-panel" className="inset-form wiki-review-card" role="region" aria-labelledby="wiki-review-title">
          <div className="form-head">
            <h2 id="wiki-review-title">Review note</h2>
            <Button variant="ghost" size="icon"
              type="button"
              className="icon-button"
              onClick={closeEditor}
              aria-label="Close note"
              disabled={wikiBusy}
            >
              <X size={17} aria-hidden="true" />
            </Button>
          </div>
          <p className="field-hint" id="wiki-review-context">
            Review and edit this note before Oron uses it. It draws on {selected.sourceIds.length} source{selected.sourceIds.length === 1 ? "" : "s"}.
          </p>
          <Field>
<FieldLabel htmlFor="wiki-note-title">Title</FieldLabel>
<Input
              id="wiki-note-title"
              ref={titleInputRef}
              value={selected.title}
              onChange={(e) =>
                setSelected({
                  ...selected,
                  title: e.target.value,
                  reviewed: false,
                })
              }
            />
          </Field>
          <Field>
<FieldLabel htmlFor="wiki-note-content">Note</FieldLabel>
<Textarea
              id="wiki-note-content"
              rows={10}
              aria-describedby="wiki-review-context"
              value={selected.content}
              onChange={(e) =>
                setSelected({
                  ...selected,
                  content: e.target.value,
                  reviewed: false,
                })
              }
            />
          </Field>
          <div className="button-row">
            <Button variant="default" size="default"
              className={`primary-button${busyAction === "review" ? " is-busy" : ""}`}
              onClick={review}
              disabled={wikiBusy || !selected.title.trim() || !selected.content.trim()}
            >
              {busyAction === "review" ? (
                <Spinner className="spin" size={15} aria-hidden="true" />
              ) : (
                <Check size={15} aria-hidden="true" />
              )}
              Accept note
            </Button>
            <Button variant="ghost" size="default"
              className="danger-button"
              aria-label="Delete wiki note"
              onClick={() => remove(selected.id)}
              disabled={wikiBusy}
            >
              {busyAction === "delete" ? <Spinner className="spin" size={15} aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />} {busyAction === "delete" ? "Deleting…" : "Delete"}
            </Button>
          </div>
        </Card>
      )}
    </section>
  );
}
