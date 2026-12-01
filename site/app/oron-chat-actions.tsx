"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, CalendarDays, CheckCircle2, ExternalLink, FileText, ListTodo, LoaderCircle, Mail, RefreshCw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ActionPayload, ActionRecord } from "@/lib/oron/action-types";
import { calendarColorLabel } from "@/lib/oron/calendar-colors";
import "./oron-actions.css";

type ActionTarget = NonNullable<ActionRecord["target"]>;
type ChatAction = ActionRecord & { target?: ActionTarget };

async function actionRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error((data as { error?: string } | null)?.error || `Request failed (${response.status}).`);
  return data as T;
}

const actionUrl = (id: string) => `/api/actions/${encodeURIComponent(id)}`;
const actionName = (payload: ActionPayload) => payload.kind === "contact" ? "Google contact" : payload.kind === "gmail-label" ? "Gmail label" : payload.kind === "email" ? "Email" : payload.kind === "calendar" ? "Calendar event" : payload.kind === "calendar-update" ? "Calendar event update" : payload.kind === "calendar-cancel" ? "Calendar cancellation" : payload.kind === "task" ? "Google Task" : "Notion update";
const actionTitle = (payload: ActionPayload) => (payload.kind === "contact" || payload.kind === "gmail-label") ? payload.name : payload.kind === "email" ? payload.subject : payload.kind === "notion" ? "Add to Notion" : payload.title;
const dateLabel = (value: string, timeZone?: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone }).format(date);
};
const allDayLabel = (start: string, end: string) => {
  const last = new Date(`${end}T00:00:00Z`); last.setUTCDate(last.getUTCDate() - 1);
  const format = (value: string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`));
  const inclusiveEnd=last.toISOString().slice(0,10);
  return `${format(start)}${start===inclusiveEnd?"":` – ${format(inclusiveEnd)}`} · All day`;
};

function Icon({ kind }: { kind: ActionPayload["kind"] }) {
  const props = { size: 16, "aria-hidden": true as const };
  return kind === "email" ? <Mail {...props} /> : kind === "calendar" || kind === "calendar-update" || kind === "calendar-cancel" ? <CalendarDays {...props} /> : kind === "task" ? <ListTodo {...props} /> : <FileText {...props} />;
}

export function CalendarCancellationDetails({payload}: {payload: Extract<ActionPayload,{kind:"calendar-cancel"}>}) {
  const when = payload.allDay ? allDayLabel(payload.start,payload.end) : `${dateLabel(payload.start,payload.timeZone)} – ${dateLabel(payload.end,payload.timeZone)} · ${payload.timeZone}`;
  return <dl className="chat-action-payload"><div><dt>When</dt><dd>{when}</dd></div><div><dt>Calendar</dt><dd>Primary calendar</dd></div></dl>;
}

function PayloadReview({ payload }: { payload: ActionPayload }) {
  if (payload.kind === "contact") return <dl className="chat-action-payload"><div><dt>Contact name</dt><dd>{payload.name}</dd></div><div><dt>Email</dt><dd>{payload.email}</dd></div></dl>;
  if (payload.kind === "gmail-label") return <dl className="chat-action-payload"><div><dt>Label name</dt><dd>{payload.name}</dd></div></dl>;
  if (payload.kind === "email") return <dl className="chat-action-payload"><div><dt>To</dt><dd>{payload.to}</dd></div><div><dt>Subject</dt><dd>{payload.subject}</dd></div><div className="chat-action-body"><dt>Message</dt><dd>{payload.body}</dd></div></dl>;
  if (payload.kind === "calendar") return <dl className="chat-action-payload"><div><dt>When</dt><dd>{payload.allDay ? allDayLabel(payload.start,payload.end) : `${dateLabel(payload.start,payload.timeZone)} – ${dateLabel(payload.end,payload.timeZone)} · ${payload.timeZone}`}</dd></div><div><dt>Calendar</dt><dd>{payload.calendarId}</dd></div>{payload.visibility === "private" && <div><dt>Visibility</dt><dd>Private</dd></div>}{payload.meet && <div><dt>Google Meet</dt><dd>Link will be added</dd></div>}{payload.location && <div><dt>Location</dt><dd>{payload.location}</dd></div>}{calendarColorLabel(payload.colorId) && <div><dt>Colour</dt><dd>{calendarColorLabel(payload.colorId)}</dd></div>}{payload.description && <div className="chat-action-body"><dt>Description</dt><dd>{payload.description}</dd></div>}</dl>;
  if (payload.kind === "calendar-update") return <dl className="chat-action-payload"><div><dt>Before</dt><dd>{`${dateLabel(payload.previous.start,payload.timeZone)} – ${dateLabel(payload.previous.end,payload.timeZone)}`}</dd></div><div><dt>After</dt><dd>{`${dateLabel(payload.start,payload.timeZone)} – ${dateLabel(payload.end,payload.timeZone)}`}</dd></div><div><dt>Time zone</dt><dd>{payload.timeZone}</dd></div><div><dt>Location</dt><dd>{`${payload.previous.location || "None"} → ${payload.location || "None"}`}</dd></div><div><dt>Calendar</dt><dd>{payload.calendarId}</dd></div></dl>;
  if (payload.kind === "calendar-cancel") return <CalendarCancellationDetails payload={payload} />;
  if (payload.kind === "task") return <dl className="chat-action-payload"><div><dt>List</dt><dd>{payload.taskListId}</dd></div><div><dt>Due</dt><dd>{payload.due || "No due date"}</dd></div>{payload.notes && <div className="chat-action-body"><dt>Notes</dt><dd>{payload.notes}</dd></div>}</dl>;
  return <dl className="chat-action-payload"><div><dt>Page ID</dt><dd>{payload.pageId}</dd></div><div className="chat-action-body"><dt>Text to append</dt><dd>{payload.text}</dd></div></dl>;
}

export function ChatActionCard({ actionId }: { actionId: string }) {
  const [action, setAction] = useState<ChatAction | null>(null);
  const [busy, setBusy] = useState<"load" | "inspect" | "confirm" | "reconcile" | "cancel" | null>("load");
  const [error, setError] = useState("");

  const load = useCallback(async (inspectDraft = true) => {
    setBusy("load");
    try {
      let record = await actionRequest<ChatAction>(actionUrl(actionId));
      setAction(record);
      if (inspectDraft && (record.status === "draft" || record.status === "approved")) {
        setBusy("inspect");
        record = await actionRequest<ChatAction>(`${actionUrl(actionId)}/inspect`, { method: "POST", body: JSON.stringify({ revision: record.revision }) });
      }
      setAction(record);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Action details could not be loaded.");
    } finally {
      setBusy(null);
    }
  }, [actionId]);

  useEffect(() => {
    let live = true;
    const refresh = () => { if (document.visibilityState === "visible" && live) void load(); };
    queueMicrotask(() => { if (live) void load(); });
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => { live = false; window.removeEventListener("focus", refresh); document.removeEventListener("visibilitychange", refresh); };
  }, [load]);

  const perform = async (operation: "confirm" | "reconcile" | "cancel") => {
    if (!action || busy) return;
    setBusy(operation);
    setError("");
    try {
      const updated = operation === "cancel"
        ? await actionRequest<ChatAction>(actionUrl(action.id), { method: "DELETE" })
        : await actionRequest<ChatAction>(`${actionUrl(action.id)}/${operation}`, { method: "POST", body: JSON.stringify(operation === "reconcile" ? {} : { revision: action.revision }) });
      setAction(updated);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The action could not be updated.");
      // The request may have reached the server even if its response was lost.
      // Reloading reads the current outcome and only re-inspects a draft; it never submits it again.
      if (operation === "confirm") {
        setAction(current => current ? { ...current, status: "unknown" } : current);
        void load();
      }
    } finally {
      setBusy(null);
    }
  };

  const target = action?.target || action?.approval?.target;
  const pending = busy !== null;
  const receipt = action?.receipt?.verified ? action.receipt : null;
  const status = action?.status;

  return <section className="chat-action-card" aria-label={`${action ? actionName(action.payload) : "External action"} review`}>
    <div className="chat-action-heading"><span className="chat-action-icon"><Icon kind={action?.payload.kind || "email"} /></span><div className="chat-action-heading-copy"><strong>{action ? actionTitle(action.payload) : "Review external action"}</strong><span>{action ? actionName(action.payload) : "Loading action details…"}</span></div>{status && <span className={`chat-action-status is-${status}`}>{status === "succeeded" && receipt ? "Verified" : status}</span>}</div>
    {action ? <>
      <PayloadReview payload={action.payload} />
      {target && <div className="chat-action-target"><span>{target.type === "account" ? "Connected account" : "Verified destination"}</span><a href={target.url} target="_blank" rel="noreferrer">{target.title}<ExternalLink size={13} aria-hidden="true" /></a><small>{target.type === "account" ? "Account" : "Destination"} ID: {target.id}</small></div>}
      {!target && status === "draft" && <p className="chat-action-hint">Check the destination to see where this will go before approving it.</p>}
      {status === "draft" && target && <p className="chat-action-hint"><ShieldCheck size={14} aria-hidden="true" />Review the exact details and destination above. Approval runs this action once.</p>}
      {status === "executing" && <div className="chat-action-pending" role="status"><LoaderCircle size={15} className="chat-action-spin" aria-hidden="true" />Running once. Check status if the result takes a moment.</div>}
      {status === "unknown" && <div className="chat-action-pending" role="status"><AlertCircle size={15} aria-hidden="true" />The result is uncertain. Check status; this will not send the action again.</div>}
      {status === "failed" && <div className="chat-action-pending is-error" role="status"><AlertCircle size={15} aria-hidden="true" />The provider rejected this action. Review the details before creating another draft.</div>}
      {receipt && <div className="chat-action-proof" aria-label="Verified action receipt"><strong><CheckCircle2 size={16} aria-hidden="true" />Verified at {dateLabel(new Date(action.updatedAt).toISOString())}</strong><span>{receipt.provider} · {receipt.detail}</span><small>Provider ID: {receipt.externalId}</small>{receipt.url && <a href={receipt.url} target="_blank" rel="noreferrer">Open verified result <ExternalLink size={13} aria-hidden="true" /></a>}</div>}
      {action.error && status !== "failed" && <p className="chat-action-error">{action.error}</p>}
    </> : !error && <p className="chat-action-hint" role="status">Loading the saved action and destination…</p>}
    {error && <p className="chat-action-error" role="alert"><AlertCircle size={15} aria-hidden="true" />{error}</p>}
    <div className="chat-action-controls">
      {(status === "draft" || status === "approved") && <>
        {!target && <Button type="button" variant="outline" disabled={pending} onClick={() => void load()}>Check destination</Button>}
        {target && <Button type="button" disabled={pending} onClick={() => void perform("confirm")}>{busy === "confirm" ? "Running…" : action?.payload.kind === "calendar-cancel" ? "Approve cancellation" : "Approve & run"}</Button>}
        <Button type="button" variant="ghost" disabled={pending} onClick={() => void perform("cancel")}>{action?.payload.kind === "calendar-cancel" ? "Discard draft" : "Cancel"}</Button>
      </>}
      {action && error && <Button type="button" variant="outline" disabled={pending} onClick={() => void load()}>Review again</Button>}
      {action && <a href={`/?action=${encodeURIComponent(action.id)}#drafts`}>Full action review</a>}
      {(status === "unknown" || status === "executing") && <Button type="button" variant="outline" disabled={pending} onClick={() => void perform("reconcile")}><RefreshCw size={14} aria-hidden="true" />{busy === "reconcile" ? "Checking…" : "Check status"}</Button>}
      {!action && <Button type="button" variant="outline" disabled={pending} onClick={() => void load(false)}><RefreshCw size={14} aria-hidden="true" />Retry loading</Button>}
    </div>
  </section>;
}
