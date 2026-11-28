"use client";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ExternalLink, Monitor, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { JobView } from "@/lib/oron/computer/wire";
import { request, formatTime, Spinner } from "./oron-shared";

const STATUS: Record<JobView["status"], string> = { queued: "Waiting to start", running: "Looking", awaiting_owner: "Waiting for you", done: "Finished", blocked: "Stopped at a boundary", failed: "Failed", cancelled: "Cancelled", timed_out: "Ran out of time" };
const BLOCKER: Record<string, string> = { login: "The site asked for a sign-in", challenge: "The site asked for a verification", payment: "It reached a basket or payment step", off_scope: "The browser left the site", safety_check: "The model raised a safety check", policy: "An action outside the read-only rules was refused" };
const CLEANUP: Record<string, string> = { released: "Cloud computer removed", cleanup_failed: "Cloud computer not confirmed removed, it will be retried", creating: "Cloud computer starting", active: "Cloud computer running", failed: "Cloud computer did not start", none: "No cloud computer was used" };
const active = (job: JobView) => job.status === "queued" || job.status === "running" || job.status === "awaiting_owner";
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
  // The private window address lives in this component's state only: never in storage, a URL of this app or a log.
  // It is opened by the owner's own click on a link (a tab opened after an awaited call is blocked), then forgotten.
  const [windows, setWindows] = useState<Record<string, { url: string; expiresAt: number }>>({});
  const forget = (id: string) => setWindows((all) => { const rest = { ...all }; delete rest[id]; return rest; });
  useEffect(() => {
    const soonest = Math.min(...Object.values(windows).map((item) => item.expiresAt));
    if (!Number.isFinite(soonest)) return;
    const timer = window.setTimeout(() => setWindows((all) => Object.fromEntries(Object.entries(all).filter(([, item]) => item.expiresAt > Date.now()))), Math.max(0, soonest - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [windows]);
  const openWindow = (job: JobView, mark: "open" | "checkout") => void run(`${mark}:${job.id}`, async () => {
    const result = await post<{ exposure: { url: string; expiresAt: number } }>(`handoff-${mark}`, { id: job.id });
    setWindows((all) => ({ ...all, [job.id]: result.exposure }));
  });
  const mark = (job: JobView, name: "resume" | "release", notice: string) => void run(`${name}:${job.id}`, async () => { forget(job.id); await post(`handoff-${name}`, { id: job.id }); onNotice(notice); });
  const readInShopping = (job: JobView) => void run(`read:${job.id}`, async () => {
    const result = await post<{ sessionId: string; ok: boolean; note: string }>("handoff-read", { id: job.id });
    onNotice(result.note || "Sent to Shopping"); onSession(result.sessionId);
  });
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
          const leads = job.result?.leads ?? [], sendable = leads.filter((lead) => lead.allowed && lead.observed), projection = job.result?.projection ?? null;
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
            {job.status === "awaiting_owner" && job.handoff && <div data-testid="computer-handoff" data-phase={job.handoff.phase}>
              <p>{job.handoff.note} Oron takes no screenshots and sends nothing to a model from here on.</p>
              {job.handoff.windowExpiresAt && <p className="muted">This step ends at {formatTime(job.handoff.windowExpiresAt)}; the cloud computer is removed by {formatTime(job.handoff.deadline)} at the latest.</p>}
              {job.handoff.phase === "waiting" && <Button variant="outline" size="sm" className="secondary-button" data-testid="handoff-open" disabled={!!busy} onClick={() => openWindow(job, "open")}>{busy === `open:${job.id}` ? <Spinner /> : null} Get the private sign-in window (once)</Button>}
              {job.handoff.phase === "sign_in" && <Button variant="outline" size="sm" className="secondary-button" data-testid="handoff-resume" disabled={!!busy} onClick={() => mark(job, "resume", "Window closed. Reading the product page")}>I am on the product page, close the window and read it</Button>}
              {job.handoff.phase === "resumed" && projection && !job.handoff.checkoutUsed && <Button variant="outline" size="sm" className="secondary-button" data-testid="handoff-checkout" disabled={!!busy} onClick={() => openWindow(job, "checkout")}>{busy === `checkout:${job.id}` ? <Spinner /> : null} Get the window again to check out myself (once)</Button>}
              {windows[job.id] && (job.handoff.phase === "sign_in" || job.handoff.phase === "checkout") && <p><a data-testid="handoff-link" href={windows[job.id].url} target="_blank" rel="noopener noreferrer" onClick={() => window.setTimeout(() => forget(job.id), 0)}>Open private window <ExternalLink size={12} aria-hidden /></a> <span className="muted">This link works once and only for you. {job.handoff.phase === "sign_in" ? "Sign in yourself, open the product page, then come back here." : "Paying is yours alone."}</span></p>}
              {" "}<Button variant="ghost" size="sm" data-testid="handoff-release" disabled={!!busy} onClick={() => mark(job, "release", "Released. The cloud computer is being removed")}>Finish and remove the cloud computer</Button>
            </div>}
            {projection && <div data-testid="computer-projection">
              <p><Badge variant="outline">Unverified reading</Badge> {projection.title}: {projection.priceText}{projection.variant.length > 0 && ` (${projection.variant.map((item) => `${item.name}: ${item.value}`).join(", ")})`}{projection.stockText && `, ${projection.stockText}`}{projection.deliveryText && `, ${projection.deliveryText}`}{projection.minimumText && `, minimum ${projection.minimumText}`}{projection.basketTotalText && `, basket total ${projection.basketTotalText}`}</p>
              <p className="muted">Read from the page you opened after signing in. Shopping has not checked it yet. <a href={projection.url} target="_blank" rel="noreferrer noopener">Open page <ExternalLink size={12} aria-hidden /></a></p>
              {job.kind === "shopping_discovery" && <Button variant="outline" size="sm" className="secondary-button" data-testid="handoff-read" disabled={!!busy} onClick={() => readInShopping(job)}>Check this reading in Shopping</Button>}
            </div>}
            {!active(job) && <p className="muted" data-testid="computer-cleanup">{CLEANUP[job.cleanup.status] ?? job.cleanup.status}{job.cleanup.verified === true ? ", confirmed by the provider" : job.cleanup.verified === false ? ", the provider still lists it" : ""}</p>}
          </li>;
        })}
      </ul>
    </section>
  );
}
