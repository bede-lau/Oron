"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { RefreshCw } from "lucide-react";
import { request } from "./oron-shared";
import type { InboxDraft, InboxProvider } from "../lib/oron/inbox-types";

type InboxAccount = { id: string; generation: string; connectedAt: number };
type InboxSnapshot = {
  config: { enabled: boolean; accounts: Partial<Record<InboxProvider, InboxAccount>> };
  drafts: InboxDraft[];
};

const STATUS_LABEL: Record<InboxDraft["status"], string> = {
  queued: "Queued for reply",
  generating: "Preparing reply",
  draft: "Ready for review",
  approved: "Approved and queued",
  sending: "Sending",
  sent: "Sent",
  failed: "Not sent",
  unknown: "Delivery uncertain",
  rejected: "Rejected",
  superseded: "Expired",
};

function formatReceived(at: number) {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "Time unavailable" : date.toLocaleString();
}

function safeCitationUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

export default function OronInboxPanel({ telegramLinked }: { telegramLinked: boolean }) {
  const [snapshot, setSnapshot] = useState<InboxSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [clock, setClock] = useState(() => Date.now());

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await request<InboxSnapshot>("/api/inbox");
      setError("");
      setSnapshot(next);
      setEdits((current) => Object.fromEntries(Object.entries(current).filter(([id]) => next.drafts.some((draft) => draft.id === id))));
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Inbox drafts could not be loaded.");
      return false;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const initialRefresh = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(initialRefresh);
  }, [refresh]);
  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const activeCount = useMemo(() => snapshot?.drafts.filter((draft) => ["queued", "generating", "draft", "approved", "sending"].includes(draft.status)).length ?? 0, [snapshot]);

  const mutate = async (label: string, path: string, body: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(path, { method: "POST", body: JSON.stringify(body) });
      if (!await refresh()) {
        setError("The action completed, but the latest draft status could not be loaded. Refresh before continuing.");
        return false;
      }
      setNotice(label);
      return true;
    } catch (cause) {
      // A failed edit can be an expired or stale draft. Keep the user's text available.
      await refresh();
      setError(cause instanceof Error ? cause.message : "That inbox action could not be completed.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const toggle = () => {
    if (!snapshot) return;
    void mutate(snapshot.config.enabled ? "Personal reply drafts are paused." : "Personal reply drafts are enabled.", "/api/inbox/config", { enabled: !snapshot.config.enabled });
  };

  const process = () => void mutate("Queued messages checked.", "/api/inbox/process", {});

  return (
    <Card render={<section aria-labelledby="personal-replies-title" aria-busy={loading || busy} />} className="settings-card inbox-panel">
      <div className="settings-title">
        <div>
          <h2 id="personal-replies-title">Personal reply drafts</h2>
          <p>Review a suggested private reply before Oron queues it to send.</p>
        </div>
        <span className="inbox-panel-status" role="status">{snapshot ? `${activeCount} pending` : loading ? "Loading" : "Unavailable"}</span>
      </div>

      {!telegramLinked && <p className="inbox-panel-hint">Link your owner Telegram account above before enabling personal reply drafts.</p>}
      <div className="inbox-setup" aria-label="Reply draft account setup">
        <h3>Account setup</h3>
        <p><strong>Telegram Business</strong><span>Connect the existing Oron bot in Telegram Business chat settings.</span></p>
        <p><strong>WhatsApp (optional)</strong><span>Uses an unofficial linked-device connection. Companion bridge setup requires a terminal and scanning its QR code.</span></p>
      </div>
      {snapshot && !snapshot.config.enabled && <p className="inbox-panel-hint">Personal reply drafts are disabled. Finish account setup before enabling them.</p>}

      {snapshot && <ul className="inbox-accounts" aria-label="Connected reply accounts">
        {(["telegram", "whatsapp"] as const).map((provider) => {
          const account = snapshot.config.accounts[provider];
          const providerName = provider === "telegram" ? "Telegram Business" : "WhatsApp";
          return <li key={provider}>
            <div>
              <strong>{providerName}</strong>
              <span>{account ? `Connected as ${account.id}` : "Connect an account to prepare replies."}</span>
            </div>
            {account
              ? <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => void mutate(`${providerName} disconnected.`, "/api/inbox/disconnect", { provider })}>Disconnect</Button>
              : <span className="inbox-account-state">Not connected</span>}
          </li>;
        })}
      </ul>}

      {error && <div className="inbox-feedback is-error" role="alert"><p>{error}</p><Button type="button" variant="outline" size="sm" className="secondary-button" onClick={() => void refresh()} disabled={loading || busy}>Try again</Button></div>}
      <div className="inbox-feedback is-notice" role="status" aria-live="polite" aria-atomic="true">{notice && <p>{notice}</p>}</div>

      <div className="inbox-toolbar">
        <Button type="button" variant="outline" size="default" className="secondary-button" onClick={() => void refresh()} disabled={loading || busy}>
          <RefreshCw size={15} aria-hidden="true" /> {loading ? "Refreshing…" : "Refresh drafts"}
        </Button>
        <Button type="button" variant="outline" size="default" className="secondary-button" onClick={process} disabled={busy || !snapshot?.config.enabled}>
          Check queued messages
        </Button>
        <Button type="button" variant="default" size="default" className="primary-button" onClick={toggle} disabled={busy || loading || !snapshot || (!snapshot.config.enabled && !telegramLinked)}>
          {snapshot?.config.enabled ? "Pause drafts" : "Enable drafts"}
        </Button>
      </div>

      {!loading && snapshot?.drafts.length === 0 && <div className="inbox-empty"><h3>No reply drafts yet</h3><p>When a connected account receives a private message, Oron will prepare a reply for your review.</p></div>}

      <div className="inbox-draft-list">
      {snapshot?.drafts.map((draft) => {
        const value = edits[draft.id] ?? draft.text;
        const dirty = value !== draft.text;
        const editable = snapshot.config.enabled && telegramLinked && draft.status === "draft" && draft.expiresAt > clock;
        const expiredReview = draft.status === "draft" && draft.expiresAt <= clock;
        const canRefresh = ["draft", "failed", "superseded"].includes(draft.status) && draft.createdAt > clock - 24 * 60 * 60_000;
        const sourceName = draft.event.provider === "telegram" ? "Telegram" : "WhatsApp";
        const recipient = draft.event.senderName?.trim() || (draft.event.provider === "whatsapp" && /^\d+@s\.whatsapp\.net$/.test(draft.event.senderId) ? `+${draft.event.senderId.split("@")[0]}` : `${sourceName} contact`);
        const labelId = `inbox-reply-${draft.id}`;
        const status = expiredReview ? "Review expired" : STATUS_LABEL[draft.status];
        return <article key={draft.id} aria-labelledby={`${labelId}-heading`} className="inbox-draft">
          <div className="inbox-draft-head">
            <div>
              <h3 id={`${labelId}-heading`}>{sourceName} · {recipient}</h3>
              <p>{formatReceived(draft.event.receivedAt)}</p>
            </div>
            <span className="inbox-draft-status" data-status={expiredReview ? "superseded" : draft.status}>{status}</span>
          </div>
          <section className="inbox-draft-content" aria-labelledby={`${labelId}-message`}>
            <h4 id={`${labelId}-message`}>Incoming message</h4>
            <p>{draft.event.text || (draft.event.image ? "Image attachment" : "No message text")}{draft.event.image && draft.event.text ? " · Image attached" : ""}</p>
          </section>
          {/* Direct owner-auth fetch avoids public optimizer caching for private message images. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {draft.imageKey && ["queued", "generating", "draft", "approved"].includes(draft.status) && draft.createdAt > clock - 24 * 60 * 60_000 && <img className="inbox-draft-image" src={`/api/inbox/${encodeURIComponent(draft.id)}/image`} alt={`Incoming image from ${recipient}`} loading="lazy" />}
          {draft.needsInput && <p className="inbox-needs-input" role="status"><strong>Needs your input</strong><span>{draft.needsInput}</span></p>}
          {editable ? <Field>
            <FieldLabel htmlFor={labelId}>Suggested reply</FieldLabel>
            <Textarea id={labelId} value={value} maxLength={3000} onChange={(event) => setEdits((current) => ({ ...current, [draft.id]: event.target.value }))} />
          </Field> : draft.text ? <section className="inbox-draft-content" aria-labelledby={`${labelId}-reply`}><h4 id={`${labelId}-reply`}>Suggested reply</h4><p>{draft.text}</p></section> : null}
          {draft.citations.length > 0 && <section className="inbox-citations" aria-labelledby={`${labelId}-sources`}><h4 id={`${labelId}-sources`}>Sources used</h4><ul>{draft.citations.map((citation, index) => {
            const url = safeCitationUrl(citation.url);
            return <li key={`${citation.url}-${index}`}>{url ? <a href={url} target="_blank" rel="noreferrer">{citation.title}</a> : citation.title}</li>;
          })}</ul></section>}
          {draft.detail && <p className="inbox-draft-detail">{draft.detail}</p>}
          {editable && <div className="inbox-draft-actions">
            {dirty && <Button type="button" variant="outline" size="default" className="secondary-button" disabled={busy} onClick={async () => { const saved = await mutate("Reply saved for review.", `/api/inbox/${encodeURIComponent(draft.id)}/edit`, { revision: draft.revision, text: value }); if (saved) setEdits((current) => { const next = { ...current }; delete next[draft.id]; return next; }); }}>Save reply</Button>}
            <Button type="button" variant="default" size="default" className="primary-button" disabled={busy || dirty || !!draft.needsInput || !draft.text.trim()} onClick={() => void mutate("Reply approved and queued.", `/api/inbox/${encodeURIComponent(draft.id)}/approve`, { revision: draft.revision })}>Approve &amp; send</Button>
            <Button type="button" variant="destructive-outline" size="default" disabled={busy} onClick={() => void mutate("Reply rejected.", `/api/inbox/${encodeURIComponent(draft.id)}/reject`, { revision: draft.revision })}>Reject reply</Button>
          </div>}
          {canRefresh && <div className="inbox-draft-actions"><Button type="button" variant="outline" size="default" className="secondary-button" disabled={busy || !snapshot?.config.enabled} onClick={() => void mutate("A fresh reply draft is ready for review.", `/api/inbox/${encodeURIComponent(draft.id)}/refresh`, { revision: draft.revision })}>Refresh reply</Button></div>}
          {dirty && <p className="inbox-draft-note" role="status">Save your edits before approving this reply.</p>}
        </article>;
      })}
      </div>
    </Card>
  );
}
