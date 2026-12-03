"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { request, type State } from "./oron-shared";

type Watch = {
  id: string;
  title: string;
  sourceId: string;
  status: string;
  condition?: string;
  feedId?: string;
  detail?: string;
  monitorState?: string;
  lastCheckError?: string | null;
  evidenceLevel?: string;
  coverage?: string;
  lastMatchCount?: number;
  intervalMinutes?: number;
  lastCheckedAt?: number;
  lastCheckAttemptAt?: number;
  dueAt?: number;
  snoozedUntil?: number;
  stopReason?: string;
};

/** Reads the clock at call time. Call it from event handlers, not during render. */
function isFuture(timestamp: number) {
  return timestamp > Date.now();
}
type WatchMatch = { title: string; url: string; summary: string };
type WatchCheck = { checked: boolean; notified: boolean; reason: string; matchCount?: number; preview?: unknown };
const PUBLIC_WATCH_CONDITIONS = ["topic_watch", "publisher_feed", "mastodon_account", "bluesky_account"];

/** Keeps only returned matches with a title and an HTTPS citation. */
function previewMatches(value: unknown): WatchMatch[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    const match = item as Partial<WatchMatch> | null;
    if (!match || typeof match.title !== "string" || !match.title.trim() || typeof match.url !== "string") return [];
    let url: URL;
    try { url = new URL(match.url); } catch { return []; }
    if (url.protocol !== "https:") return [];
    return [{ title: match.title.trim(), url: url.href, summary: typeof match.summary === "string" ? match.summary.trim() : "" }];
  });
}
function matchLabel(condition: string | undefined, count: number, feedId?: string) {
  if (condition === 'publisher_feed' && feedId?.startsWith('wpcom:')) return `current WordPress.com post${count === 1 ? '' : 's'}`;
  if (condition === 'publisher_feed' && feedId?.startsWith('sec:')) return `current SEC filing${count === 1 ? '' : 's'}`;
  if (condition === 'publisher_feed' && feedId?.startsWith('ecb:')) return `current ECB observation${count === 1 ? '' : 's'}`;
  if (condition === 'publisher_feed' && feedId?.startsWith('openliga:')) return `current sports update${count === 1 ? '' : 's'}`;
  if (condition === 'publisher_feed' && feedId?.startsWith('youtube:')) return `current YouTube upload${count === 1 ? '' : 's'}`;
  if (condition === "publisher_feed") return `current TechCrunch feed item${count === 1 ? "" : "s"}`;
  if (condition === "mastodon_account") return `current public Mastodon status${count === 1 ? "" : "es"}`;
  if (condition === "bluesky_account") return `current public Bluesky post${count === 1 ? "" : "s"}`;
  return `current search-cited match${count === 1 ? "" : "es"}`;
}
function localMinute(timestamp: number) {
  const date = new Date(timestamp);
  return new Date(timestamp - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function Watches({ state, onError }: { state: State; onError: (message: string) => void }) {
  const [watches, setWatches] = useState<Watch[]>([]);
  const [watchListStatus, setWatchListStatus] = useState<"loading" | "loaded" | "error">("loading");
  const watchLoadSequence = useRef(0);
  const mounted = useRef(false);
  const [sourceId, setSourceId] = useState("");
  const [title, setTitle] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState("360");
  const [nextCheck, setNextCheck] = useState<{ id: string; previous: number; time: string; min: string } | null>(null);
  const [preview, setPreview] = useState<{ id: string; reason: string; count: number; matches: WatchMatch[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const sources = state.sources.filter(source => source.status === "ready" && source.accessStatus !== "revoked" && !["public-page", "apple-price", "gov-news", "mastodon-account", "bluesky-account"].includes(source.provider));
  const triggerReady = state.brief?.triggerReady === true;
  const deliveryReady = state.brief?.deliveryReady === true;
  const setupReady = triggerReady && deliveryReady;
  const setupMessage = state.brief == null
    ? "Delivery status is unavailable. Check the scheduled trigger and Telegram pairing in Settings."
    : !triggerReady && !deliveryReady
      ? "Set up the scheduled trigger and link Telegram for automatic updates."
      : !triggerReady
        ? "Set up the scheduled trigger for automatic updates."
        : !deliveryReady
          ? "Link Telegram for automatic updates."
          : "Trigger settings and Telegram pairing are present. Checks depend on the trigger running.";
  const monitorMessage = (watch: Watch): string | null => {
    switch (watch.monitorState) {
      case "rate_limited": return "The source is busy or has reached its request limit. Oron will retry when the watch is due.";
      case "subscription_pending": return watch.lastCheckError || "Waiting for YouTube to verify the subscription.";
      case "source_check_failed": return "The last source check failed. Oron will retry when the watch is due.";
      case "waiting_for_source": return "The source is unavailable. Check its connection before the next attempt.";
      case "delivery_failed": return "The last notification failed. Oron will retry when the watch is due.";
      case "delivery_uncertain": return "Delivery could not be confirmed. Check Telegram before retrying.";
      case "delivery_not_ready": return "Telegram delivery needs setup.";
      case "trigger_not_ready": return "The scheduled trigger needs setup.";
      case "quiet_hours_deferred": return "Automatic updates are held until quiet hours end.";
      case "sending": return "A notification is being sent.";
      default: return null;
    }
  };
  const loadWatches = async (sequence: number) => {
    try {
      const result = await request<{ followups: Watch[] }>("/api/followups");
      if (mounted.current && sequence === watchLoadSequence.current) {
        setWatches(result.followups.filter((item: Watch & { kind?: string }) => item.kind === "watch"));
        setWatchListStatus("loaded");
      }
    } catch (error) {
      if (mounted.current && sequence === watchLoadSequence.current) setWatchListStatus("error");
      throw error;
    }
  };
  const refresh = () => {
    const sequence = ++watchLoadSequence.current;
    setWatchListStatus("loading");
    return loadWatches(sequence);
  };
  useEffect(() => {
    mounted.current = true;
    const sequence = ++watchLoadSequence.current;
    const initialLoad = loadWatches(sequence);
    void initialLoad.catch(() => {
      if (mounted.current && sequence === watchLoadSequence.current) onError("Could not load watches.");
    });
    return () => {
      mounted.current = false;
      watchLoadSequence.current += 1;
    };
  }, [onError]);
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setNotice("");
    try {
      await request("/api/followups", { method: "POST", body: JSON.stringify({ title, sourceId, intervalMinutes: Number(intervalMinutes), kind: "watch" }) });
      setTitle(""); setSourceId(""); await refresh();
      setNotice(setupReady ? "Watch saved. Checks depend on the trigger running and the source refreshing." : "Watch saved. Complete delivery setup before automatic checks.");
    } catch (error) { onError(error instanceof Error ? error.message : "Could not create the watch."); }
    finally { setBusy(false); }
  };
  const change = async (id: string, action: "stop" | "snooze" | "resume" | "delete") => {
    if (busy) return;
    setBusy(true); setNotice("");
    try {
      const suffix = action === "delete" ? "" : `/${action}`;
      const result = await request<Watch | { ok: boolean }>(`/api/followups/${encodeURIComponent(id)}${suffix}`, { method: action === "delete" ? "DELETE" : "POST", ...(action === "delete" ? {} : { body: "{}" }) });
      const mayBeSending = action === "stop" && "monitorState" in result && result.monitorState === "sending";
      await refresh(); setNotice(action === "delete" ? "Watch deleted." : mayBeSending ? "Watch paused. A notification that had already started may still arrive." : `Watch ${action === "stop" ? "paused" : action === "resume" ? "resumed" : "snoozed for 24 hours"}.`);
    } catch (error) { onError(error instanceof Error ? error.message : "Could not update the watch."); }
    finally { setBusy(false); }
  };
  const schedule = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!nextCheck || busy) return;
    const time = new FormData(event.currentTarget).get("nextCheckTime");
    const dueAt = typeof time === "string" ? new Date(time).getTime() : NaN;
    if (!Number.isFinite(dueAt) || !isFuture(dueAt) || localMinute(dueAt) !== time) {
      onError("Choose a valid future time for the next check.");
      return;
    }
    setBusy(true); setNotice("");
    try {
      await request(`/api/followups/${encodeURIComponent(nextCheck.id)}/schedule`, {
        method: "POST",
        body: JSON.stringify({ dueAt, expectedDueAt: nextCheck.previous }),
      });
      setNextCheck(null);
      await refresh();
      setNotice(`Next automatic check scheduled for ${stamp(dueAt)}.`);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not update the next check.");
      await refresh().catch(() => undefined);
      setNextCheck(null);
    } finally { setBusy(false); }
  };
  const checkNow = async (id: string, sendDigest: boolean) => {
    if (busy || (sendDigest && !deliveryReady)) return;
    setBusy(true); setNotice("");
    if (preview?.id === id) setPreview(null);
    try {
      const result = await request<WatchCheck>(`/api/followups/${encodeURIComponent(id)}/check`, { method: "POST", body: JSON.stringify({ sendDigest }) });
      await refresh();
      const count = result.matchCount ?? 0;
      const watch = watches.find(watch => watch.id === id);
      const label = matchLabel(watch?.condition, count, watch?.feedId);
      if (!sendDigest) {
        if (result.checked) setPreview({ id, reason: result.reason, count, matches: previewMatches(result.preview) });
        setNotice(result.checked ? `Previewed ${count} ${label}. Nothing was sent to Telegram.` : `Watch was not checked. ${result.reason}`);
        return;
      }
      setNotice(result.notified
        ? `Checked now: sent a digest with ${count} ${label} to Telegram. These may not be new discoveries.`
        : result.checked
          ? `Checked now: ${count} ${label}. ${result.reason}`
          : `Watch was not checked. ${result.reason}`);
    } catch (error) { onError(error instanceof Error ? error.message : sendDigest ? "Could not check this watch now." : "Could not preview this watch."); }
    finally { setBusy(false); }
  };
  const stamp = (value?: number) => {
    if (!value || !Number.isFinite(new Date(value).getTime())) return "Not yet";
    return new Date(value).toLocaleString();
  };
  return <Card render={<section />} className="brief-schedule-card" aria-labelledby="watches-title">
    <div className="brief-schedule-head"><div><h2 id="watches-title">Source watches</h2><p>Get a Telegram update when a saved source changes.</p></div></div>
    <p>Watches compare saved snapshots. Connected sources need to refresh, and automatic updates need a working trigger and paired Telegram.</p>
    <p>Public research watch matches are search-cited and may not be new. Prices and availability are not directly verified.</p>
    <p role="status">{setupMessage}</p>
    <form onSubmit={create} className="brief-schedule-form">
      <label htmlFor="watch-title">Watch name</label>
      <Input id="watch-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={240} required placeholder="For example, scholarship updates" />
      <label htmlFor="watch-source">Saved source</label>
      <select id="watch-source" value={sourceId} onChange={event => setSourceId(event.target.value)} required disabled={!sources.length}>
        <option value="">Choose a ready source</option>
        {sources.map(source => <option key={source.id} value={source.id}>{source.title}</option>)}
      </select>
      <label htmlFor="watch-interval">Check interval</label>
      <select id="watch-interval" value={intervalMinutes} onChange={event => setIntervalMinutes(event.target.value)}>
        <option value="60">Every hour</option><option value="360">Every 6 hours</option><option value="1440">Daily</option><option value="10080">Weekly</option>
      </select>
      <p>Condition: the saved source content changes. The current snapshot becomes the baseline.</p>
      <Button type="submit" disabled={busy || !sources.length}>Start watching</Button>
      {!sources.length && <p>Add a ready source before creating a watch.</p>}
    </form>
    <p role="status" aria-live="polite">{notice}</p>
    {watchListStatus === "loading" ? <p role="status" aria-live="polite">Loading watches…</p>
      : watchListStatus === "error" ? <p role="alert">Could not load watches. <Button type="button" variant="outline" disabled={busy} onClick={() => { void refresh().catch(() => onError("Could not load watches.")); }}>Try again</Button></p>
      : watches.length ? <ul>{watches.map(watch => <li key={watch.id}>
      <strong>{watch.title}</strong> · {watch.status === "active" ? setupReady ? "Saved · waiting for checks" : "Saved · setup needed" : watch.status === "stopped" ? "Paused" : watch.status === "snoozed" ? "Snoozed" : watch.status}
      {watch.condition === "topic_watch" && <p>{watch.coverage || "Publicly indexed search results only."} {watch.evidenceLevel === "search_cited" ? "Search-cited matches; these may not be new." : ""}</p>}
      {watch.condition === "publisher_feed" && <p>{watch.coverage || watch.detail || (watch.feedId==='venue:vortex-london' ? 'Upcoming entries in the official Vortex Jazz Club calendar in London.' : watch.feedId?.startsWith('wpcom:') ? 'Latest 20 public posts from the selected WordPress.com blog.' : watch.feedId?.startsWith('sec:') ? 'Public reports from SEC EDGAR.' : watch.feedId?.startsWith('ecb:') ? 'Public observations from the European Central Bank.' : watch.feedId?.startsWith('openliga:') ? 'OpenLigaDB fixtures and verified scores for this team.' : watch.feedId?.startsWith('youtube:') ? 'Public YouTube uploads from the selected channel.' : 'TechCrunch RSS feed only.')} Current feed matches may not be new.</p>}
      {watch.condition === "mastodon_account" && <p>{watch.coverage || "Public statuses from this exact mastodon.social account; replies and boosts are excluded."} Current statuses may not be new. Older and deleted statuses may be missed.</p>}
      {watch.condition === "bluesky_account" && <p>{watch.coverage || "Public posts from this exact Bluesky account identity; replies and reposts are excluded."} Current posts may not be new. Older and deleted posts may be missed.</p>}
      <p>Last snapshot check: {stamp(watch.lastCheckedAt)} · Next check: {watch.status === "active" ? setupReady ? stamp(watch.dueAt) : "Waiting for setup" : watch.status === "snoozed" ? stamp(watch.snoozedUntil) : "Paused"}</p>
      {watch.condition === "topic_watch" && typeof watch.lastMatchCount === "number" && <p>Last check found {watch.lastMatchCount} current search-cited match{watch.lastMatchCount === 1 ? "" : "es"}.</p>}
      {watch.condition === "publisher_feed" && typeof watch.lastMatchCount === "number" && <p>Last check found {watch.lastMatchCount} {matchLabel(watch.condition, watch.lastMatchCount, watch.feedId)}.</p>}
      {watch.lastCheckAttemptAt && watch.monitorState === "source_check_failed" ? <p>Last attempt: {stamp(watch.lastCheckAttemptAt)}</p> : null}
      {monitorMessage(watch) && <p>{monitorMessage(watch)}</p>}
      {watch.stopReason && <p>{watch.stopReason}</p>}
      {PUBLIC_WATCH_CONDITIONS.includes(watch.condition || "") && watch.status === "active" && <>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void checkNow(watch.id, false)}>Preview matches</Button>{" "}
        <Button type="button" variant="outline" disabled={busy || !deliveryReady} aria-describedby={deliveryReady ? undefined : `watch-send-unavailable-${watch.id}`} onClick={() => void checkNow(watch.id, true)}>Check and send to Telegram</Button>{" "}
        {!deliveryReady && <p id={`watch-send-unavailable-${watch.id}`}>Sending is unavailable until Telegram delivery is set up. Preview still works.</p>}
        {preview?.id === watch.id && <div role="region" aria-label={`Preview for ${watch.title}`}>
          <p>Preview only, nothing was sent to Telegram. {preview.reason}</p>
          {preview.matches.length ? <ul>{preview.matches.map(match => <li key={match.url}>
            <strong>{match.title}</strong>
            <p><a href={match.url} target="_blank" rel="noopener noreferrer">{match.url}</a></p>
            {match.summary && <p>{match.summary}</p>}
          </li>)}</ul> : <p>{preview.count ? "No match details with an HTTPS citation were returned." : "No matches to show."}</p>}
          <Button type="button" variant="outline" disabled={busy} onClick={() => setPreview(null)}>Hide preview</Button>
        </div>}
      </>}
      {watch.status === "active" ? <><Button type="button" variant="outline" disabled={busy} onClick={() => void change(watch.id, "stop")}>Pause</Button>{" "}<Button type="button" variant="outline" disabled={busy} onClick={() => void change(watch.id, "snooze")}>Snooze 24h</Button></> : ["stopped", "snoozed"].includes(watch.status) ? <Button type="button" variant="outline" disabled={busy} onClick={() => void change(watch.id, "resume")}>Resume</Button> : null}{" "}
      {watch.status === "active" && typeof watch.dueAt === "number" && nextCheck?.id !== watch.id &&
        <Button type="button" variant="outline" disabled={busy} onClick={() => {
          const openedAt = Date.now();
          setNextCheck({ id: watch.id, previous: watch.dueAt!, time: localMinute(Math.max(openedAt + 2 * 60_000, watch.dueAt!)), min: localMinute(openedAt) });
        }}>Change next check</Button>}
      {nextCheck?.id === watch.id && <form className="brief-schedule-form" onSubmit={schedule}>
        <label htmlFor="next-watch-check">Next check time</label>
        <Input id="next-watch-check" name="nextCheckTime" type="datetime-local" required defaultValue={nextCheck.time} min={nextCheck.min} />
        <p>One-time change in {Intl.DateTimeFormat().resolvedOptions().timeZone}. Quiet hours still apply.</p>
        <div>
          <Button type="submit" disabled={busy}>Save next check</Button>{" "}
          <Button type="button" variant="outline" disabled={busy} onClick={() => setNextCheck(null)}>Cancel</Button>
        </div>
      </form>}
      <Button type="button" variant="outline" disabled={busy} onClick={() => void change(watch.id, "delete")}>Delete</Button>
    </li>)}</ul> : <p>No watches yet.</p>}
  </Card>;
}
