"use client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ExternalLink, Monitor, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { JobView } from "@/lib/oron/computer/wire";
import { request, formatTime, Spinner } from "./oron-shared";

const STATUS: Record<JobView["status"], string> = { queued: "Waiting to start", running: "Looking", done: "Finished", blocked: "Stopped at a boundary", failed: "Failed", cancelled: "Cancelled", timed_out: "Ran out of time" };
const BLOCKER: Record<string, string> = { login: "The site asked for a sign-in", challenge: "The site asked for a verification", payment: "It reached a basket or payment step", off_scope: "The browser left the site", safety_check: "The model raised a safety check", policy: "An action outside the read-only rules was refused" };
const CLEANUP: Record<string, string> = { released: "Cloud computer removed", cleanup_failed: "Cloud computer not confirmed removed, it will be retried", creating: "Cloud computer starting", active: "Cloud computer running", failed: "Cloud computer did not start", none: "No cloud computer was used" };
const active = (job: JobView) => job.status === "queued" || job.status === "running";
const post = <T,>(action: string, body: unknown) => request<T>(`/api/computer/${action}`, { method: "POST", body: JSON.stringify(body) });

/** Cloud computer searches: status, what was seen, cancel, and sending opened product pages to ordinary Shopping checks. Hidden when the feature is off. */
export default function ComputerPanel({ onError, onNotice, onSession }: { onError: (e: string) => void; onNotice: (s: string) => void; onSession: (id: string) => void }) {
  const [enabled, setEnabled] = useState(false);
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [busy, setBusy] = useState("");
  const refresh = useCallback(() => request<{ jobs: JobView[] }>("/api/computer/jobs").then((data) => setJobs(data.jobs)).catch(() => undefined), []);
  useEffect(() => { void request<{ enabled: boolean }>("/api/computer/status").then((data) => { setEnabled(data.enabled); if (data.enabled) void refresh(); }).catch(() => undefined); }, [refresh]);
  const anyActive = jobs.some(active);
  useEffect(() => {
    if (!enabled) return;
    // A job started from chat appears here without a reload; a running one is followed more closely.
    const timer = window.setInterval(() => { void refresh(); }, anyActive ? 3000 : 10000);
    return () => window.clearInterval(timer);
  }, [enabled, anyActive, refresh]);
  async function run(label: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(label); onError("");
    try { await work(); } catch (error) { onError(error instanceof Error ? error.message : "Cloud computer request failed"); } finally { setBusy(""); void refresh(); }
  }
  const cancel = (job: JobView) => void run(`cancel:${job.id}`, async () => { await post("cancel", { id: job.id }); onNotice("Cancelled. The cloud computer is being removed"); });
  const verify = (job: JobView) => void run(`verify:${job.id}`, async () => {
    const result = await post<{ sessionId: string; results: { ok: boolean }[] }>("verify", { id: job.id });
    const sent = result.results.filter((item) => item.ok).length;
    onNotice(sent ? `Sent ${sent} product page${sent === 1 ? "" : "s"} to Shopping to be read` : "Shopping could not read those pages");
    onSession(result.sessionId);
  });
  if (!enabled || !jobs.length) return null;
  return (
    <section className="shopping-computer" data-testid="computer-panel" aria-label="Cloud computer searches">
      <h3><Monitor size={16} aria-hidden /> Cloud computer searches</h3>
      <ul>
        {jobs.map((job) => {
          const leads = job.result?.leads ?? [], sendable = leads.filter((lead) => lead.allowed && lead.observed);
          return <li key={job.id} data-testid="computer-job" data-status={job.status}>
            <div className="shopping-computer-head">
              <strong>{job.site}</strong> <Badge variant="outline">{STATUS[job.status]}</Badge> {active(job) && <Spinner />}
              <span className="muted">{formatTime(job.createdAt)}</span>
              {active(job) && <Button variant="ghost" size="sm" data-testid="computer-cancel" disabled={!!busy} onClick={() => cancel(job)}><X size={14} aria-hidden /> Cancel</Button>}
            </div>
            <p className="muted">{job.instruction}</p>
            {job.result?.blocker && <p data-testid="computer-blocker">{BLOCKER[job.result.blocker] ?? "It stopped"}. Oron leaves that to you.</p>}
            {job.error && <p>{job.error}</p>}
            {job.result?.summary && <p>The cloud computer reported: {job.result.summary}</p>}
            {leads.length > 0 && <>
              <p className="muted">These are unverified leads: titles and prices as the cloud computer reported them, not yet read by Shopping.</p>
              <ol>
                {leads.map((lead, index) => <li key={index} data-testid="computer-lead">
                  <Badge variant="outline">Unverified lead</Badge> {lead.title || "Untitled"} {lead.price && <span>({lead.price} reported)</span>}{" "}
                  {lead.allowed ? <a href={lead.url} target="_blank" rel="noreferrer noopener">Open page <ExternalLink size={12} aria-hidden /></a> : <span className="muted">Link not on {job.site}, not shown</span>}
                  {lead.allowed && !lead.observed && <span className="muted"> Page not opened by the cloud computer</span>}
                </li>)}
              </ol>
              {sendable.length > 0 && job.kind === "shopping_discovery" && !active(job) && <Button variant="outline" size="sm" className="secondary-button" data-testid="computer-verify" disabled={!!busy} onClick={() => verify(job)}>{busy === `verify:${job.id}` ? <Spinner /> : null} Check {sendable.length === 1 ? "this page" : `these ${Math.min(sendable.length, 4)} pages`} in Shopping</Button>}
            </>}
            {!active(job) && <p className="muted" data-testid="computer-cleanup">{CLEANUP[job.cleanup.status] ?? job.cleanup.status}</p>}
          </li>;
        })}
      </ul>
    </section>
  );
}
