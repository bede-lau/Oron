"use client";

import { useEffect, useRef, useState, type FormEvent, type RefObject } from "react";
import { Check, CircleAlert, CircleDashed, Copy, LoaderCircle } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { PaperDraft, PaperSaveResult } from "./oron-research-paper";
import { request } from "./oron-shared";

type Preview = {
  entries: { id: string; url: string; title: string; duplicates: number; existingId: string | null }[];
  invalid: { text: string; reason: string }[];
  overLimit: number;
  ignoredLines: number;
};
type Status = "ready" | "saving" | "saved" | "existing" | "failed";
type Row = {
  id: string; url: string; title: string; notes: string; duplicates: number;
  selected: boolean; status: Status; noteId: string; message: string; authors: string; titleEdited: boolean;
};
const statusLabel: Record<Status, string> = {
  ready: "Not saved", saving: "Saving…", saved: "Saved", existing: "Already in your wiki", failed: "Not saved, try again",
};
const statusIcon = { ready: CircleDashed, saving: LoaderCircle, saved: Check, existing: Copy, failed: CircleAlert };
const pending = (row: Row) => row.status === "ready" || row.status === "failed";
const textLimit = 20000;
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export default function ResearchPaperBatch({ open, disabled, onSave, onOpen }: {
  open: boolean;
  disabled: boolean;
  onSave: (draft: PaperDraft) => Promise<PaperSaveResult | undefined>;
  onOpen: (id: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [issues, setIssues] = useState<Omit<Preview, "entries"> | null>(null);
  const [action, setAction] = useState<"preview" | "save" | null>(null);
  const [lookupId, setLookupId] = useState("");
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const [openFailure, setOpenFailure] = useState({ id: "", message: "" });
  const operation = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const queueRef = useRef<HTMLHeadingElement>(null);
  const summaryRef = useRef<HTMLParagraphElement>(null);
  const focusAfter = useRef<RefObject<HTMLElement | null> | null>(null);
  const busy = disabled || action !== null || lookupId !== "";
  const selected = rows.filter(row => row.selected && pending(row));
  const selectable = rows.filter(pending);
  const over = text.length - textLimit;

  useEffect(() => { if (open) textRef.current?.focus(); }, [open]);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (action || !focusAfter.current) return;
    focusAfter.current.current?.focus();
    focusAfter.current = null;
  }, [action, rows, summary]);

  const patch = (id: string, change: Partial<Row>) => setRows(current => current.map(row => row.id === id ? { ...row, ...change } : row));

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || operation.current || !text.trim() || over > 0) return;
    operation.current = true;
    setAction("preview");
    setError("");
    setSummary("");
    try {
      const result = await request<Preview>("/api/wiki/papers/preview", { method: "POST", body: JSON.stringify({ text }) });
      setIssues({ invalid: result.invalid, overLimit: result.overLimit, ignoredLines: result.ignoredLines });
      setRows(current => {
        const known = new Set(current.map(row => row.id));
        const labels = new Map(result.entries.map(entry => [entry.id, entry.title]));
        // A paper already in the list keeps its link and anything the reviewer typed; it only gains a label it never had.
        return [...current.map(row => pending(row) && !row.title && !row.titleEdited && labels.get(row.id) ? { ...row, title: labels.get(row.id)! } : row), ...result.entries.filter(entry => !known.has(entry.id)).map(entry => ({
          id: entry.id, url: entry.url, title: entry.title, notes: "", duplicates: entry.duplicates,
          selected: !entry.existingId, status: entry.existingId ? "existing" as const : "ready" as const,
          noteId: entry.existingId ?? "", message: "", authors: "", titleEdited: false,
        }))];
      });
      if (result.entries.length) focusAfter.current = queueRef;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not read these links. Try again.");
    } finally {
      setAction(null);
      operation.current = false;
    }
  }

  async function lookUp(row: Row) {
    if (busy || operation.current) return;
    operation.current = true;
    setLookupId(row.id);
    patch(row.id, { message: "" });
    const controller = new AbortController();
    abort.current = controller;
    try {
      const result = await request<{ paper: { title: string; authors: string[] } }>("/api/wiki/papers/lookup", {
        method: "POST", body: JSON.stringify({ url: row.url }), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setRows(current => current.map(item => item.id === row.id ? { ...item, title: item.title || result.paper.title, authors: result.paper.authors.join("; ") } : item));
    } catch (failure) {
      if (!controller.signal.aborted) patch(row.id, { message: failure instanceof Error ? failure.message : "Could not load the paper title." });
    } finally {
      if (!controller.signal.aborted) setLookupId("");
      abort.current = null;
      operation.current = false;
    }
  }

  async function openNote(row: Row) {
    setOpenFailure({ id: "", message: "" });
    try { await onOpen(row.noteId); }
    catch (failure) { setOpenFailure({ id: row.id, message: `${failure instanceof Error ? failure.message : "Could not open this note."} Your list is unchanged; try again.` }); }
  }

  async function saveSelected() {
    if (busy || operation.current || !selected.length) return;
    operation.current = true;
    setAction("save");
    setError("");
    setSummary("");
    const tally = { saved: 0, existing: 0, failed: 0 };
    try {
      for (const row of selected) {
        patch(row.id, { status: "saving", message: "" });
        try {
          const result = await onSave({ url: row.url, title: row.title, notes: row.notes, relatedPageId: "" });
          if (!result) {
            tally.failed += 1;
            patch(row.id, { status: "failed", message: "Oron was busy with another change. Try again." });
          } else if (result.status === "created") {
            tally.saved += 1;
            patch(row.id, { status: "saved", selected: false, noteId: result.id });
          } else {
            tally.existing += 1;
            patch(row.id, { status: "existing", selected: false, noteId: result.id, message: row.notes ? "Nothing was overwritten. Your notes are kept below to copy." : "Nothing was overwritten." });
          }
        } catch (failure) {
          tally.failed += 1;
          patch(row.id, { status: "failed", message: failure instanceof Error ? failure.message : "Could not save this paper. Try again." });
        }
      }
    } finally {
      setSummary([
        tally.saved ? `${tally.saved} saved` : "",
        tally.existing ? `${tally.existing} already in your wiki` : "",
        tally.failed ? `${tally.failed} not saved and still selected for retry` : "",
      ].filter(Boolean).join(", "));
      setAction(null);
      operation.current = false;
      focusAfter.current = summaryRef;
    }
  }

  return <div id="paper-batch" className="vault-import-controls" hidden={!open}>
    <form className="vault-import-controls" onSubmit={preview}>
      <Field>
        <FieldLabel htmlFor="paper-batch-links">arXiv links from bookmarks or notes</FieldLabel>
        <Textarea id="paper-batch-links" ref={textRef} rows={4} disabled={busy} aria-invalid={over > 0 || undefined} aria-describedby="paper-batch-hint" placeholder={"https://arxiv.org/abs/…\nhttps://arxiv.org/pdf/…"} value={text} onChange={event => { setText(event.target.value); setError(""); }} />
        <p id="paper-batch-hint" className="field-hint">Up to 25 papers and 20,000 characters at a time. Nothing is saved until you choose.</p>
      </Field>
      {over > 0 && <Alert variant="error" role="alert"><AlertDescription>This text is {count(over, "character")} over the 20,000 limit. Nothing was cut. Remove some lines to preview, then paste the rest afterwards.</AlertDescription></Alert>}
      <div className="button-row"><Button type="submit" variant="outline" className="secondary-button" disabled={busy || !text.trim() || over > 0}>{action === "preview" ? "Reading…" : rows.length ? "Add to list" : "Preview papers"}</Button></div>
    </form>
    {error && <Alert variant="error" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
    {issues && (issues.invalid.length > 0 || issues.overLimit > 0 || issues.ignoredLines > 0) && <Alert variant="warning" role="status"><AlertDescription>
      {issues.invalid.length > 0 && <>
        <span>{count(issues.invalid.length, "link")} left out:</span>
        <ul className="paper-batch-invalid">{issues.invalid.map((item, index) => <li key={index}><code>{item.text}</code> {item.reason}</li>)}</ul>
      </>}
      {issues.overLimit > 0 && <span>{count(issues.overLimit, "link")} over the limit left out. Save this list, then paste the rest.</span>}
      {issues.ignoredLines > 0 && <span>{count(issues.ignoredLines, "line")} without a link ignored.</span>}
    </AlertDescription></Alert>}
    {issues && rows.length === 0 && <p role="status">No arXiv papers found.</p>}
    {rows.length > 0 && <section className="paper-batch" aria-labelledby="paper-batch-title">
      <div className="paper-batch-heading">
        <h4 id="paper-batch-title" ref={queueRef} tabIndex={-1}>Papers to review <span>{rows.length}</span></h4>
        <div className="button-row">
          <Button type="button" variant="ghost" className="quiet-button" disabled={busy || selected.length === selectable.length} onClick={() => setRows(current => current.map(row => pending(row) ? { ...row, selected: true } : row))}>Select all</Button>
          <Button type="button" variant="ghost" className="quiet-button" disabled={busy || !selected.length} onClick={() => setRows(current => current.map(row => ({ ...row, selected: false })))}>Select none</Button>
          <Button type="button" variant="ghost" className="quiet-button" disabled={busy} onClick={() => { setRows([]); setIssues(null); setSummary(""); textRef.current?.focus(); }}>Clear list</Button>
        </div>
      </div>
      <ul className="paper-batch-list">{rows.map(row => {
        const Icon = statusIcon[row.status], editable = pending(row), label = row.title || `arXiv:${row.id}`;
        return <li key={row.id} className="paper-batch-row" data-status={row.status}>
          <div className="paper-batch-row-head">
            <label><Checkbox checked={row.selected} disabled={busy || !editable} onCheckedChange={checked => patch(row.id, { selected: checked === true })} aria-label={`Save ${label}`} /> <span>{label}</span></label>
            <span className="paper-batch-status"><Icon size={14} aria-hidden="true" />{statusLabel[row.status]}</span>
          </div>
          <p><a className="underline" href={row.url} target="_blank" rel="noreferrer">{row.url}</a>{row.duplicates > 0 && ` · ${count(row.duplicates, "repeat")} merged`}{row.authors && ` · ${row.authors}`}</p>
          {editable && <>
            <Field>
              <FieldLabel htmlFor={`paper-batch-title-${row.id}`}>Paper title (optional)</FieldLabel>
              <Input nativeInput id={`paper-batch-title-${row.id}`} maxLength={160} disabled={busy} value={row.title} onChange={event => patch(row.id, { title: event.target.value, titleEdited: true })} />
            </Field>
            <Field>
              <FieldLabel htmlFor={`paper-batch-notes-${row.id}`}>Reading notes (optional)</FieldLabel>
              <Textarea id={`paper-batch-notes-${row.id}`} rows={2} maxLength={18000} disabled={busy} value={row.notes} onChange={event => patch(row.id, { notes: event.target.value })} />
            </Field>
          </>}
          {row.status === "existing" && row.notes && <Field>
            <FieldLabel htmlFor={`paper-batch-notes-${row.id}`}>Unsaved reading notes</FieldLabel>
            <Textarea id={`paper-batch-notes-${row.id}`} rows={2} readOnly value={row.notes} />
          </Field>}
          {row.message && <p className="paper-batch-message" role={row.status === "failed" ? "alert" : "status"}>{row.message}</p>}
          {openFailure.id === row.id && <p className="paper-batch-message" role="alert">{openFailure.message}</p>}
          <div className="button-row">
            {editable && <Button type="button" variant="ghost" className="quiet-button" disabled={busy} onClick={() => void lookUp(row)}>{lookupId === row.id ? "Loading…" : "Look up title"}</Button>}
            {row.noteId && <Button type="button" variant="ghost" className="quiet-button" disabled={busy} onClick={() => void openNote(row)}>Open note</Button>}
            <Button type="button" variant="ghost" className="quiet-button" disabled={busy} aria-label={`Remove ${label} from the list`} onClick={() => setRows(current => current.filter(item => item.id !== row.id))}>Remove</Button>
          </div>
        </li>;
      })}</ul>
      <p ref={summaryRef} tabIndex={-1} role="status" className="paper-batch-summary">{summary}</p>
      <div className="button-row"><Button type="button" variant="default" className="primary-button" disabled={busy || !selected.length} onClick={() => void saveSelected()}>{action === "save" ? "Saving…" : `Save ${selected.length} as reviewed ${selected.length === 1 ? "note" : "notes"}`}</Button></div>
    </section>}
  </div>;
}
