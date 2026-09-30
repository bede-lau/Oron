"use client";

import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronRight,
  Download,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  Trash2,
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
    files?: { path: string; content: string }[];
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

export default function Wiki({ sourceCount }: { sourceCount?: number }) {
  const [pages, setPages] = useState<Page[]>([]);
  const [busyAction, setBusyAction] = useState<BusyAction>("load");
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [progress, setProgress] = useState("");
  const [selected, setSelected] = useState<Page | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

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

  useEffect(() => {
    void loadPages();
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (selected) titleInputRef.current?.focus();
  }, [selected?.id]);

  async function compile() {
    if (busyAction || sourceCount === 0) return;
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
    if (!selected || busyAction) return;
    setBusyAction("review");
    setError("");
    setProgress("Saving your reviewed note…");
    try {
      const d = await api("/" + selected.id, "POST", {
        ...selected,
        reviewed: true,
      });
      setPages(d.pages || []);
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
    if (busyAction) return;
    if (!window.confirm("Delete this compiled note?")) return;
    setBusyAction("delete");
    setError("");
    setProgress("Deleting note…");
    try {
      const d = await api("/" + id, "DELETE");
      setPages(d.pages || []);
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
    if (busyAction) return;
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
      const d = await api("/export");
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
    if (busyAction) return;
    setBusyAction("download");
    setError("");
    setProgress("Preparing your Markdown download…");
    try {
      const d = await api("/export");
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

  function selectPage(page: Page) {
    if (busyAction || selected?.id === page.id) return;
    if (
      editorDirty &&
      !window.confirm("Discard your unsaved changes and open another note?")
    )
      return;
    setSelected(page);
  }

  function closeEditor() {
    if (busyAction) return;
    if (editorDirty && !window.confirm("Discard your unsaved changes?")) return;
    setSelected(null);
  }

  const unreviewed = pages.filter((p) => !p.reviewed).length;

  return (
    <section className="wiki-section editorial-wiki" aria-labelledby="wiki-title">
      <div className="section-head">
        <div>
          <p className="section-kicker">Reference desk</p>
          <h2>
            <BookOpen size={18} aria-hidden="true" /> <span id="wiki-title">Knowledge wiki</span>
          </h2>
          <p>
            Compile your sources into linked notes. New notes stay unused until
            you review them.
          </p>
        </div>
        <button
          className={`secondary-button${busyAction === "compile" ? " is-busy" : ""}`}
          onClick={compile}
          disabled={busyAction !== null || sourceCount === 0}
          aria-describedby={sourceCount === 0 ? "wiki-compile-help" : undefined}
        >
          {busyAction === "compile" ? (
            <LoaderCircle className="spin" size={15} aria-hidden="true" />
          ) : (
            <RefreshCw size={15} aria-hidden="true" />
          )}
          {busyAction === "compile" ? "Compiling…" : "Compile sources"}
        </button>
      </div>

      {sourceCount === 0 && (
        <p className="field-hint" id="wiki-compile-help">
          Add a source before compiling the wiki.
        </p>
      )}

      {(loadError || error) && (
        <p className="inline-alert is-error" role="alert">
          {loadError || error}
          {loadError && (
            <button
              className="quiet-button"
              type="button"
              onClick={() => void loadPages()}
              disabled={busyAction !== null}
            >
              {busyAction === "load" ? "Retrying…" : "Retry"}
            </button>
          )}
        </p>
      )}
      {progress && (
        <p className="inline-alert is-notice" role="status" aria-live="polite">
          <LoaderCircle className="spin" size={15} aria-hidden="true" />
          {progress}
        </p>
      )}
      {notice && (
        <p className="inline-alert is-notice" role="status">
          <Check size={15} aria-hidden="true" />
          {notice}
        </p>
      )}

      {initialLoading ? (
        <div className="empty-panel" role="status" aria-live="polite">
          <LoaderCircle className="empty-icon spin" aria-hidden="true" />
          <h2>Loading compiled notes</h2>
          <p>Your wiki is being checked.</p>
        </div>
      ) : !loadError && pages.length === 0 ? (
        <div className="empty-panel">
          <BookOpen className="empty-icon" aria-hidden="true" />
          <h2>No compiled notes yet</h2>
          <p>
            Compiling reads your connected sources and writes linked notes you
            can review, edit and export.
          </p>
        </div>
      ) : (
        <>
          <div className="wiki-list" aria-label="Compiled notes">
            {pages.map((p) => (
              <button
                className="wiki-row"
                key={p.id}
                aria-pressed={selected?.id === p.id}
                onClick={() => selectPage(p)}
                disabled={busyAction !== null}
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
              </button>
            ))}
          </div>
          <div className="button-row">
            <button
              className={`secondary-button${busyAction === "export-folder" ? " is-busy" : ""}`}
              onClick={exportFolder}
              disabled={busyAction !== null}
            >
              {busyAction === "export-folder" ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <FolderOpen size={15} aria-hidden="true" />} Save to Obsidian folder
            </button>
            <button
              className={`secondary-button${busyAction === "download" ? " is-busy" : ""}`}
              onClick={download}
              disabled={busyAction !== null}
            >
              {busyAction === "download" ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Download size={15} aria-hidden="true" />} Download Markdown
            </button>
            {unreviewed > 0 && (
              <span className="badge is-pending">
                {unreviewed} awaiting review
              </span>
            )}
          </div>
        </>
      )}

      {selected && (
        <div className="inset-form wiki-review-card" role="region" aria-labelledby="wiki-review-title">
          <div className="form-head">
            <h2 id="wiki-review-title">Review note</h2>
            <button
              type="button"
              className="icon-button"
              onClick={closeEditor}
              aria-label="Close note"
              disabled={busyAction !== null}
            >
              <X size={17} aria-hidden="true" />
            </button>
          </div>
          <p className="field-hint" id="wiki-review-context">
            Review and edit this note before Oron uses it. It draws on {selected.sourceIds.length} source{selected.sourceIds.length === 1 ? "" : "s"}.
          </p>
          <label htmlFor="wiki-note-title">
            Title
            <input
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
          </label>
          <label htmlFor="wiki-note-content">
            Note
            <textarea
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
          </label>
          <div className="button-row">
            <button
              className={`primary-button${busyAction === "review" ? " is-busy" : ""}`}
              onClick={review}
              disabled={busyAction !== null || !selected.title.trim() || !selected.content.trim()}
            >
              {busyAction === "review" ? (
                <LoaderCircle className="spin" size={15} aria-hidden="true" />
              ) : (
                <Check size={15} aria-hidden="true" />
              )}
              Accept note
            </button>
            <button
              className="danger-button"
              aria-label="Delete wiki note"
              onClick={() => remove(selected.id)}
              disabled={busyAction !== null}
            >
              {busyAction === "delete" ? <LoaderCircle className="spin" size={15} aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />} {busyAction === "delete" ? "Deleting…" : "Delete"}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
