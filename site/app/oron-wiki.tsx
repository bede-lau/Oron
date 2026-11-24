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
import ResearchPaper, { type PaperDraft, type PaperSaveResult } from "./oron-research-paper";
import { request } from "./oron-shared";

import { useCallback, useEffect, useRef, useState } from "react";
import { forgottenRecordIds, privateContextGeneration, publishPrivateContextForgotten, type PrivateContextForgotten } from "./oron-private-context";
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

async function api(path: string, method = "GET", body?: unknown, signal?: AbortSignal) {
  const response = await fetch("/api/wiki" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const data = (await response.json()) as {
    error?: string;
    pages?: Page[];
    files?: { path: string; content: string; baseHash?: string }[];
    imported?: string[];
    conflicts?: VaultConflict[];
    forgotten?: unknown;
  };
  if (!response.ok)
    throw new Error(data.error || "The wiki could not be updated.");
  return data;
}

type BusyAction =
  | "compile"
  | "review"
  | "paper"
  | "delete"
  | "export-folder"
  | "download"
  | "load"
  | "open"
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

type MemoryMutation = <T,>(action: () => Promise<T>) => Promise<T | undefined>;

export default function Wiki({
  sourceCount,
  mutationBusy = false,
  contextRevision = 0,
  onForget,
  withMemoryMutation,
}: {
  sourceCount?: number;
  mutationBusy?: boolean;
  contextRevision?: number;
  onForget?: (id: string, label: string) => Promise<boolean>;
  withMemoryMutation?: MemoryMutation;
}) {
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
  // Saved copy of a note opened by id because it is older than the listed notes.
  const [openedPage, setOpenedPage] = useState<Page | null>(null);
  const openedPageId = useRef<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const importReturnFocusRef = useRef<"button" | "picker" | null>(null);
  const editorWasOpen = useRef(false);
  const wikiSectionRef = useRef<HTMLElement>(null);
  const pageLoadSequence = useRef(0);
  const activePageRead = useRef<AbortController | null>(null);
  const activeConflictRead = useRef<AbortController | null>(null);
  const wikiBusy = busyAction !== null || importingVault || resolvingConflict !== null || mutationBusy;
  const runMemoryMutation: MemoryMutation = withMemoryMutation ?? (async <T,>(action: () => Promise<T>) => action());

  const beginPageMutation = () => {
    pageLoadSequence.current += 1;
    activePageRead.current?.abort();
    activePageRead.current = null;
    activeConflictRead.current?.abort();
    activeConflictRead.current = null;
    return pageLoadSequence.current;
  };

  const selectedPage = selected
    ? pages.find((page) => page.id === selected.id) ?? (openedPage?.id === selected.id ? openedPage : undefined)
    : null;
  const editorDirty = Boolean(
    selected &&
      selectedPage &&
      (selected.title !== selectedPage.title ||
        selected.content !== selectedPage.content),
  );

  const loadVaultConflicts = useCallback(async (expectedSequence = pageLoadSequence.current) => {
    activeConflictRead.current?.abort();
    const controller = new AbortController();
    activeConflictRead.current = controller;
    try {
      const data = await api("/conflicts", "GET", undefined, controller.signal);
      if (expectedSequence !== pageLoadSequence.current) return false;
      setVaultConflicts(data.conflicts || []);
      setConflictLoadError("");
      return true;
    } catch (failure) {
      if (controller.signal.aborted || expectedSequence !== pageLoadSequence.current) return false;
      setConflictLoadError(
        failure instanceof Error
          ? failure.message
          : "Vault conflicts could not be loaded.",
      );
      return false;
    } finally {
      if (activeConflictRead.current === controller) activeConflictRead.current = null;
    }
  }, []);

  const loadPages = useCallback(async () => {
    const sequence = ++pageLoadSequence.current;
    activePageRead.current?.abort();
    const controller = new AbortController();
    activePageRead.current = controller;
    setBusyAction("load");
    setInitialLoading(true);
    setLoadError("");
    try {
      const data = await api("", "GET", undefined, controller.signal);
      if (sequence !== pageLoadSequence.current) return false;
      const nextPages = data.pages || [];
      setPages(nextPages);
      setSelected((current) => current && !nextPages.some((page) => page.id === current.id) && openedPageId.current !== current.id ? null : current);
      await loadVaultConflicts(sequence);
      if (sequence !== pageLoadSequence.current) return false;
      return true;
    } catch (loadFailure) {
      if (controller.signal.aborted || sequence !== pageLoadSequence.current) return false;
      setLoadError(
        loadFailure instanceof Error
          ? loadFailure.message
          : "The wiki could not be loaded.",
      );
      return false;
    } finally {
      if (sequence === pageLoadSequence.current) {
        setInitialLoading(false);
        setBusyAction(null);
        activePageRead.current = null;
      }
    }
  }, [loadVaultConflicts]);

  useEffect(() => {
    const onPrivateContextForgotten = (event: Event) => {
      const detail = (event as CustomEvent<PrivateContextForgotten>).detail;
      if (!detail) return;
      pageLoadSequence.current += 1;
      activePageRead.current?.abort();
      activePageRead.current = null;
      activeConflictRead.current?.abort();
      activeConflictRead.current = null;
      setBusyAction(null);
      setInitialLoading(false);
      const deletedPages = detail.receipt ? forgottenRecordIds(detail, "wiki-page") : new Set<string>();
      setPages((current) => detail.receipt ? current.filter((page) => !deletedPages.has(page.id)) : []);
      setVaultConflicts([]);
      setConflictLoadError("");
      setSelected((current) => !detail.receipt || !current || !deletedPages.has(current.id) ? current : null);
      if (!detail.receipt) {
        setSelected(null);
        setLoadError("Private notes were removed. Reload the wiki to check the remaining notes.");
      }
    };
    window.addEventListener("oron:private-context-forgotten", onPrivateContextForgotten);
    return () => window.removeEventListener("oron:private-context-forgotten", onPrivateContextForgotten);
  }, []);

  useEffect(() => {
    if (contextRevision === 0) return;
    const timer = window.setTimeout(() => void loadPages(), 0);
    return () => window.clearTimeout(timer);
  }, [contextRevision, loadPages]);

  async function importVaultFiles(files: File[]) {
    if (!files.length || importingVault || busyAction || resolvingConflict) return;
    const invalidSelection = vaultSelectionError(files);
    if (invalidSelection) {
      setError(invalidSelection);
      return;
    }
    await runMemoryMutation(async () => {
      const sequence = beginPageMutation();
      importReturnFocusRef.current = document.activeElement === importButtonRef.current ? "button" : null;
      setImportingVault(true);
      setError("");
      setProgress("Checking note revisions and preserving conflicts…");
      try {
        const payload = await Promise.all(files.map(async (file) => {
          const name = vaultFilename(file);
          return { path: `pages/${name}`, content: await file.text() };
        }));
        const result = await api("/import", "POST", { files: payload });
        if (sequence !== pageLoadSequence.current) return;
        setSelectedVaultFiles([]);
        if (vaultInputRef.current) vaultInputRef.current.value = "";
        if (importReturnFocusRef.current) importReturnFocusRef.current = "picker";
        await loadPages();
        setNotice(`${(result.imported || []).length} note${result.imported?.length === 1 ? "" : "s"} imported for review. ${result.conflicts?.length || 0} conflict${result.conflicts?.length === 1 ? " was" : "s were"} preserved.`);
      } catch (e) {
        if (sequence === pageLoadSequence.current) setError(e instanceof Error ? e.message : "Vault notes could not be imported.");
      } finally {
        setProgress("");
        setImportingVault(false);
      }
    });
  }

  async function resolveVaultConflict(conflict: VaultConflict, decision: "keep-current" | "import-unreviewed" | "copy") {
    if (resolvingConflict || busyAction || importingVault || !conflict.pageId) return;
    await runMemoryMutation(async () => {
    const sequence = beginPageMutation();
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
      if (sequence !== pageLoadSequence.current) return;
      if (decision !== "keep-current") await loadPages();
      else await loadVaultConflicts();
      setNotice(decision === "keep-current" ? "Kept the current app note." : decision === "copy" ? "External text kept as a separate unreviewed note." : "External edit imported for review.");
    } catch (e) {
      if (sequence === pageLoadSequence.current) setError(e instanceof Error ? e.message : "The vault conflict could not be resolved.");
    } finally {
      setResolvingConflict(null);
      setProgress("");
    }
    });
  }

  useEffect(() => {
    const timer = window.setTimeout(() => void loadPages(), 0);
    return () => {
      window.clearTimeout(timer);
      pageLoadSequence.current += 1;
      activePageRead.current?.abort();
      activePageRead.current = null;
      activeConflictRead.current?.abort();
      activeConflictRead.current = null;
    };
  }, [loadPages]);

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
    await runMemoryMutation(async () => {
      const sequence = beginPageMutation();
      setBusyAction("compile");
      setError("");
      setProgress("Compiling connected sources into reviewable notes…");
      try {
        const d = await api("/compile", "POST", {});
        if (sequence !== pageLoadSequence.current) return;
        setPages(d.pages || []);
        setNotice("New notes are ready for review.");
      } catch (e) {
        if (sequence === pageLoadSequence.current) setError((e as Error).message);
      } finally {
        setProgress("");
        if (sequence === pageLoadSequence.current) setBusyAction(null);
      }
    });
  }

  async function review() {
    if (!selected || wikiBusy) return;
    const submitted = selected;
    await runMemoryMutation(async () => {
      const sequence = beginPageMutation();
      setBusyAction("review");
      setError("");
      setProgress("Saving your reviewed note…");
      try {
        const d = await api("/" + submitted.id, "POST", { ...submitted, reviewed: true });
        if (sequence !== pageLoadSequence.current) return;
        setPages(d.pages || []);
        setSelected((current) => current?.id === submitted.id && current.title === submitted.title && current.content === submitted.content ? null : current);
        if (selected?.id === submitted.id) editorReturnFocusId.current = submitted.id;
        setNotice("Note accepted. Oron can now use it.");
      } catch (e) {
        if (sequence === pageLoadSequence.current) setError((e as Error).message);
      } finally {
        setProgress("");
        if (sequence === pageLoadSequence.current) setBusyAction(null);
      }
    });
  }

  async function savePaper(draft: PaperDraft) {
    if (wikiBusy) return;
    return runMemoryMutation(async () => {
      const sequence = beginPageMutation();
      setBusyAction("paper");
      setError("");
      try {
        const result = await request<PaperSaveResult & { pages: Page[] }>("/api/wiki/papers", {
          method: "POST", body: JSON.stringify(draft),
        });
        if (sequence !== pageLoadSequence.current) return;
        setPages(result.pages);
        if (result.status === "created") setNotice("Paper saved to your wiki.");
        return result;
      } finally {
        if (sequence === pageLoadSequence.current) setBusyAction(null);
      }
    });
  }

  async function remove(id: string, label: string) {
    if (wikiBusy) return;
    setBusyAction("delete");
    setError("");
    setProgress("Deleting note…");
    const originalIndex = pages.findIndex((page) => page.id === id);
    try {
      if (onForget) {
        const removed = await onForget(id, label);
        if (!removed) return;
        setPages((current) => current.filter((page) => page.id !== id));
        setSelected((current) => current?.id === id ? null : current);
        setNotice("Compiled note deleted.");
        await runMemoryMutation(async () => {
          const sequence = beginPageMutation();
          try {
            const refreshed = await api("");
            if (sequence !== pageLoadSequence.current) return;
            const nextPages = refreshed.pages || [];
            setPages(nextPages);
            setSelected((current) => current && !nextPages.some((page) => page.id === current.id) && openedPageId.current !== current.id ? null : current);
            const nextPage = nextPages.length ? nextPages[Math.min(Math.max(originalIndex, 0), nextPages.length - 1)] : undefined;
            editorReturnFocusId.current = nextPage?.id || null;
            await loadVaultConflicts(sequence);
          } catch {
            if (sequence !== pageLoadSequence.current) return;
            setPages((current) => current.filter((page) => page.id !== id));
            setSelected((current) => current?.id === id ? null : current);
            setLoadError("The note was deleted, but the remaining notes could not be refreshed.");
          }
        });
        return;
      }
      if (!(await confirm("Delete this compiled note?"))) return;
      await runMemoryMutation(async () => {
        const sequence = beginPageMutation();
        const d = await api("/" + id, "DELETE");
        const forgotten = publishPrivateContextForgotten("wiki-page", id, d);
        if (sequence !== pageLoadSequence.current) return;
        const deletedPageIds = forgotten.receipt ? forgottenRecordIds(forgotten, "wiki-page") : new Set([id]);
        const remainingPages = (d.pages || []).filter((page) => !deletedPageIds.has(page.id));
        setPages(remainingPages);
        setSelected((current) => current?.id === id ? null : current);
        const nextPage = remainingPages.length ? remainingPages[Math.min(Math.max(originalIndex, 0), remainingPages.length - 1)] : undefined;
        editorReturnFocusId.current = nextPage?.id || null;
        setNotice("Compiled note deleted.");
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress("");
      setBusyAction(null);
    }
  }

  async function exportFolder() {
    if (wikiBusy) return;
    const contextGeneration = privateContextGeneration();
    const assertContextCurrent = () => {
      if (contextGeneration !== privateContextGeneration()) throw new Error("Export canceled because private context changed. Start a new export to use current notes.");
    };
    let cleanupStaleExport: (() => Promise<void>) | null = null;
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
      assertContextCurrent();
      setProgress("Saving linked Markdown notes to your folder…");
      const d = await api("/vault");
      assertContextCurrent();
      const folderName = "Oron-" + new Date().toISOString().replace(/[:.]/g, "-") + "-" + crypto.randomUUID().slice(0, 8);
      const folder = await handle.getDirectoryHandle(
        folderName,
        { create: true },
      );
      let activeWritable: FileSystemWritableFileStream | null = null;
      cleanupStaleExport = async () => {
        try { await activeWritable?.abort(); } catch { /* A closed or failed writer needs no further cleanup. */ }
        try { await handle.removeEntry(folderName, { recursive: true }); } catch { /* The browser may not support removing the newly created folder. */ }
      };
      assertContextCurrent();
      for (const file of d.files || []) {
        assertContextCurrent();
        const parts = file.path.split("/");
        let directory = folder;
        for (const part of parts.slice(0, -1)) {
          directory = await directory.getDirectoryHandle(part, { create: true });
          assertContextCurrent();
        }
        const entry = await directory.getFileHandle(parts[parts.length - 1], {
          create: true,
        });
        assertContextCurrent();
        activeWritable = await entry.createWritable();
        try {
          assertContextCurrent();
          await activeWritable.write(file.content);
          await activeWritable.close();
          activeWritable = null;
          assertContextCurrent();
        } catch (failure) {
          throw failure;
        }
      }
      assertContextCurrent();
      setNotice(
        "Linked Markdown notes saved in a new Oron folder. Existing notes were preserved.",
      );
    } catch (e) {
      if (contextGeneration !== privateContextGeneration()) {
        await cleanupStaleExport?.();
        setError("Export canceled because private context changed. Start a new export to use current notes.");
      } else if ((e as Error).name !== "AbortError") setError((e as Error).message);
    } finally {
      setProgress("");
      setBusyAction(null);
    }
  }

  async function download() {
    if (wikiBusy) return;
    const contextGeneration = privateContextGeneration();
    setBusyAction("download");
    setError("");
    setProgress("Preparing your Markdown download…");
    try {
      const d = await api("/vault");
      if (contextGeneration !== privateContextGeneration()) throw new Error("Download canceled because private context changed. Start a new download to use current notes.");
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

  /** Opens a note in the editor by id; a note older than the listed notes is read on its own. Throws a message the caller can show next to a retry. */
  async function openPage(id: string) {
    const listed = pages.find((page) => page.id === id);
    if (listed) return selectPage(listed);
    if (wikiBusy || selected?.id === id) return;
    if (editorDirty && !(await confirm("Discard your unsaved changes and open another note?"))) return;
    const sequence = pageLoadSequence.current;
    setBusyAction("open");
    try {
      const { page } = await request<{ page: Page }>(`/api/wiki/page/${encodeURIComponent(id)}`);
      if (sequence !== pageLoadSequence.current) return;
      openedPageId.current = page.id;
      setOpenedPage(page);
      editorReturnFocusId.current = null;
      setSelected(page);
    } finally {
      if (sequence === pageLoadSequence.current) setBusyAction(null);
    }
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

      <ResearchPaper
        disabled={wikiBusy}
        pages={pages}
        onSave={savePaper}
        onOpen={openPage}
      />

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
              onClick={() => remove(selected.id, selected.title)}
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
