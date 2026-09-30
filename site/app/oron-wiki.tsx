"use client";

import { useEffect, useState } from "react";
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

export default function Wiki() {
  const [pages, setPages] = useState<Page[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState<Page | null>(null);

  useEffect(() => {
    void api("")
      .then((d) => setPages(d.pages || []))
      .catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  async function compile() {
    setBusy(true);
    setError("");
    try {
      const d = await api("/compile", "POST", {});
      setPages(d.pages || []);
      setNotice("New notes are ready for review.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function review() {
    if (!selected) return;
    setBusy(true);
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
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!window.confirm("Delete this compiled note?")) return;
    try {
      const d = await api("/" + id, "DELETE");
      setPages(d.pages || []);
      setSelected(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function exportFolder() {
    setError("");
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
    }
  }

  async function download() {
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
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const unreviewed = pages.filter((p) => !p.reviewed).length;

  return (
    <section className="wiki-section">
      <div className="section-head">
        <div>
          <h2>
            <BookOpen size={18} aria-hidden="true" /> Knowledge wiki
          </h2>
          <p>
            Compile your sources into linked notes. New notes stay unused until
            you review them.
          </p>
        </div>
        <button
          className={`secondary-button${busy ? " is-busy" : ""}`}
          onClick={compile}
          disabled={busy}
        >
          {busy ? (
            <LoaderCircle className="spin" size={15} aria-hidden="true" />
          ) : (
            <RefreshCw size={15} aria-hidden="true" />
          )}
          {busy ? "Working…" : "Compile sources"}
        </button>
      </div>

      {error && (
        <p className="inline-alert is-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="inline-alert is-notice" role="status">
          <Check size={15} aria-hidden="true" />
          {notice}
        </p>
      )}

      {pages.length === 0 ? (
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
          <div className="wiki-list">
            {pages.map((p) => (
              <button
                className="wiki-row"
                key={p.id}
                aria-pressed={selected?.id === p.id}
                onClick={() => setSelected(p)}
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
            <button className="secondary-button" onClick={exportFolder}>
              <FolderOpen size={15} aria-hidden="true" /> Save to Obsidian
              folder
            </button>
            <button className="secondary-button" onClick={download}>
              <Download size={15} aria-hidden="true" /> Download Markdown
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
        <div className="inset-form">
          <div className="form-head">
            <h2>Review note</h2>
            <button
              type="button"
              className="icon-button"
              onClick={() => setSelected(null)}
              aria-label="Close note"
            >
              <X size={17} aria-hidden="true" />
            </button>
          </div>
          <label>
            Title
            <input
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
          <label>
            Note
            <textarea
              rows={10}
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
              className={`primary-button${busy ? " is-busy" : ""}`}
              onClick={review}
              disabled={busy}
            >
              {busy ? (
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
            >
              <Trash2 size={15} aria-hidden="true" /> Delete
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
