"use client";

import { useEffect, useState } from "react";
import { request } from "./oron-shared";
import type { bankSandboxStatus, sandboxBankOverview } from "@/lib/oron/bank-sandbox";

type Status = Awaited<ReturnType<typeof bankSandboxStatus>>;
type Overview = Awaited<ReturnType<typeof sandboxBankOverview>>;

function amount(value: number | null, currency: string | null) {
  if (value === null) return "Unavailable";
  return currency ? `${value.toLocaleString()} ${currency}` : `${value.toLocaleString()} (currency unavailable)`;
}

export function BankSandbox() {
  const [status, setStatus] = useState<Status | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [review, setReview] = useState<Overview['candidates'][number] | null>(null);
  const [localDue, setLocalDue] = useState("");
  const [receipt, setReceipt] = useState("");
  useEffect(() => {
    let current = true;
    void request<Status>("/api/bank-sandbox").then(value => { if (current) setStatus(value); }).catch(() => {});
    return () => { current = false; };
  }, []);
  if (!status || (!status.configured && status.stage === "disconnected")) return null;

  async function act(operation: "start" | "finish" | "overview" | "disconnect" | "abandon", reviewRecurring=false) {
    if (busy || !status) return;
    if (operation === 'abandon' && !window.confirm('Discard this unresolved setup in Oron? Plaid may have created a sandbox Item that Oron cannot remove.')) return;
    setBusy(true);
    setError("");
    setOverview(null);setReview(null);setReceipt('');setLocalDue('');
    try {
      const path = "/api/bank-sandbox/" + operation;
      if (operation === "overview") setOverview(await request<Overview>(path, { method: "POST", body: JSON.stringify({reviewRecurring}) }));
      else setStatus(await request<Status>(path, { method: "POST", body: operation === "abandon" ? JSON.stringify({abandonId:status.abandonId}) : "{}" }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not reach the test bank.");
      try { setStatus(await request<Status>("/api/bank-sandbox")); } catch {}
    } finally { setBusy(false); }
  }
  async function confirmReminder() {
    if(busy || !review || !localDue)return;
    const dueAt=new Date(localDue).getTime();
    if(!Number.isSafeInteger(dueAt)||dueAt<=Date.now()){setError('Choose a future local date and time.');return;}
    setBusy(true);setError('');
    try {
      const saved=await request<{dueAt:number}>('/api/bank-sandbox/review-reminder',{method:'POST',body:JSON.stringify({reviewToken:review.reviewToken,dueAt,confirmed:true})});
      setReceipt('Reminder saved for '+new Date(saved.dueAt).toLocaleString()+'. Manage it in Agents.');setReview(null);
    }catch(reason){setError(reason instanceof Error?reason.message:'The reminder could not be verified.');}finally{setBusy(false);}
  }
  return <section aria-label="Test bank" className="settings-card">
    <h3>Test bank</h3><p>Plaid Sandbox uses simulated accounts. Oron can read account balances and recent transactions.</p>
    {status.stage === "disconnected" && <button type="button" disabled={busy} onClick={() => void act("start")}>Connect a test bank</button>}
    {status.stage === "pending" && <>
      {status.link && <a href={status.link} target="_blank" rel="noreferrer">Choose an account on Plaid</a>}
      <button type="button" disabled={busy} onClick={() => void act("finish")}>Check connection</button>
      <button type="button" disabled={busy} onClick={() => void act("disconnect")}>Cancel setup</button>
    </>}
    {status.stage === "opening" && <button type="button" disabled={busy} onClick={() => void act("start")}>Retry setup</button>}
    {status.stage === "exchanging" && <><p role="status">Waiting for Plaid to confirm the token exchange.</p><button type="button" disabled={busy} onClick={() => void act("finish")}>Check exchange status</button></>}
    {status.stage === "exchange_unknown" && <><p role="status">Plaid may have created a sandbox connection. Oron has no access token to verify or remove it.{status.reference && " Plaid session reference: " + status.reference}</p>
      <button type="button" disabled={busy} onClick={() => void act("abandon")}>Abandon this unresolved setup</button></>}
    {status.stage === "restart_required" && <><p>Plaid rejected or expired the one-use token.</p><button type="button" disabled={busy} onClick={() => void act("start")}>Start a new test connection</button></>}
    {status.stage === "reauth_required" && <p role="status">Plaid requires renewed permission. Disconnect this test bank, then link it again.</p>}
    {status.stage === "connected" && <button type="button" disabled={busy} onClick={() => void act("overview")}>Read 30 days of test accounts</button>}
    {status.stage==='connected' && <button type="button" disabled={busy} onClick={()=>void act('overview',true)}>Review 90 days for repeating charges</button>}
    {["connected","reauth_required","disconnecting"].includes(status.stage) && <button type="button" disabled={busy} onClick={() => void act("disconnect")}>Disconnect test bank</button>}
    {error && <p role="alert">{error}</p>}
    {receipt && <p role="status">{receipt}</p>}
    {overview && <div aria-live="polite">
      <p>{overview.source} · Retrieved {new Date(overview.checkedAt).toLocaleString()}</p>
      <ul>{overview.accounts.map((a,i) => <li key={i}>{a.name} · {a.balanceKind} {amount(a.balance,a.currency)} · {a.asOf ? "Balance as of " + new Date(a.asOf).toLocaleString() + (overview.checkedAt-Date.parse(a.asOf)>72*3_600_000?' · older than 72 hours':'') : "Balance update time unavailable"}</li>)}</ul>
      <p>{overview.start} to {overview.end} · Showing {overview.transactions.length} of {overview.total} transactions. Positive amounts are money out of the account. Negative amounts are money in.</p>
      {overview.gaps.length>0 && <p>Incomplete coverage. {overview.gaps.join(' ')}</p>}
      {overview.reviewRecurring && <section aria-label="Possible repeating charges">
        <h4>Possible repeating charges</h4>
        <p>{overview.freshness.asOf?'Last successful bank update '+new Date(overview.freshness.asOf).toLocaleString()+'.':'Bank update time unavailable.'} Read {overview.pages} {overview.pages===1?'page':'pages'}. The bank may supply less history than the requested window. Charges without a verified merchant, account, date and currency cannot qualify.</p>
        {!overview.complete || overview.freshness.state!=='recent' ? <p>Review needs complete pages and a bank update in the last 72 hours.</p> : !overview.candidates.length ? <p>No pattern qualified in the returned transactions.</p> : <p>These are estimates from at least three posted outflows in the same account and currency. A future charge or subscription has not been confirmed.</p>}
        {overview.candidates.map(c=><div key={c.reviewToken}><strong>{c.merchant}</strong> · {c.accountName} · estimated {c.cadence}
          <ul>{c.evidence.map(e=><li key={e.date}>{e.date} · {amount(e.amount,c.currency)}</li>)}</ul>
          <p>Estimated next date {c.estimatedNext}</p>
          <button type="button" disabled={busy} onClick={()=>{setReview(c);setLocalDue('');setReceipt('');}}>Review a bill reminder for {c.merchant}</button>
        </div>)}
        {review && <div><h5>Review a one-off reminder</h5><p>For the possible {review.merchant} pattern. The saved reminder contains only “Review a possible recurring expense”. It stays in Agents after the bank disconnects. Scheduled delivery uses your paired Telegram when configured.</p>
          <label>Reminder time ({Intl.DateTimeFormat().resolvedOptions().timeZone}) <input type="datetime-local" value={localDue} onChange={e=>setLocalDue(e.target.value)} /></label>
          <button type="button" disabled={busy||!localDue} onClick={()=>void confirmReminder()}>Confirm one-off reminder</button>
          <button type="button" disabled={busy} onClick={()=>setReview(null)}>Cancel review</button>
        </div>}
      </section>}
      <ul>{overview.transactions.map((t,i) => <li key={i}>{t.date} · {t.name} · {amount(t.amount,t.currency)}{t.category && " · " + t.category}{t.pending && " · pending"}</li>)}</ul>
    </div>}
  </section>;
}
