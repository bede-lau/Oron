"use client";
import ActionCenter from "./oron-actions";
import { Form } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import { Check, ChevronRight, FilePenLine, Globe2, Plus, RefreshCw, ShieldCheck, Trash2, X } from "lucide-react";
import { FormEvent, useState } from "react";
import { DraftGenerator } from "./oron-connections";
import { PageIllustration, useConfirm } from "./oron-ui";
import { type StateUpdater, type Draft, type State, request, formatStamp, shortUrl, Spinner, Empty } from "./oron-shared";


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
  const [selected, setSelected] = useState<Draft | null>(null);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [fieldsText, setFieldsText] = useState("Full name:\nEmail:");
  const [saving, setSaving] = useState(false);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const fields = fieldsText
      .split("\n")
      .map((line) => {
        const [label, ...value] = line.split(":");
        return { label: label.trim(), value: value.join(":").trim() };
      })
      .filter((field) => field.label);
    if (!title.trim() || !url.trim()) return;
    setSaving(true);
    try {
      const draft = await request<Draft>("/api/drafts", {
        method: "POST",
        body: JSON.stringify({ title, url, fields }),
      });
      onState((current) => ({ ...current, drafts: [draft, ...current.drafts.filter((item) => item.id !== draft.id)] }));
      setCreating(false);
      setTitle("");
      setUrl("");
      setFieldsText("Full name:\nEmail:");
      setSelected(draft);
      onNotice("Draft saved for review.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Draft could not be saved.");
    } finally {
      setSaving(false);
    }
  };
  const approve = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const draft = await request<Draft>(`/api/drafts/${selected.id}/approve`, {
        method: "POST",
        body: JSON.stringify({ fields: selected.fields }),
      });
      onState((current) => ({
        ...current,
        drafts: current.drafts.map((item) =>
          item.id === draft.id ? draft : item,
        ),
      }));
      setSelected(draft);
      onNotice(draft.capability === "internal-receipt-pilot"
        ? "Pilot approved. You can use the one-time test submission now."
        : "Draft approved for manual handoff. Open the destination and submit it yourself.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Draft could not be approved.");
    } finally {
      setSaving(false);
    }
  };
  const executePilot = async () => {
    if (!selected || selected.status !== "approved" || selected.capability !== "internal-receipt-pilot" || saving) return;
    setSaving(true);
    try {
      const result = await request<{ status: string; receipt?: Draft["receipt"] }>(`/api/drafts/${encodeURIComponent(selected.id)}/execute`, { method: "POST", body: "{}" });
      const updated = { ...selected, status: result.status, receipt: result.receipt, receiptId: result.receipt?.id, approval: selected.approval ? { ...selected.approval, state: "consumed" as const } : selected.approval };
      setSelected(updated);
      onState((current) => ({ ...current, drafts: current.drafts.map((item) => item.id === updated.id ? updated : item) }));
      onNotice(result.status === "received" ? "The internal test form returned a receipt." : "Submission outcome needs reconciliation before any retry.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "The approved test could not be submitted.");
    } finally {
      setSaving(false);
    }
  };
  const reconcilePilot = async () => {
    if (!selected || saving) return;
    setSaving(true);
    try {
      const result = await request<{ status: string; receipt?: Draft["receipt"] | null }>(`/api/drafts/${encodeURIComponent(selected.id)}/reconcile`, { method: "POST", body: "{}" });
      const updated = { ...selected, status: result.status, receipt: result.receipt || undefined, receiptId: result.receipt?.id, approval: selected.approval && (result.status === "received" || result.status === "unknown") ? { ...selected.approval, state: "consumed" as const } : selected.approval };
      setSelected(updated);
      onState((current) => ({ ...current, drafts: current.drafts.map((item) => item.id === updated.id ? updated : item) }));
      onNotice(result.status === "received" ? "A verified receipt was found." : "No verified receipt was found. Do not submit again.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "The test outcome could not be checked.");
    } finally {
      setSaving(false);
    }
  };
  const remove = async (id: string) => {
    if (!(await confirm("Remove this draft?"))) return;
    try {
      await request(`/api/drafts/${id}`, { method: "DELETE" });
      onState((current) => ({
        ...current,
        drafts: current.drafts.filter((draft) => draft.id !== id),
      }));
      setSelected(null);
      onNotice("Draft removed.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Draft could not be removed.");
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
            />
          </Field>
          <Field>
<FieldLabel>Fields <span className="optional">one per line: Label: value</span></FieldLabel>
<Textarea
              rows={5}
              value={fieldsText}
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
        onCreated={async () => {
          const refreshed = await request<State>("/api/state");
          onState((current) => ({ ...current, drafts: refreshed.drafts }));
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
                onClick={() =>
                  setSelected({ ...draft, fields: [...draft.fields] })
                }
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
                <a
                  href={selected.url}
                  target="_blank"
                  rel="noreferrer"
                  title={selected.url}
                >
                  <Globe2 size={14} aria-hidden="true" /> Open form
                </a>
              </div>
              <div className="row-actions">
                <Button variant="ghost" size="icon"
                  className="icon-button"
                  onClick={() => setSelected(null)}
                  aria-label="Close draft"
                >
                  <X size={17} aria-hidden="true" />
                </Button>
                <Button variant="destructive-outline" size="icon"
                  className="icon-button destructive"
                  onClick={() => void remove(selected.id)}
                  aria-label="Remove draft"
                >
                  <Trash2 size={16} aria-hidden="true" />
                </Button>
              </div>
            </div>
            <p className="review-note">
              <ShieldCheck size={15} aria-hidden="true" /> Review every field. {selected.capability === "internal-receipt-pilot" ? "Only the internal test form is supported for a one-use submission." : selected.manualFallback || "This draft is a manual handoff; Oron will not submit it."}
            </p>
            {selected.approval?.state === "pending" && <p className="draft-expiry-note">Approval expires {formatStamp(selected.approval.expiresAt).full}. Editing a field requires approval again.</p>}
            <div className="field-editor">
              {selected.fields.map((field, index) => (
                <Field key={`${field.label}-${index}`}>
<FieldLabel>{field.label}</FieldLabel>
<Input
                    value={field.value}
                    onChange={(event) => {
                      const next = {
                        ...selected,
                        status: "draft",
                        approval: null,
                        receipt: undefined,
                        receiptId: undefined,
                        fields: selected.fields.map((item, i) =>
                          i === index
                            ? { ...item, value: event.target.value }
                            : item,
                        ),
                      };
                      setSelected(next);
                      onState((current) => ({
                        ...current,
                        drafts: current.drafts.map((item) =>
                          item.id === next.id ? next : item,
                        ),
                      }));
                    }}
                  />
                </Field>
              ))}
            </div>
            {selected.status !== "received" && selected.status !== "unknown" && <Button variant="default" size="default"
              className={`primary-button${saving ? " is-busy" : ""}`}
              onClick={() => void approve()}
              disabled={selected.status === "ready_to_use" || selected.status === "approved" || saving}
            >
              {saving ? <Spinner /> : selected.status === "ready_to_use" || selected.status === "approved" ? <Check size={16} aria-hidden="true" /> : null}
              {selected.status === "ready_to_use" || selected.status === "approved" ? "Approved" : "Approve reviewed answers"}
            </Button>}
            {selected.status === "approved" && selected.capability === "internal-receipt-pilot" && <Button variant="outline" size="default" className="secondary-button" onClick={() => void executePilot()} disabled={saving}>{saving ? <Spinner /> : <Check size={15} aria-hidden="true" />} Submit approved test</Button>}
            {(selected.status === "unknown" || selected.status === "approved" || selected.status === "received") && selected.capability === "internal-receipt-pilot" && <Button variant="outline" size="default" className="secondary-button" onClick={() => void reconcilePilot()} disabled={saving}>{saving ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} Check receipt</Button>}
            {selected.receipt && <div className="form-receipt" role="status"><Check size={16} aria-hidden="true" /><div><strong>Test receipt verified</strong><small>Received {selected.receipt.receivedAt ? formatStamp(selected.receipt.receivedAt).full : ""} · {selected.receipt.scope || "internal test"}</small></div></div>}
            {selected.status === "unknown" && <p className="draft-expiry-note">No confirmed result yet. Check the receipt before taking any further action.</p>}
          </Card>
        )}
      </div>
      </div>
    </section>
  );
}