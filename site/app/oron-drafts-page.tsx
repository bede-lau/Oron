"use client";
import ActionCenter from "./oron-actions";
import { Form } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import { Check, ChevronRight, Clipboard, FilePenLine, Globe2, Plus, RefreshCw, ShieldCheck, Trash2, X } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { DraftGenerator } from "./oron-connections";
import { PageIllustration, useConfirm } from "./oron-ui";
import { type StateUpdater, type Draft, type State, request, formatStamp, shortUrl, Spinner, Empty } from "./oron-shared";
import "./oron-form-handoff.css";

type FormDraft = Draft & { updatedAt?: number };
const draftPath = (id: string) => `/api/drafts/${encodeURIComponent(id)}`;

export default function Drafts({
  state,
  onState,
  onError,
  onNotice,
}: {
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
}) {
  const confirm = useConfirm();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<FormDraft | null>(null);
  const [edits, setEdits] = useState<Draft["fields"] | null>(null);
  const [reloadOffered, setReloadOffered] = useState(false);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [fieldsText, setFieldsText] = useState("Full name:\nEmail:");
  const [saving, setSaving] = useState(false);
  const pendingOperation = useRef(false);
  const fields = edits ?? selected?.fields ?? [];
  const dirty = !!selected && fields.some((field, index) => field.value !== selected.fields[index]?.value);
  const unanswered = fields.filter((field) => !field.value.trim()).length;
  const pilot = selected?.capability === "internal-receipt-pilot"
    || (typeof window !== "undefined" && selected?.url === new URL("/api/forms/pilot", window.location.origin).href);
  const settled = selected?.status === "received" || selected?.status === "unknown";
  const handoffReady = selected?.status === "ready_to_use" && !dirty;
  const ready = handoffReady || (selected?.status === "approved" && !dirty);
  const canSaveProgress = !pilot && selected?.status === "draft";
  let formUrl: URL | undefined;
  if (selected) {
    try {
      const candidate = new URL(selected.url);
      if (candidate.protocol === "https:" && !candidate.username && !candidate.password) formUrl = candidate;
    } catch { /* Legacy drafts may have an invalid destination. */ }
  }

  const select = (draft: FormDraft | null) => {
    setSelected(draft);
    setEdits(null);
    setReloadOffered(false);
  };
  const saveToQueue = (draft: FormDraft) => {
    onState((current) => ({
      ...current,
      drafts: [draft, ...current.drafts.filter((item) => item.id !== draft.id)],
    }));
    select(draft);
  };
  const openDraft = async (draft: FormDraft | null) => {
    if (pendingOperation.current || draft?.id === selected?.id) return;
    if (dirty && !(await confirm("Discard your unsaved answers?"))) return;
    select(draft);
  };
  const begin = () => {
    if (pendingOperation.current) return false;
    pendingOperation.current = true;
    onError("");
    onNotice("");
    setSaving(true);
    return true;
  };
  const end = () => {
    pendingOperation.current = false;
    setSaving(false);
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const fields = fieldsText
      .split("\n")
      .map((line) => {
        const [label, ...value] = line.split(":");
        return { label: label.trim(), value: value.join(":").trim() };
      })
      .filter((field) => field.label);
    if (!title.trim() || !url.trim() || !begin()) return;
    try {
      const draft = await request<FormDraft>("/api/drafts", {
        method: "POST",
        body: JSON.stringify({ title, url, fields }),
      });
      onState((current) => ({ ...current, drafts: [draft, ...current.drafts.filter((item) => item.id !== draft.id)] }));
      setCreating(false);
      setTitle("");
      setUrl("");
      setFieldsText("Full name:\nEmail:");
      if (!dirty) select(draft);
      onNotice("Draft saved for review.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Draft could not be saved.");
    } finally {
      end();
    }
  };
  const saveProgress = async () => {
    if (!selected || !canSaveProgress || !dirty || !begin()) return;
    try {
      const draft = await request<FormDraft>(`${draftPath(selected.id)}/save-progress`, {
        method: "POST",
        body: JSON.stringify({ fields, updatedAt: selected.updatedAt }),
      });
      saveToQueue(draft);
      onNotice("Progress saved. You can resume this draft later.");
    } catch (error) {
      setReloadOffered(true);
      onError(error instanceof Error ? error.message : "Draft progress could not be saved.");
    } finally {
      end();
    }
  };
  const reloadDraft = async () => {
    if (!selected || pendingOperation.current) return;
    if (dirty && !(await confirm("Load the latest saved answers and discard the unsaved changes in this editor?"))) return;
    if (!begin()) return;
    try {
      const refreshed = await request<State>("/api/state");
      const latest = refreshed.drafts.find((draft) => draft.id === selected.id);
      onState((current) => ({ ...current, drafts: refreshed.drafts }));
      select(latest ?? null);
      if (!latest) onNotice("This draft is no longer in the review queue.");
    } catch (error) {
      onError(error instanceof Error ? error.message : "The draft could not be reloaded.");
    } finally {
      end();
    }
  };
  const approve = async () => {
    if (!selected || ready || settled || !begin()) return;
    try {
      const draft = await request<FormDraft>(`${draftPath(selected.id)}/approve`, {
        method: "POST",
        body: JSON.stringify({ fields, updatedAt: selected.updatedAt }),
      });
      saveToQueue(draft);
      onNotice(draft.capability === "internal-receipt-pilot"
        ? "Pilot approved. You can use the one-time test submission now."
        : "Draft approved for manual handoff. Open the destination and submit it yourself.");
    } catch (e) {
      setReloadOffered(true);
      onError(e instanceof Error ? e.message : "Draft could not be approved.");
    } finally {
      end();
    }
  };
  const executePilot = async () => {
    if (!selected || dirty || selected.status !== "approved" || selected.capability !== "internal-receipt-pilot" || !begin()) return;
    try {
      const result = await request<{ status: string; receipt?: Draft["receipt"] }>(`${draftPath(selected.id)}/execute`, {
        method: "POST",
        body: JSON.stringify({ updatedAt: selected.updatedAt }),
      });
      const updated = { ...selected, status: result.status, receipt: result.receipt, receiptId: result.receipt?.id, approval: selected.approval ? { ...selected.approval, state: "consumed" as const } : selected.approval };
      setSelected(updated);
      onState((current) => ({ ...current, drafts: current.drafts.map((item) => item.id === updated.id ? updated : item) }));
      onNotice(result.status === "received" ? "The internal test form returned a receipt." : "Submission outcome needs reconciliation before any retry.");
    } catch (e) {
      setReloadOffered(true);
      onError(e instanceof Error ? e.message : "The approved test could not be submitted.");
    } finally {
      end();
    }
  };
  const reconcilePilot = async () => {
    if (!selected || dirty || !begin()) return;
    try {
      const result = await request<{ status: string; receipt?: Draft["receipt"] | null }>(`${draftPath(selected.id)}/reconcile`, { method: "POST", body: "{}" });
      const updated = { ...selected, status: result.status, receipt: result.receipt || undefined, receiptId: result.receipt?.id, approval: selected.approval && (result.status === "received" || result.status === "unknown") ? { ...selected.approval, state: "consumed" as const } : selected.approval };
      setSelected(updated);
      onState((current) => ({ ...current, drafts: current.drafts.map((item) => item.id === updated.id ? updated : item) }));
      onNotice(result.status === "received" ? "A verified receipt was found." : "No verified receipt was found. Do not submit again.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "The test outcome could not be checked.");
    } finally {
      end();
    }
  };
  const remove = async (id: string) => {
    if (!(await confirm("Remove this draft?"))) return;
    if (!begin()) return;
    try {
      await request(draftPath(id), { method: "DELETE" });
      onState((current) => ({
        ...current,
        drafts: current.drafts.filter((draft) => draft.id !== id),
      }));
      select(null);
      onNotice("Draft removed.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Draft could not be removed.");
    } finally {
      end();
    }
  };
  const copyAnswer = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      onNotice("Answer copied.");
    } catch {
      onError("Clipboard access is unavailable. Select and copy the answer from its field.");
    }
  };
  return (
    <section className="page drafts-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Review before you act</p>
          <h1>Drafts</h1>
        </div>
        <Button variant="outline" size="default"
          className="secondary-button"
          onClick={() => setCreating((value) => !value)}
          aria-expanded={creating}
          disabled={saving}
        >
          <Plus size={16} aria-hidden="true" /> Enter fields manually
        </Button>
      <PageIllustration page="drafts" /></header>
      <ActionCenter onNotice={onNotice} />
      {creating && (
        <Card className="p-5 gap-4"><Form className=" flex flex-col gap-4" onSubmit={create}>
          <div className="form-head">
            <h2>New form draft</h2>
            <Button variant="ghost" size="icon"
              type="button"
              className="icon-button"
              onClick={() => setCreating(false)}
              disabled={saving}
              aria-label="Close"
            >
              <X size={17} aria-hidden="true" />
            </Button>
          </div>
          <Field>
<FieldLabel>Draft name</FieldLabel>
<Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Luma event RSVP"
              disabled={saving}
              required
              autoFocus
            />
          </Field>
          <Field>
<FieldLabel>Form URL</FieldLabel>
<Input
              type="url"
              required
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://…"
              disabled={saving}
            />
          </Field>
          <Field>
<FieldLabel>Fields <span className="optional">one per line: Label: value</span></FieldLabel>
<Textarea
              rows={5}
              value={fieldsText}
              disabled={saving}
              onChange={(event) => setFieldsText(event.target.value)}
            />
          </Field>
          <Button variant="default" size="default"
            className={`primary-button${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || !title.trim() || !url.trim() || !fieldsText.trim()}
          >
            {saving && <Spinner />} Save for review
          </Button>
        </Form></Card>
      )}
      <div className="draft-workbench">
      <aside className="draft-intake">
      <DraftGenerator
        onCreated={(created) => {
          const draft = created as FormDraft;
          onState((current) => ({ ...current, drafts: [draft, ...current.drafts.filter((item) => item.id !== draft.id)] }));
          onNotice("Draft prepared. Review every answer.");
        }}
        onError={onError}
      />
      </aside>
      <div className={`draft-layout${state.drafts.length ? "" : " is-single"}`}>
        <div className="draft-list">
          <div className="draft-queue-head"><h2>Review queue</h2><span>{state.drafts.length}</span></div>
          {state.drafts.length === 0 ? (
            <Empty
              icon={FilePenLine}
              title="No drafts waiting"
              text="Create a form draft to review its destination and fields before you use it."
              action={!creating ? <Button variant="outline" size="default" className="secondary-button" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />Enter fields manually</Button> : undefined}
            />
          ) : (
            state.drafts.map((draft) => (
              <Button variant="ghost" size="default"
                className={
                  selected?.id === draft.id ? "draft-row selected" : "draft-row"
                }
                key={draft.id}
                aria-pressed={selected?.id === draft.id}
                onClick={() => void openDraft(draft)}
                disabled={saving}
              >
                <div>
                  <span className={`draft-status ${draft.status}`}>
                    {draft.status.replaceAll("_", " ")}
                  </span>
                  <h2>{draft.title}</h2>
                  <p>
                    {draft.fields.length} field
                    {draft.fields.length === 1 ? "" : "s"} · {shortUrl(draft.url)}
                  </p>
                  {draft.status === "draft" && draft.fields.some((field) => !field.value.trim()) && (
                    <span className="draft-unanswered-count">{draft.fields.filter((field) => !field.value.trim()).length} unanswered</span>
                  )}
                </div>
                <ChevronRight size={17} aria-hidden="true" />
              </Button>
            ))
          )}
        </div>
        {!selected && state.drafts.length > 0 && <Card render={<div />} className="draft-preview-empty"><FilePenLine size={24} aria-hidden="true" /><h2>Choose a draft to review.</h2><p>Check its destination and refine every answer before you approve the handoff.</p></Card>}
        {selected && (
          <Card render={<article />} className="draft-editor">
            <div className="draft-editor-head">
              <div>
                <span className={`draft-status ${selected.status}`}>
                  {selected.status.replaceAll("_", " ")}
                </span>
                <h2>{selected.title}</h2>
                {formUrl && !pilot && !handoffReady && (
                  <a href={formUrl.href} target="_blank" rel="noopener noreferrer" title={formUrl.href}>
                    <Globe2 size={14} aria-hidden="true" /> Open form in a new tab
                  </a>
                )}
              </div>
              <div className="row-actions">
                <Button variant="ghost" size="icon"
                  className="icon-button"
                  onClick={() => void openDraft(null)}
                  disabled={saving}
                  aria-label="Close draft"
                >
                  <X size={17} aria-hidden="true" />
                </Button>
                <Button variant="destructive-outline" size="icon"
                  className="icon-button destructive"
                  onClick={() => void remove(selected.id)}
                  disabled={saving}
                  aria-label="Remove draft"
                >
                  <Trash2 size={16} aria-hidden="true" />
                </Button>
              </div>
            </div>
            {handoffReady ? (
              <div className="draft-manual-handoff">
                <h3>Ready for manual handoff</h3>
                <p>Open the destination and paste the reviewed answers. Complete any remaining fields and submit on the destination site.</p>
                {formUrl ? <a href={formUrl.href} target="_blank" rel="noopener noreferrer" title={formUrl.href}>
                  <Globe2 size={14} aria-hidden="true" /> Continue on {formUrl.hostname} <span>(new tab)</span>
                </a> : <p>The saved form link is unavailable.</p>}
              </div>
            ) : (
              <p className="review-note"><ShieldCheck size={15} aria-hidden="true" />
                {pilot ? "Review the answers before approving the one-time test." : "Review the answers before taking them to the form."}
              </p>
            )}
            {unanswered > 0 && <p className="draft-unanswered-count">{unanswered} unanswered {unanswered === 1 ? "field" : "fields"}</p>}
            {selected.approval?.state === "pending" && !dirty && <p className="draft-expiry-note">Approval expires {formatStamp(selected.approval.expiresAt).full}. Editing a field requires approval again.</p>}
            <div className="field-editor">
              {fields.map((field, index) => (
                <Field key={`${field.label}-${index}`}>
                  <FieldLabel>{field.label}</FieldLabel>
                  <div className="draft-answer">
                    <Textarea
                      rows={1}
                      size="sm"
                      maxLength={2000}
                      value={field.value}
                      placeholder="Unanswered"
                      disabled={saving}
                      readOnly={settled}
                      onChange={(event) => {
                        const value = event.target.value;
                        setEdits((current) => (current ?? selected.fields).map((item, i) =>
                          i === index ? { ...item, value: value.trim() ? value : "" } : item,
                        ));
                      }}
                    />
                    {handoffReady && field.value.trim() && <Button variant="outline" size="default"
                      className="secondary-button" aria-label={`Copy ${field.label}`}
                      onClick={() => void copyAnswer(field.value)} disabled={saving}>
                      <Clipboard size={14} aria-hidden="true" /> Copy
                    </Button>}
                  </div>
                </Field>
              ))}
            </div>
            <div className="draft-review-controls">
              {canSaveProgress && <Button variant="outline" size="default" className="secondary-button" onClick={() => void saveProgress()} disabled={saving || !dirty}>Save progress</Button>}
              {!settled && !ready && <Button variant="default" size="default"
                className={`primary-button${saving ? " is-busy" : ""}`}
                onClick={() => void approve()}
                disabled={saving}
              >
                {saving && <Spinner />} {pilot ? "Approve reviewed answers" : "Approve for handoff"}
              </Button>}
              {reloadOffered && <Button variant="outline" size="default" className="secondary-button" onClick={() => void reloadDraft()} disabled={saving}>Load latest saved answers</Button>}
            </div>
            {dirty && <p className="draft-expiry-note">Unsaved answer changes</p>}
            {!dirty && selected.status === "approved" && selected.capability === "internal-receipt-pilot" && <Button variant="outline" size="default" className="secondary-button" onClick={() => void executePilot()} disabled={saving}>{saving ? <Spinner /> : <Check size={15} aria-hidden="true" />} Submit approved test</Button>}
            {!dirty && (settled || selected.status === "approved") && selected.capability === "internal-receipt-pilot" && <Button variant="outline" size="default" className="secondary-button" onClick={() => void reconcilePilot()} disabled={saving}>{saving ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} Check receipt</Button>}
            {selected.receipt && <div className="form-receipt" role="status"><Check size={16} aria-hidden="true" /><div><strong>Test receipt verified</strong><small>Received {selected.receipt.receivedAt ? formatStamp(selected.receipt.receivedAt).full : ""} · {selected.receipt.scope || "internal test"}</small></div></div>}
            {selected.status === "unknown" && <p className="draft-expiry-note">No confirmed result yet. Check the receipt before taking any further action.</p>}
          </Card>
        )}
      </div>
      </div>
    </section>
  );
}
