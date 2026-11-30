"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ComputerReadReceipt } from "@/lib/oron/computer/verification";
import type { JobView } from "@/lib/oron/computer/wire";
import { request } from "./oron-shared";

const statusText: Record<string, string> = {
  queued: "Waiting to start", running: "Reading the page", done: "Finished reading",
  blocked: "The browser stopped", cancelled: "Search cancelled", failed: "Search failed", timed_out: "The search timed out",
};
const blockers: Record<string, string> = {
  login: "The shop asked for sign-in.", challenge: "The shop asked for verification.",
  payment: "The browser reached checkout.", off_scope: "The browser reached a page outside this search.",
  policy: "The browser reached an action it cannot take.", safety_check: "The browser paused for a safety check.",
};
const active = (job: JobView) => job.status === "queued" || job.status === "running";

export function ComputerJobCard({ jobId }: { jobId: string }) {
  const [job, setJob] = useState<JobView | null>(null);
  const [receipt, setReceipt] = useState<ComputerReadReceipt | null>(null);
  const [issue, setIssue] = useState("");
  const [checking, setChecking] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let verificationRequested = false;
    const { signal } = controller;
    async function refresh() {
      try {
        const status = await request<{ job: JobView; receipt?: ComputerReadReceipt }>(`/api/computer/job?id=${encodeURIComponent(jobId)}`, { signal });
        if (signal.aborted) return;
        setJob(status.job);
        if (status.receipt) setReceipt(status.receipt);
        if (status.job.kind === "shopping_discovery" && status.job.status === "done" && !status.receipt && !verificationRequested) {
          verificationRequested = true;
          setChecking(true);
          try {
            const result = await request<{ receipt: ComputerReadReceipt }>("/api/computer/verify-read", {
              method: "POST", body: JSON.stringify({ id: jobId }), signal,
            });
            if (!signal.aborted) setReceipt(result.receipt);
          } catch {
            if (!signal.aborted) setIssue("Shopping couldn’t verify this result.");
          } finally { if (!signal.aborted) setChecking(false); }
        }
        if (!signal.aborted && (active(status.job) || status.job.cleanup.status === "cleanup_failed" || status.job.cleanup.status === "active")) {
          timer = window.setTimeout(() => void refresh(), active(status.job) ? 2_500 : 10_000);
        }
      } catch {
        if (!signal.aborted) setIssue("The browser job status is unavailable.");
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [jobId]);

  async function cancel() {
    setCancelling(true);
    try {
      const updated = await request<{ job: JobView }>("/api/computer/cancel", { method: "POST", body: JSON.stringify({ id: jobId }) });
      setJob(updated.job);
    } catch { setIssue("Oron couldn’t confirm cancellation."); }
    finally { setCancelling(false); }
  }

  const verified = receipt?.checks.filter(check => check.state === "verified") ?? [];
  return <section aria-label="Browser search" data-testid="chat-computer-job">
    <p role="status">{job ? statusText[job.status] ?? job.status : "Checking browser status"}{checking ? ". Verifying product pages…" : ""}</p>
    {job && active(job) && <Button size="sm" variant="outline" disabled={cancelling} onClick={() => void cancel()}>Cancel browser search</Button>}
    {job?.result?.blocker && <p>{blockers[job.result.blocker] ?? "The browser could not continue."}</p>}
    {job?.kind === "general" && job.status === "done" && job.result?.summary && <p>{job.result.summary}</p>}
    {verified.length > 0 && <ul aria-label="Verified product pages">
      {verified.map(item => <li key={item.url}>
        <a href={item.url} target="_blank" rel="noreferrer">{item.title}</a>
        {" · "}{new Intl.NumberFormat("en-GB", { style: "currency", currency: item.price.currency }).format(item.price.amount)}
        {item.selected.length > 0 && <> · {item.selected.map(option => `${option.name}: ${option.value}`).join(", ")}</>}
      </li>)}
    </ul>}
    {receipt && verified.length === 0 && <p>Shopping couldn’t confirm a product and price from this search.</p>}
    {receipt && verified.length > 0 && verified.length < receipt.checks.length && <p>Some results could not be confirmed.</p>}
    {job?.cleanup.status === "cleanup_failed" && <p>Browser cleanup is still pending.</p>}
    {job?.cleanup.status === "released" && <p>Sandbox destroyed.</p>}
    {issue && <p role="status">{issue}</p>}
  </section>;
}
