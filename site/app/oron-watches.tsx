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
  monitorState?: string;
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
  const checkNow = async (id: string) => {
    if (busy) return;
    setBusy(true); setNotice("");
    try {
      const result = await request<{ checked: boolean; notified: boolean; reason: string; matchCount?: number }>(`/api/followups/${encodeURIComponent(id)}/check`, { method: "POST", body: JSON.stringify({ sendDigest: true }) });
      await refresh();
      const count = result.matchCount ?? 0;
      const condition = watches.find(watch => watch.id === id)?.condition;
      const label = condition === "publisher_feed" ? "current TechCrunch feed item" : condition === "mastodon_account" ? "current public Mastodon status" : condition === "bluesky_account" ? "current public Bluesky post" : "current search-cited match";
      setNotice(result.notified
        ? `Checked now: sent a digest with ${count} ${label}${count === 1 ? "" : label === "current TechCrunch feed item" ? "s" : "es"} to Telegram. These may not be new discoveries.`
        : result.checked
          ? `Checked now: ${count} ${label}${count === 1 ? "" : label === "current TechCrunch feed item" ? "s" : "es"}. ${result.reason}`
          : `Watch was not checked. ${result.reason}`);
    } catch (error) { onError(error instanceof Error ? error.message : "Could not check this watch now."); }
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
      {watch.condition === "publisher_feed" && <p>{watch.coverage || "TechCrunch RSS feed only."} Current feed matches may not be new.</p>}
      {watch.condition === "mastodon_account" && <p>{watch.coverage || "Public statuses from this exact mastodon.social account; replies and boosts are excluded."} Current statuses may not be new. Older and deleted statuses may be missed.</p>}
      {watch.condition === "bluesky_account" && <p>{watch.coverage || "Public posts from this exact Bluesky account identity; replies and reposts are excluded."} Current posts may not be new. Older and deleted posts may be missed.</p>}
      <p>Last snapshot check: {stamp(watch.lastCheckedAt)} · Next check: {watch.status === "active" ? setupReady ? stamp(watch.dueAt) : "Waiting for setup" : watch.status === "snoozed" ? stamp(watch.snoozedUntil) : "Paused"}</p>
      {watch.condition === "topic_watch" && typeof watch.lastMatchCount === "number" && <p>Last check found {watch.lastMatchCount} current search-cited match{watch.lastMatchCount === 1 ? "" : "es"}.</p>}
      {watch.condition === "publisher_feed" && typeof watch.lastMatchCount === "number" && <p>Last check found {watch.lastMatchCount} current TechCrunch feed item{watch.lastMatchCount === 1 ? "" : "s"}.</p>}
      {watch.lastCheckAttemptAt && watch.monitorState === "source_check_failed" ? <p>Last attempt: {stamp(watch.lastCheckAttemptAt)}</p> : null}
      {monitorMessage(watch) && <p>{monitorMessage(watch)}</p>}
      {watch.stopReason && <p>{watch.stopReason}</p>}
      {["topic_watch", "publisher_feed", "mastodon_account", "bluesky_account"].includes(watch.condition || "") && watch.status === "active" && <Button type="button" variant="outline" disabled={busy} onClick={() => void checkNow(watch.id)}>{watch.condition === "mastodon_account" ? "Check now and send current statuses" : watch.condition === "bluesky_account" ? "Check now and send current posts" : "Check now and send current matches"}</Button>}{["topic_watch", "publisher_feed", "mastodon_account", "bluesky_account"].includes(watch.condition || "") && watch.status === "active" ? " " : null}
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
