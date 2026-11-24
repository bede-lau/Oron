"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { BookOpen } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import ResearchPaperBatch from "./oron-research-paper-batch";
import { request } from "./oron-shared";

export type PaperDraft = { url: string; title: string; notes: string; relatedPageId: string };
export type PaperSaveResult = { id: string; status: "created" | "existing" };
type Lookup = { url: string; title: string; authors: string[] };
type WikiNote = { id: string; title: string; reviewed: boolean };
const emptyDraft: PaperDraft = { url: "", title: "", notes: "", relatedPageId: "" };

export default function ResearchPaper({ disabled, pages, onSave, onOpen }: {
  disabled: boolean;
  pages: WikiNote[];
  onSave: (draft: PaperDraft) => Promise<PaperSaveResult | undefined>;
  onOpen: (id: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [draft, setDraft] = useState(emptyDraft);
  const [paper, setPaper] = useState<Lookup | null>(null);
  const [pending, setPending] = useState<"lookup" | "save" | null>(null);
  const [error, setError] = useState("");
  const [existingId, setExistingId] = useState("");
  const [openError, setOpenError] = useState("");
  const operation = useRef(false);
  const lookup = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const focusToggle = useRef(false);
  const busy = disabled || pending !== null;
  const relatedPages = pages.filter(page => page.reviewed);

  useEffect(() => {
    if (open) inputRef.current?.focus();
    else if (focusToggle.current) {
      focusToggle.current = false;
      toggleRef.current?.focus();
    }
  }, [open]);
  useEffect(() => () => lookup.current?.abort(), []);

  function toggle() {
    if (busy) return;
    if (open) focusToggle.current = true;
    setOpen(!open);
  }

  function update(field: keyof PaperDraft, value: string) {
    setError("");
    setExistingId("");
    if (field === "url") {
      setPaper(null);
      setDraft(current => ({ ...current, url: value, title: current.title === paper?.title ? "" : current.title }));
    } else {
      setDraft(current => ({ ...current, [field]: value }));
    }
  }

  async function lookUpTitle() {
    if (busy || operation.current || !draft.url.trim()) return;
    operation.current = true;
    setPending("lookup");
    setError("");
    const controller = new AbortController();
    lookup.current = controller;
    try {
      const result = await request<{ paper: Lookup }>("/api/wiki/papers/lookup", {
        method: "POST", body: JSON.stringify({ url: draft.url }), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setPaper(result.paper);
      setDraft(current => ({ ...current, title: current.title || result.paper.title }));
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not load the paper title.");
    } finally {
      if (!controller.signal.aborted) setPending(null);
      lookup.current = null;
      operation.current = false;
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || operation.current || !draft.url.trim()) return;
    operation.current = true;
    setPending("save");
    setError("");
    setExistingId("");
    try {
      const result = await onSave(draft);
      if (!result) return;
      if (result.status === "existing") {
        setExistingId(result.id); setOpenError("");
      } else {
        setDraft(emptyDraft);
        setPaper(null);
        focusToggle.current = true;
        setOpen(false);
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save this paper. Try again.");
    } finally {
      setPending(null);
      operation.current = false;
    }
  }

  return <Card render={<section />} className="vault-import-card" aria-labelledby="research-paper-title">
    <div className="vault-import-intro">
      <span className="vault-import-icon"><BookOpen size={19} aria-hidden="true" /></span>
      <div><h3 id="research-paper-title">Research papers</h3><p>Save arXiv citations and reading notes to your wiki for Obsidian export.</p></div>
    </div>
    <div className="vault-import-controls">
      <div className="button-row"><Button ref={toggleRef} type="button" variant="outline" className="secondary-button" disabled={busy} aria-expanded={open} aria-controls={open ? "research-paper-form" : undefined} onClick={toggle}>{open ? "Hide capture form" : "Capture paper"}</Button><Button type="button" variant="outline" className="secondary-button" disabled={busy} aria-expanded={batchOpen} aria-controls="paper-batch" onClick={() => setBatchOpen(!batchOpen)}>{batchOpen ? "Hide bookmark links" : "Paste bookmark links"}</Button></div>
      {open && <form id="research-paper-form" className="vault-import-controls" onSubmit={save}>
        <Field>
          <FieldLabel htmlFor="paper-url">arXiv paper URL</FieldLabel>
          <Input nativeInput ref={inputRef} id="paper-url" type="url" required maxLength={2048} disabled={busy} placeholder="https://arxiv.org/abs/…" value={draft.url} onChange={event => update("url", event.target.value)} />
        </Field>
        <div className="button-row"><Button type="button" variant="outline" className="secondary-button" onClick={() => void lookUpTitle()} disabled={busy || !draft.url.trim()}>{pending === "lookup" ? "Loading…" : "Look up title"}</Button></div>
        {paper && <p role="status">Found <a className="underline" href={paper.url} target="_blank" rel="noreferrer">{paper.title}</a>{paper.authors.length ? ` by ${paper.authors.join("; ")}` : ""}.</p>}
        <Field>
          <FieldLabel htmlFor="paper-title-input">Paper title (optional)</FieldLabel>
          <Input nativeInput id="paper-title-input" maxLength={160} disabled={busy} value={draft.title} onChange={event => update("title", event.target.value)} />
        </Field>
        <Field>
          <FieldLabel htmlFor="paper-notes">Reading notes (optional)</FieldLabel>
          <Textarea id="paper-notes" rows={3} maxLength={18000} disabled={busy} value={draft.notes} onChange={event => update("notes", event.target.value)} />
        </Field>
        {relatedPages.length > 0 && <Field>
          <FieldLabel htmlFor="paper-related">Related wiki note (optional)</FieldLabel>
          <select id="paper-related" className="min-h-11 w-full rounded-lg border border-input bg-background px-3 text-base" disabled={busy} value={draft.relatedPageId} onChange={event => update("relatedPageId", event.target.value)}>
            <option value="">Choose a reviewed note</option>
            {relatedPages.map(page => <option key={page.id} value={page.id}>{page.title}</option>)}
          </select>
        </Field>}
        {error && <Alert variant="error" role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
        {existingId && <Alert variant="info" role="status"><AlertDescription>
          This paper is already in your wiki. Your draft is still here.
          <Button type="button" variant="ghost" className="quiet-button" disabled={busy} onClick={() => { setOpenError(""); onOpen(existingId).catch((failure: unknown) => setOpenError(`${failure instanceof Error ? failure.message : "Could not open this note."} Your draft is still here; try again.`)); }}>Open existing note</Button>
        </AlertDescription></Alert>}
        {existingId && openError && <Alert variant="error" role="alert"><AlertDescription>{openError}</AlertDescription></Alert>}
        <div className="button-row"><Button type="submit" variant="default" className="primary-button" disabled={busy || !draft.url.trim()}>{pending === "save" ? "Saving…" : "Save reviewed note"}</Button></div>
      </form>}
      <ResearchPaperBatch open={batchOpen} disabled={busy} onSave={onSave} onOpen={onOpen} />
    </div>
  </Card>;
}
