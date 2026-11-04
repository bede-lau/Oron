"use client";

import { useCallback, useEffect, useState } from "react";
import { HeartPulse, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { HealthView } from "@/lib/oron/health";

type ViewState = { status: "loading" } | { status: "error" } | { status: "ready"; data: HealthView };

function when(value: string | number | null) {
  if (value === null) return "Never";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Unavailable" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(parsed);
}

const LABEL: Record<HealthView["status"], string> = { ok: "All quiet", attention: "Needs attention", blocked: "Blocked" };

export default function OronHealth() {
  const [state, setState] = useState<ViewState>({ status: "loading" });
  const [retryKey, setRetryKey] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/health", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("health");
        const data = await response.json() as HealthView;
        if (!controller.signal.aborted) setState({ status: "ready", data });
      })
      .catch(() => { if (!controller.signal.aborted) setState({ status: "error" }); });
    return () => controller.abort();
  }, [retryKey]);
  const load = useCallback(() => { setState({ status: "loading" }); setRetryKey(key => key + 1); }, []);
  const dismiss = useCallback(async (id: string) => {
    await fetch(`/api/health/events/${encodeURIComponent(id)}/dismiss`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    load();
  }, [load]);

  return (
    <Card className="settings-card oron-health" data-testid="oron-health">
      <div className="oron-health__header">
        <h3><HeartPulse aria-hidden="true" size={18} /> Background health</h3>
        <Button type="button" variant="ghost" size="sm" onClick={load} aria-label="Refresh health"><RefreshCw aria-hidden="true" size={16} /></Button>
      </div>
      {state.status === "loading" && <p>Checking…</p>}
      {state.status === "error" && <p>Health is unavailable right now.</p>}
      {state.status === "ready" && (
        <>
          <p data-status={state.data.status}><strong>{LABEL[state.data.status]}</strong> · checked {when(state.data.checkedAt)}</p>
          <dl className="oron-health__grid">
            <div><dt>Last tick</dt><dd>{when(state.data.scheduler.lastTick)}</dd></div>
            <div><dt>Email monitoring</dt><dd>{state.data.proactiveEmail.status} · Gmail {state.data.proactiveEmail.connectionStatus} · last successful poll {when(state.data.proactiveEmail.lastSuccessAt)}{state.data.proactiveEmail.queued ? ` · ${state.data.proactiveEmail.queued} queued` : ""}</dd></div>
            <div><dt>Jobs</dt><dd>{state.data.jobs.active} active · {state.data.jobs.uncertainRuns} unconfirmed</dd></div>
            <div><dt>Telegram</dt><dd>{state.data.telegram.linked ? "Linked" : "Not linked"} · {state.data.telegram.exhausted} exhausted</dd></div>
            <div><dt>Workflows waiting</dt><dd>{state.data.workflows.waiting}</dd></div>
            <div><dt>Browser devices</dt><dd>{state.data.browser.pairedDevices}</dd></div>
            <div><dt>Events</dt><dd>{state.data.events.total} · {state.data.events.counts.dead_letter} dead letters</dd></div>
          </dl>
          {state.data.issues.length > 0 && (
            <ul className="oron-health__issues">
              {state.data.issues.map(issue => (
                <li key={issue.code} data-severity={issue.severity}>
                  <strong>{issue.message}</strong>
                  <span>{issue.recovery}</span>
                </li>
              ))}
            </ul>
          )}
          {state.data.deadLetters.length > 0 && (
            <ul className="oron-health__dead-letters">
              {state.data.deadLetters.map(event => (
                <li key={event.id}>
                  <code>{event.type}</code> <span>{event.key}</span> <small>{event.reason ?? ""} · {when(event.updatedAt)}</small>
                  <Button type="button" variant="ghost" size="sm" onClick={() => void dismiss(event.id)}>Dismiss</Button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
