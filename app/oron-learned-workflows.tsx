"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CircleAlert, RefreshCw } from "lucide-react";
import { request } from "./oron-shared";

type LearnedWorkflow = { id: string; name: string; family: string; state: "candidate" | "verified" | "disabled"; successes: number; lastResult: string | null; updatedAt: number };

const STATE_LABEL: Record<LearnedWorkflow["state"], string> = { candidate: "Provisional", verified: "Verified", disabled: "Disabled" };
const RESULT_LABEL: Record<string, string> = { succeeded: "Last run completed and was checked", partial: "Last run completed only partly", failed: "Last run did not complete", needs_input: "Last run needed a detail", stale: "Last run stopped because context changed", cancelled: "Last run was cancelled" };

/** Agents: learned workflows with state, last result and a disable control (no internal IDs shown). */
export function LearnedWorkflows({ active }: { active: boolean }) {
  const [items, setItems] = useState<LearnedWorkflow[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  // Every list request and every completed mutation advances this version; a response is applied
  // only if no newer request or mutation happened since it started, so an older list can never
  // overwrite a successful disable.
  const version = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++version.current;
    setLoading(true); setError("");
    try {
      const { workflows } = await request<{ workflows: LearnedWorkflow[] }>("/api/workflows/templates");
      if (mine === version.current) setItems(workflows);
    } catch (reason) { if (mine === version.current) setError(reason instanceof Error ? reason.message : "Could not load learned workflows."); }
    finally { if (mine === version.current) setLoading(false); }
  }, []);
  useEffect(() => {
    if (!active) return;
    // Load after commit, outside the effect body (no synchronous setState in the effect).
    const timer = setTimeout(() => { void refresh(); }, 0);
    return () => clearTimeout(timer);
  }, [active, refresh]);

  const disable = useCallback(async (workflow: LearnedWorkflow) => {
    setBusyId(workflow.id); setError("");
    try {
      await request(`/api/workflows/templates/${encodeURIComponent(workflow.id)}/disable`, { method: "POST", body: "{}" });
      // Invalidate any list request started before the disable committed, then reload from the server.
      version.current++;
      setItems(current => current?.map(item => item.id === workflow.id ? { ...item, state: "disabled" } : item) ?? current);
      void refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not disable this workflow."); }
    finally { setBusyId(null); }
  }, [refresh]);

  return <section className="agents-section" aria-label="Learned workflows">
    <div className="agents-section__heading"><h2>Learned workflows</h2><button className="agents-quiet-button" type="button" disabled={loading} onClick={() => void refresh()} aria-label="Refresh learned workflows"><RefreshCw size={14} className={loading ? "agents-spin" : ""} />Refresh</button></div>
    <p className="agents-empty">Oron can reuse the steps of a request that worked before. Reuse still reads your sources fresh, and every email, calendar, task or Notion change still waits for you to approve the exact action.</p>
    {error && <div className="agents-error" role="alert"><CircleAlert size={17} /><span>{error}</span><button type="button" onClick={() => void refresh()}>Try again</button></div>}
    {items === null && loading && <p className="agents-empty" role="status">Loading learned workflows…</p>}
    {items !== null && !items.length && <p className="agents-empty">No learned workflows yet. They appear after a multi-step request completes and every step is checked, while learning is on.</p>}
    {items?.length ? <ul className="agents-learned-workflows">{items.map(item => <li key={item.id}>
      <div><strong>{item.name}</strong><small>{STATE_LABEL[item.state]}{item.state !== "disabled" ? ` · ${item.successes} checked ${item.successes === 1 ? "run" : "runs"}` : ""}{item.lastResult ? ` · ${RESULT_LABEL[item.lastResult] || "Last run recorded"}` : ""}</small>
        {item.state === "candidate" && <small>Provisional: Oron still plans each request and only uses these steps as a guide.</small>}</div>
      {item.state !== "disabled" && <button type="button" className="agents-quiet-button" disabled={busyId === item.id} onClick={() => void disable(item)}>{busyId === item.id ? "Disabling…" : "Disable"}</button>}
    </li>)}</ul> : null}
  </section>;
}
