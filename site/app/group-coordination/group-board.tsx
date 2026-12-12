"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import SharedTasks from './shared-tasks';
import GroupQuestionPanel, {GroupAnswerFacts, validGroupAnswerFacts, type GroupAnswerFactsValue} from './group-question-panel';
import type {GroupTaskOperation} from '@/lib/oron/group-tasks';
import type { GroupView, MeetingFormat } from "@/lib/oron/group-coordination";

const api = "/api/group-coordination";
const calendarApi = "/api/student-workspace/google-calendar";
const eventApi = "/api/student-workspace/google-event";
const calendarReviewPage = "/#student-google-calendar";
const existingCalendarReview = "You already have an event review in progress. Continue it in your private Google Calendar workspace before starting another.";
const inputClass = "min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm";
type Operation = { operation: "join" | "decline" | "leave" | "withdraw-availability" }
  | { operation:"withdraw-availability-window";start:number;end:number }
  | { operation: "set-meeting-format"; format: MeetingFormat | null }
  | { operation:"set-plan-notices"; enabled:boolean }
  | { operation:"clear-plan-notices" }
  | { operation:"set-telegram-notices"; enabled:boolean; binding?:string }
  | { operation:"reschedule-plan"; planId:string;start:number;end:number;format?:PlanFormat;place?:string }
  | { operation: "share-availability"; start: number; end: number }
  | { operation: "propose-plan"; title: string; start: number; end: number;format:PlanFormat;place?:string }
  | { operation: "accept-plan" | "unavailable-plan" | "withdraw-plan" | "withdraw-plan-vote" | "export-plan"; planId: string }
  | { operation:"offer-ownership";participant:string }
  | { operation:"accept-ownership"|"cancel-ownership";handoffId:string }
  | GroupTaskOperation
  | { operation: "invite" | "revoke"; participant: string };
const deliveryText={queued:'Telegram queued',deferred:'Waiting for your delivery hours',sent:'Delivered to your linked Telegram',failed:'Telegram delivery failed',uncertain:'Telegram delivery unconfirmed',cancelled:'Telegram delivery cancelled'};
const noticeText={
  proposed:"A member proposed a plan.",
  "time-changed":"The proposer changed the time. Review the new time before accepting again.",
  "details-changed":"The proposer changed plan details. Review the current plan before accepting again.",
  accepted:"A member accepted the plan.",
  agreed:"Everyone agreed to the plan.",
  "vote-withdrawn":"A member withdrew their acceptance.",
  "response-changed":"A member changed their response to the proposed time.",
  withdrawn:"The proposed plan was withdrawn.",
};
const formatLabels = {
  online: "Online",
  "in-person": "In person",
  either: "Either works",
} satisfies Record<MeetingFormat, string>;
type PlanFormat=Exclude<MeetingFormat,'either'>;
const planFormatLabels={online:'Online','in-person':'In person'} satisfies Record<PlanFormat,string>;
type PlanDetails={format?:PlanFormat;place?:string};
function planDetails(plan:unknown):PlanDetails{
 if(!plan||typeof plan!=='object')return {};
 const value=plan as Record<string,unknown>,format=value.format;
 return {...(format==='online'||format==='in-person'?{format}:{}),...(typeof value.place==='string'?{place:value.place}:{})};
}
type Closed = { access: "left" | "declined" };
type OwnerHandoff={id:string;from:string;to:string;expiresAt:number};
type SharedAnswerSnapshot={id:string;createdAt:number}&GroupAnswerFactsValue;
function validSharedAnswer(value:unknown):value is SharedAnswerSnapshot{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>;
 return typeof row.id==='string'&&Number.isSafeInteger(row.createdAt)&&validGroupAnswerFacts(row);
}
function ownerHandoff(value:unknown):OwnerHandoff|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const row=value as Record<string,unknown>;
 return typeof row.id==='string'&&typeof row.from==='string'&&typeof row.to==='string'&&typeof row.expiresAt==='number'&&Number.isSafeInteger(row.expiresAt)?{id:row.id,from:row.from,to:row.to,expiresAt:row.expiresAt}:null;
}
const selfMembership = (input: Operation | undefined) => input?.operation === "join" || input?.operation === "decline" || input?.operation === "leave";
const ownershipOperation=(input:Operation|undefined)=>input?.operation==='offer-ownership'||input?.operation==='accept-ownership'||input?.operation==='cancel-ownership';
function closed(value: unknown): value is Closed {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { access } = value as Record<string, unknown>;
  return access === "left" || access === "declined";
}
function groupView(value: unknown, expectedId: string): value is GroupView {
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const row=value as Record<string,unknown>;
  if(row.id!==expectedId||typeof row.title!=='string'||typeof row.revision!=='string'||!['invited','owner','member'].includes(String(row.access)))return false;
  if(row.access==='invited')return row.expiresAt===undefined||typeof row.expiresAt==='number';
  return Array.isArray(row.members)&&Array.isArray(row.tasks)&&Array.isArray(row.overlap)&&Array.isArray(row.notices)&&typeof row.noticesEnabled==='boolean'&&typeof row.telegramEligible==='boolean'&&typeof row.telegramEnabled==='boolean'&&"plan" in row&&(row.sharedAnswer===undefined||validSharedAnswer(row.sharedAnswer));
}
function confirmedMembership(input: Operation, result: unknown, expectedId: string): GroupView | Closed | null {
  if (input.operation === "join") return groupView(result, expectedId) && result.access === "member" ? result : null;
  return closed(result) && result.access === (input.operation === "leave" ? "left" : "declined") ? result : null;
}

function timeRange(window: {start: number; end: number}) {
  const utc = (value: number) => new Date(value).toISOString().slice(0, 16).replace("T", " ");
  return `${utc(window.start)} to ${utc(window.end)} UTC`;
}

class GroupRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

async function requestGroup<T>(path: string, input?: object): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store",
    ...(input ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) } : {}),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : "The group request could not be completed.";
    throw new GroupRequestError(response.status, error);
  }
  if (!data || typeof data !== "object") throw new Error("The group returned no information.");
  return data as T;
}

export function GroupStart() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    pending.current = true;
    const title = String(new FormData(event.currentTarget).get("title") ?? "");
    setBusy(true);
    setError("");
    try {
      const group = await requestGroup<GroupView>(api, { title });
      window.location.assign(`/group-coordination/${encodeURIComponent(group.id)}`);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "I couldn’t create the group.");
      setBusy(false);
      pending.current = false;
    }
  }
  return <form className="space-y-3" onSubmit={create}>
    <label className="block text-sm font-medium" htmlFor="group-name">Group name</label>
    <div className="flex flex-wrap items-center gap-2">
      <input className={inputClass} id="group-name" name="title" required maxLength={100} />
      <Button type="submit" disabled={busy}>{busy ? "Creating…" : "Create group"}</Button>
    </div>
    {error && <p role="alert">{error}</p>}
  </form>;
}

export function GroupBoard({ initial, actor }: { initial: GroupView; actor: string }) {
  const [view, setView] = useState<GroupView | null>(initial);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [calendarBusy, setCalendarBusy] = useState(false);
  const [proposalFormat,setProposalFormat]=useState<PlanFormat|''>('');
  const [rescheduleFormat,setRescheduleFormat]=useState<{planId:string;format:PlanFormat|''}|null>(null);
  const [ownershipRecipient,setOwnershipRecipient]=useState('');
  const [ownershipReview,setOwnershipReview]=useState<string|null>(null);
  const [membershipRecovery, setMembershipRecovery] = useState(false);
  const pending = useRef(false);
  const path = `${api}/${encodeURIComponent(initial.id)}`;
  const requestVersion=useRef(0);
  const reconcileMembership = useCallback(async (currentRequest: number) => {
    try{
      const latest=await requestGroup<unknown>(path);
      if(requestVersion.current!==currentRequest)return false;
      if(!groupView(latest, initial.id))throw Error('The group returned no current membership.');
      setView(latest);setMembershipRecovery(false);setError('');
      return true;
    }catch(reason){
      if(requestVersion.current!==currentRequest)return false;
      if(reason instanceof GroupRequestError&&[401,403,404].includes(reason.status)){
        setView(null);setMembershipRecovery(false);setError('This group or invitation is no longer available to this account.');
      }else{
        setView(null);setMembershipRecovery(true);setError('We couldn’t confirm that change. Check the current group status.');
      }
      return false;
    }
  },[initial.id,path]);

  const run = useCallback(async (input?: Operation & { revision: string }) => {
    if (pending.current) return false;
    const currentRequest=++requestVersion.current;
    pending.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    const recover = () => {
      setView(null);
      setMembershipRecovery(true);
      return reconcileMembership(currentRequest);
    };
    try {
      if (!input && membershipRecovery) return await reconcileMembership(currentRequest);
      const result = await requestGroup<GroupView | Closed | {calendar: string}>(path, input);
      if(input&&ownershipOperation(input)){
        if(requestVersion.current!==currentRequest)return false;
        if(groupView(result,initial.id)){
          const current=ownerHandoff((result as unknown as Record<string,unknown>).ownerHandoff);
          const confirmed=input.operation==='offer-ownership'?result.access==='owner'&&current?.to===input.participant:
            input.operation==='accept-ownership'?result.access==='owner'&&!current:!current;
          setView(result);setMembershipRecovery(false);
          if(confirmed)return true;
        }
        const latest=await requestGroup<unknown>(path);
        if(requestVersion.current!==currentRequest)return false;
        if(!groupView(latest,initial.id))throw Error("The group returned no current ownership state.");
        setView(latest);setMembershipRecovery(false);setError("The ownership handoff changed. Current membership is refreshed. Review it before responding.");
        return false;
      }
      if(input && selfMembership(input)){
        const confirmed = confirmedMembership(input, result, initial.id);
        if (!confirmed) return await recover();
        setMembershipRecovery(false);
        if ("title" in confirmed) setView(confirmed);
        else {
          setView(null);
          setMessage(confirmed.access === "left" ? "You left the group." : "You declined the invitation.");
        }
      } else if ("calendar" in result) {
        const url = URL.createObjectURL(new Blob([result.calendar], {type:"text/calendar;charset=utf-8"}));
        const link = document.createElement("a");
        link.href = url;
        link.download = "oron-group-plan.ics";
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        setMessage("Calendar file downloaded. Open it to review and add the plan to your calendar.");
      } else if (closed(result)) {
        setView(null);
        setMessage(result.access === "left" ? "You left the group." : "You declined the invitation.");
      } else if (groupView(result, initial.id)) {
        setView(result);
        setMembershipRecovery(false);
      } else throw new Error("The group returned no current membership.");
      return true;
    } catch (reason) {
      if(input&&ownershipOperation(input)){
        try{
          const latest=await requestGroup<unknown>(path);
          if(requestVersion.current!==currentRequest)return false;
          if(!groupView(latest,initial.id))throw Error("The group returned no current ownership state.");
          const current=ownerHandoff((latest as unknown as Record<string,unknown>).ownerHandoff);
          setView(latest);setMembershipRecovery(false);
          if(input.operation==='accept-ownership'&&latest.access==='owner'&&!current){setError("");setMessage("You now own this group. The former owner remains a member.");return true;}
          if(input.operation==='offer-ownership'&&latest.access==='owner'&&current?.to===input.participant){setError("");setMessage("Ownership handoff offered. It takes effect only if the selected member accepts.");return true;}
          if(input.operation==='cancel-ownership'&&!current){setError("");setMessage("This ownership handoff is no longer open.");return false;}
          setError(reason instanceof GroupRequestError&&reason.status===404?"This ownership handoff is no longer available. Current membership is refreshed.":"We couldn’t confirm that ownership handoff. Current membership is refreshed; review it before trying again.");
          return false;
        }catch(readError){
          if(requestVersion.current!==currentRequest)return false;
          if(readError instanceof GroupRequestError&&[401,403,404].includes(readError.status)){
            setView(null);setMembershipRecovery(false);setError("This group or invitation is no longer available to this account.");
          }else{
            setView(null);setMembershipRecovery(true);setError("We couldn’t confirm that ownership handoff. Check the current group status.");
          }
          return false;
        }
      }
      if (selfMembership(input)) return await recover();
      if (reason instanceof GroupRequestError && [401, 403, 404].includes(reason.status)) {
        setView(null);
        setMembershipRecovery(false);
        setError("This group or invitation is no longer available to this account.");
      } else if (reason instanceof GroupRequestError && reason.status===409 && input?.operation==="withdraw-availability-window") {
        try {
          const latest=await requestGroup<GroupView>(path);
          if(requestVersion.current===currentRequest && "title" in latest)setView(latest);
          setError("The group changed. Current windows are refreshed. Review them before withdrawing a window.");
        } catch {
          setError("The group changed. Refresh the group before choosing a window to withdraw.");
        }
      } else if (reason instanceof GroupRequestError && reason.status===409 && input && ['propose-plan','reschedule-plan','accept-plan','unavailable-plan','withdraw-plan','withdraw-plan-vote'].includes(input.operation)) {
        try {
          const latest=await requestGroup<GroupView>(path);
          if(requestVersion.current===currentRequest && "title" in latest)setView(latest);
          setError("The plan changed. Current details are refreshed. Review them before responding.");
        } catch {
          setError("The plan changed. Refresh the group before responding.");
        }
      } else setError(reason instanceof Error ? reason.message : "I couldn’t refresh the group.");
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, [initial.id, membershipRecovery, path, reconcileMembership]);

  const hasAccess = view !== null&&!membershipRecovery;
  const refreshAfterShare=useCallback(async()=>{if(await run())setMessage('Shared with current group members.');},[run]);
  const sharedAnswer=view&&view.access!=="invited"?(view as GroupView&{sharedAnswer?:SharedAnswerSnapshot}).sharedAnswer:undefined;
  const handoff=ownerHandoff(view&&view.access!=="invited"?(view as unknown as Record<string,unknown>).ownerHandoff:null);
  const joinedSuccessors=view&&view.access==="owner"?view.members.filter(member=>member.state==="joined"&&member.actor!==actor&&member.ownershipEligible!==false):[];
  useEffect(() => {
    if (!hasAccess) return;
    const refresh = () => { if (document.visibilityState === "visible") void run(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [hasAccess, run]);

  const noticesEnabled=!!view && view.access!=="invited" && view.noticesEnabled;
  useEffect(()=>{
    if(!noticesEnabled)return;
    let active=true,reading=false;
    const timer=window.setInterval(async()=>{
      if(reading || pending.current || document.visibilityState!=="visible")return;
      const version=requestVersion.current;
      reading=true;
      try{
        const fresh=await requestGroup<GroupView>(path);
        if(active && version===requestVersion.current)setView(fresh);
      }catch(reason){
        if(active && version===requestVersion.current && reason instanceof GroupRequestError && [401,403,404].includes(reason.status)){
          setView(null);setError("This group is no longer available to this account.");
        }
      }finally{reading=false;}
    },30_000);
    return ()=>{active=false;window.clearInterval(timer);};
  },[noticesEnabled,path]);

  function change(input: Operation) {
    return view ? run({ ...input, revision: view.revision }) : Promise.resolve(false);
  }
  async function inviteMember(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const value = String(new FormData(form).get("value") ?? "");
    const input: Operation = { operation: "invite", participant: value };
    if (await change(input)) form.reset();
  }

  async function shareAvailability(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const start = Date.parse(String(data.get("start")) + "Z");
    const end = Date.parse(String(data.get("end")) + "Z");
    if (await change({operation: "share-availability", start, end})) form.reset();
  }

  async function shareMeetingFormat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const format = new FormData(event.currentTarget).get("format");
    if (format === "online" || format === "in-person" || format === "either") {
      if (await change({operation: "set-meeting-format", format})) setMessage("Meeting preference shared.");
    }
  }

  function beginOwnershipOffer() {
    if (!joinedSuccessors.some(member=>member.actor===ownershipRecipient)) {
      setError("Choose a current joined member before offering ownership.");
      return;
    }
    setOwnershipReview(ownershipRecipient);
    setError("");
    setMessage("");
  }

  async function confirmOwnershipOffer() {
    if(!ownershipReview)return;
    if(await change({operation:"offer-ownership",participant:ownershipReview})){
      setOwnershipRecipient("");
      setOwnershipReview(null);
      setMessage("Ownership handoff offered. It takes effect only if the selected member accepts.");
    }
  }

  async function respondToOwnership(handoffId:string,operation:"accept-ownership"|"cancel-ownership") {
    if(await change({operation,handoffId})){
      setOwnershipReview(null);
      setMessage(operation==="accept-ownership"?"You now own this group. The former owner remains a member.":"Ownership handoff cancelled.");
    }
  }

  const myFormat = view && view.access !== "invited"
    ? view.members.find(member => member.actor === actor)?.meetingFormat
    : undefined;
  const currentPlan=view && view.access!=="invited"?view.plan:null;
  const currentPlanDetails=planDetails(currentPlan);
  const formatMatchesPreference=!!currentPlanDetails.format&&!!myFormat&&(myFormat==='either'||myFormat===currentPlanDetails.format);

  async function proposePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const start = Date.parse(String(values.get("start")) + "Z");
    const end = Date.parse(String(values.get("end")) + "Z");
    const current=view && view.access!=="invited"?view.plan:null;
    const selected=values.get("format"),format=selected==='online'||selected==='in-person'?selected:undefined;
    const place=String(values.get("place")??"").trim();
    if(!current&&!format){setError('Choose whether this plan is online or in person.');return;}
    if(format==='in-person'&&!place){setError('Add the place for an in-person plan.');return;}
    const details=format?{format,...(current?{place}:{...(place?{place}:{})})}:{};
    const operation:Operation=current?{operation:"reschedule-plan",planId:current.id,start,end,...details}:{operation:"propose-plan",title:String(values.get("title")??""),start,end,format:format!,...(place?{place}:{})};
    if(await change(operation)){form.reset();setProposalFormat('');}
  }

  async function reviewInMyCalendar() {
    if (!view || view.access === "invited" || !view.plan?.agreed || calendarBusy) return;
    const groupId = view.id;
    const groupRevision = view.revision;
    const plan = view.plan;
    setCalendarBusy(true);
    setError("");
    setMessage("");
    try {
      const [calendarResponse, eventResponse] = await Promise.all([
        fetch(calendarApi, { cache: "no-store" }),
        fetch(eventApi, { cache: "no-store" }),
      ]);
      if (!calendarResponse.ok || !eventResponse.ok) {
        if (calendarResponse.status === 404 || eventResponse.status === 404) {
          throw new Error("Google Calendar event review isn’t available for this student account. You can still download the calendar file above.");
        }
        throw new Error("Connect your own Google Calendar in your student workspace before reviewing a personal copy.");
      }
      const calendar = await calendarResponse.json() as { phase?: string; version?: string };
      const current = await eventResponse.json() as { phase?: string; version?: string };
      if (calendar.phase !== "connected" || !calendar.version) {
        throw new Error("Connect and confirm your own Google Calendar in your student workspace first.");
      }
      if (["review", "oauth", "exchange", "ready", "checking"].includes(current.phase ?? "")) {
        setMessage(existingCalendarReview);
        return;
      }
      const response = await fetch(eventApi, {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operation: "review-group-plan",
          groupId,
          groupRevision,
          planId: plan.id,
          readVersion: calendar.version,
          version: current.version ?? null,
        }),
      });
      const result = await response.json().catch(() => null) as { error?: string; phase?: string } | null;
      if (!response.ok) {
        if (response.status === 409) {
          await run();
          throw new Error("This group plan changed or your event review changed. Refresh the group and review the current version.");
        }
        throw new Error(result?.error || "Could not prepare your personal calendar review.");
      }
      // Load the signed workspace afresh after the server stores the new review.
      window.location.assign(new URL(calendarReviewPage, window.location.href));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open your personal calendar review.");
    } finally {
      setCalendarBusy(false);
    }
  }

  return <div className="space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="min-w-0 break-words text-2xl font-semibold">{view?.title || "Study group"}</h1>
      {view && <Button type="button" variant="outline" disabled={busy} onClick={() => void run()}>Refresh group</Button>}
      {membershipRecovery && <Button type="button" variant="outline" disabled={busy} onClick={() => void run()}>Refresh group status</Button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {view?.access === "invited" && <section className="space-y-3" aria-label="Group invitation">
      <p>You’ve been invited to join this group.</p>
      {view.expiresAt && <p>Expires <time dateTime={new Date(view.expiresAt).toISOString()}>{new Date(view.expiresAt).toISOString().slice(0,16).replace("T", " ")} UTC</time></p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy} onClick={() => void change({operation:"join"})}>Join group</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void change({operation:"decline"})}>Decline invitation</Button>
      </div>
    </section>}
    {view && view.access !== "invited" && <>
      {view.pilotPaused && <p role="status">{view.access === "owner" ? "Group coordination is paused. Remove the account whose pilot access ended to continue." : "Group coordination is paused while the owner updates access."}</p>}
      {!view.pilotPaused && <>
      {!view.pilotPaused&&sharedAnswer&&<section aria-label="Shared group answer" className="space-y-2 rounded-md border border-border p-3"><h2 className="text-lg font-semibold">Shared group answer</h2><p className="text-sm">Facts shared by a group member.</p><GroupAnswerFacts plan={sharedAnswer.plan} tasks={sharedAnswer.tasks}/></section>}
      <section className="space-y-2" aria-labelledby="group-notices-title">
        <h2 id="group-notices-title" className="text-lg font-semibold">My plan notices</h2>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" aria-describedby="group-notices-consent" checked={!!view.noticesEnabled} disabled={busy} onChange={event=>void change({operation:"set-plan-notices",enabled:event.target.checked})}/>
          Show plan updates on this board
        </label>
        <p id="group-notices-consent" className="text-sm">Turning this off clears your notices.</p>
        {view.telegramEligible && view.noticesEnabled && <div className="space-y-1">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={view.telegramEnabled} disabled={busy||!view.telegramDestination} aria-describedby="group-telegram-detail" onChange={event=>void change({operation:"set-telegram-notices",enabled:event.target.checked,binding:view.telegramDestination?.version})}/>Alert my linked private Telegram{view.telegramDestination?' ending in '+view.telegramDestination.suffix:''}</label>
          <p id="group-telegram-detail" className="text-sm">For future updates from other members on this board, send a generic alert during my delivery hours. Names, plans and times stay on the board. Link Telegram in your student workspace first. If you link a different chat, enable alerts again here.</p>
        </div>}
        {view.noticesEnabled && <div aria-live="polite">
          {view.notices.length?<><ul className="space-y-2 text-sm">{view.notices.map(notice=><li key={notice.id}>
            <time className="block text-xs" dateTime={new Date(notice.at).toISOString()}>{new Date(notice.at).toISOString().slice(0,16).replace("T"," ")} UTC</time>
            <span>{noticeText[notice.kind]}</span> {notice.delivery && <span className="block text-xs">{deliveryText[notice.delivery]}</span>} {notice.currentTime && <span>{timeRange(notice.currentTime)}</span>}
          </li>)}</ul><Button type="button" variant="outline" disabled={busy} onClick={()=>void change({operation:"clear-plan-notices"})}>Clear my notices</Button></>:<p className="text-sm">No new plan notices.</p>}
        </div>}
      </section>
      <section className="space-y-3" aria-labelledby="group-availability-title">
        <h2 id="group-availability-title" className="text-lg font-semibold">Group availability</h2>
        <p className="text-sm">Share times you choose with everyone who joins this group. You can withdraw them at any time.</p>
        <form className="flex flex-wrap items-end gap-3" onSubmit={event => void shareAvailability(event)}>
          <label className="space-y-1 text-sm">Start (UTC)<input className={inputClass + " block"} type="datetime-local" name="start" required /></label>
          <label className="space-y-1 text-sm">End (UTC)<input className={inputClass + " block"} type="datetime-local" name="end" required /></label>
          <Button type="submit" disabled={busy}>Share my availability</Button>
        </form>
        <ul className="space-y-2 text-sm">
          {view.members.filter(member => member.state === "joined").map(member => <li key={member.actor}>
            <span className="break-all font-medium">{member.actor === actor ? "You" : member.actor}</span>
            {member.availability?.length ? <ul>{member.availability.map(window => {
              const planUsesWindow=member.actor===actor&&!!view.plan&&view.plan.start>=window.start&&view.plan.end<=window.end;
              return <li key={window.start}>
                <span>{timeRange(window)}</span>
                {planUsesWindow&&<p className="text-sm">The current plan uses this window. Withdrawing it will also remove the plan and its votes.</p>}
                {member.actor===actor&&<Button type="button" variant="ghost" disabled={busy} aria-label={`Withdraw availability window ${timeRange(window)}`}
                  onClick={()=>void change({operation:"withdraw-availability-window",start:window.start,end:window.end})}>Withdraw this window</Button>}
              </li>;
            })}</ul> : <span> · No times shared</span>}
          </li>)}
        </ul>
        {view.members.some(member => member.actor === actor && member.availability?.length) &&
          <Button type="button" variant="outline" disabled={busy} onClick={() => void change({operation:"withdraw-availability"})}>Withdraw my availability</Button>}
        <h3 className="font-medium">Suggested times</h3>
        {view.overlap.length ? <ul className="text-sm">{view.overlap.map(window => <li key={window.start}>{timeRange(window)}</li>)}</ul>
          : <p className="text-sm">A time appears here when at least two members have joined and everyone has shared an overlapping window.</p>}
      </section>
      <section className="space-y-3" aria-labelledby="group-preference-title">
        <h2 id="group-preference-title" className="text-lg font-semibold">Meeting preferences</h2>
        <p className="text-sm">Joined members can see what you share here.</p>
        <form className="flex flex-wrap items-end gap-3" onSubmit={event => void shareMeetingFormat(event)}>
          <label className="space-y-1 text-sm">My meeting format
            <select className={inputClass + " block"} name="format" key={myFormat ?? "unshared"} defaultValue={myFormat ?? ""} required disabled={busy}>
              <option value="" disabled>Choose a format</option>
              {Object.entries(formatLabels).map(([option, label]) => <option key={option} value={option}>{label}</option>)}
            </select>
          </label>
          <Button type="submit" disabled={busy}>Share my preference</Button>
          {myFormat && <Button type="button" variant="outline" disabled={busy} onClick={async () => {
            if (await change({operation: "set-meeting-format", format: null})) setMessage("Meeting preference withdrawn.");
          }}>Withdraw my preference</Button>}
        </form>
        <ul className="space-y-1 text-sm">
          {view.members.filter(member => member.state === "joined").map(member => <li key={member.actor}>
            <span className="break-all font-medium">{member.actor === actor ? "You" : member.actor}</span>
            <span> · {member.meetingFormat ? formatLabels[member.meetingFormat] : "No preference shared"}</span>
          </li>)}
        </ul>
      </section>
      <section className="space-y-3" aria-labelledby="group-plan-title">
        <h2 id="group-plan-title" className="text-lg font-semibold">Group plan</h2>
        {view.plan ? <div className="space-y-2">
          <p className="break-words font-medium">{view.plan.title}</p>
          <p className="text-sm">{timeRange(view.plan)}</p>
          {currentPlanDetails.format?<><p className="text-sm">Meeting format · {planFormatLabels[currentPlanDetails.format]}</p>{currentPlanDetails.place&&<p className="text-sm">{currentPlanDetails.format==='in-person'?'Place':'Online platform or detail'} · {currentPlanDetails.place}</p>}</>:<p className="text-sm">Meeting format was not recorded for this older plan.</p>}
          {currentPlanDetails.format&&<p className="text-sm">{!myFormat?'You have not shared a meeting preference.':formatMatchesPreference?'This format matches your shared preference.':'This plan does not match your shared preference. You can still choose your response.'}</p>}
          <p className="text-sm">{view.plan.agreed ? "Everyone accepted." : `${view.plan.acceptedBy.length} of ${view.members.filter(member => member.state === "joined").length} members accepted.`}</p>
          {!view.plan.agreed&&<p className="text-sm">{view.plan.unavailableCount} unavailable · {view.plan.awaitingCount} awaiting a response</p>}
          <p className="text-sm">Your response · {view.plan.myResponse==="accepted"?"Accepted":view.plan.myResponse==="unavailable"?"Can’t make this time":"No response yet"}</p>
          {view.plan.proposer===actor && <details key={view.plan.id} className="text-sm">
            <summary>Change proposal</summary>
            <form className="mt-2 flex flex-wrap items-end gap-3" onSubmit={event=>void proposePlan(event)}>
              <label>New start (UTC)<input className={inputClass+" block"} type="datetime-local" name="start" step={1} defaultValue={new Date(view.plan.start).toISOString().slice(0,19)} required/></label>
              <label>New end (UTC)<input className={inputClass+" block"} type="datetime-local" name="end" step={1} defaultValue={new Date(view.plan.end).toISOString().slice(0,19)} required/></label>
              <label>Meeting format<select className={inputClass+" block"} name="format" defaultValue={currentPlanDetails.format??''} disabled={busy} onChange={event=>setRescheduleFormat({planId:view.plan!.id,format:event.target.value==='online'||event.target.value==='in-person'?event.target.value:''})}><option value="">Keep recorded format</option><option value="online">Online</option><option value="in-person">In person</option></select></label>
              <label>{((rescheduleFormat?.planId===view.plan.id?rescheduleFormat.format:'')||currentPlanDetails.format)==='in-person'?'Place':'Online platform or detail (optional)'}<input className={inputClass+" block"} name="place" maxLength={120} defaultValue={currentPlanDetails.place??''} required={((rescheduleFormat?.planId===view.plan.id?rescheduleFormat.format:'')||currentPlanDetails.format)==='in-person'} disabled={busy}/></label>
              <p className="basis-full text-sm">Changing meeting details creates a fresh proposal, so everyone responds again.</p>
              <Button type="submit" disabled={busy}>Review updated proposal</Button>
            </form>
          </details>}
          <div className="flex flex-wrap gap-2">
            {view.plan.myResponse==="accepted"
              ? <Button type="button" variant="outline" disabled={busy} onClick={() => void change({operation:"withdraw-plan-vote",planId:view.plan!.id})}>Withdraw my acceptance</Button>
              : <Button type="button" disabled={busy} onClick={() => void change({operation:"accept-plan",planId:view.plan!.id})}>Accept this plan</Button>}
            {view.plan.myResponse!=="unavailable"&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void change({operation:"unavailable-plan",planId:view.plan!.id})}>Can’t make this time</Button>}
            {view.plan.myResponse==="unavailable"&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void change({operation:"withdraw-plan-vote",planId:view.plan!.id})}>Clear my response</Button>}
            {view.plan.proposer === actor && <Button type="button" variant="outline" disabled={busy} onClick={() => void change({operation:"withdraw-plan",planId:view.plan!.id})}>Withdraw proposal</Button>}
            {view.plan.agreed && <Button type="button" variant="outline" disabled={busy} onClick={() => void change({operation:"export-plan",planId:view.plan!.id})}>Download for my calendar</Button>}
            {view.plan.agreed && view.personalCalendarEligible!==false && <div className="basis-full space-y-1">
              <Button type="button" disabled={busy || calendarBusy} onClick={() => void reviewInMyCalendar()}>{calendarBusy ? "Preparing private review…" : "Review a private copy in Google Calendar"}</Button>
              <p className="text-sm">This opens your own private event review. It adds no guests or alerts, and nothing is authorized or created until you confirm in your calendar workspace. You can still download the calendar file above.</p>
              {message === existingCalendarReview && <p><Link className="underline" href={calendarReviewPage}>Open my Google Calendar workspace</Link></p>}
            </div>}
          </div>
        </div> : view.overlap.length ? <form className="space-y-2" onSubmit={event => void proposePlan(event)}>
          <p className="text-sm">Choose a time within the group’s shared availability. Each member can respond to the proposed time.</p>
          <label className="block text-sm">Plan title<input className={inputClass + " block"} name="title" maxLength={100} required /></label>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm">Plan start (UTC)<input className={inputClass + " block"} type="datetime-local" name="start" required /></label>
            <label className="text-sm">Plan end (UTC)<input className={inputClass + " block"} type="datetime-local" name="end" required /></label>
            <label className="text-sm">Meeting format<select className={inputClass + " block"} name="format" required value={proposalFormat} disabled={busy} onChange={event=>setProposalFormat(event.target.value==='online'||event.target.value==='in-person'?event.target.value:'')}><option value="" disabled>Choose a format</option><option value="online">Online</option><option value="in-person">In person</option></select></label>
            <label className="text-sm">{proposalFormat==='in-person'?'Place':'Online platform or detail (optional)'}<input className={inputClass + " block"} name="place" maxLength={120} required={proposalFormat==='in-person'} disabled={busy}/></label>
            <Button type="submit" disabled={busy}>Propose a plan</Button>
          </div>
        </form> : <p className="text-sm">Share an overlapping time to propose a plan.</p>}
      </section>
      <SharedTasks tasks={view.tasks} joined={view.members.filter(member=>member.state==='joined').map(member=>member.actor)}
        actor={actor} owner={view.access==='owner'} busy={busy} change={change}/>
      <GroupQuestionPanel key={`${actor}:${view.id}:${view.revision}`} groupId={view.id} revision={view.revision} onShared={refreshAfterShare} hasSharedAnswer={!!sharedAnswer}/>
      {handoff&&(view.access==='owner'||handoff.to===actor)&&<section className="space-y-3" aria-label="Ownership handoff">
        <h2 className="text-lg font-semibold">Ownership handoff</h2>
        {view.access==='owner'?<>
          <p>Awaiting an explicit answer from <strong className="break-all">{handoff.to}</strong>. You remain the owner unless they accept.</p>
          <p>Offer expires <time dateTime={new Date(handoff.expiresAt).toISOString()}>{new Date(handoff.expiresAt).toISOString().slice(0,16).replace("T"," ")} UTC</time>.</p>
          <Button type="button" variant="outline" disabled={busy} onClick={()=>void respondToOwnership(handoff.id,"cancel-ownership")}>Cancel ownership handoff</Button>
        </>:<>
          <p><strong className="break-all">{handoff.from}</strong> offered you ownership of this group. Accept only if you want to manage invitations and future handoffs.</p>
          <p>Offer expires <time dateTime={new Date(handoff.expiresAt).toISOString()}>{new Date(handoff.expiresAt).toISOString().slice(0,16).replace("T"," ")} UTC</time>.</p>
          <div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void respondToOwnership(handoff.id,"accept-ownership")}>Accept group ownership</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>void respondToOwnership(handoff.id,"cancel-ownership")}>Decline ownership handoff</Button></div>
        </>}
      </section>}
      </>}
      {view.access === "owner" ? <section className="space-y-3" aria-label="Group access">
        <h2 className="text-lg font-semibold">Group access</h2>
        {!handoff&&!view.pilotPaused&&<section className="space-y-2" aria-label="Offer group ownership">
          <h3 className="font-medium">Offer group ownership</h3>
          {ownershipReview?<section className="space-y-2" aria-label="Review ownership handoff"><p>Offer ownership to <strong className="break-all">{ownershipReview}</strong>. They must explicitly accept before their role changes.</p><div className="flex flex-wrap gap-2"><Button type="button" disabled={busy} onClick={()=>void confirmOwnershipOffer()}>Offer ownership handoff</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>setOwnershipReview(null)}>Back</Button></div></section>:joinedSuccessors.length?<div className="flex flex-wrap items-end gap-2"><label className="text-sm">Joined member<select className={inputClass+" block"} value={ownershipRecipient} onChange={event=>setOwnershipRecipient(event.target.value)} disabled={busy}><option value="" disabled>Choose a member</option>{joinedSuccessors.map(member=><option key={member.actor} value={member.actor}>{member.actor}</option>)}</select></label><Button type="button" disabled={busy} onClick={beginOwnershipOffer}>Review ownership handoff</Button></div>:<p className="text-sm">Invite and wait for another member to join before offering ownership.</p>}
        </section>}
        {!view.pilotPaused && <>
        <form className="space-y-2" onSubmit={event => void inviteMember(event)}>
          <label className="block text-sm font-medium" htmlFor="group-participant">Participant account ID</label>
          <div className="flex flex-wrap items-center gap-2"><input className={inputClass} id="group-participant" name="value" required maxLength={160} /><Button type="submit" disabled={busy}>Create invitation</Button></div>
        </form>
        <p className="text-sm">Invite a participant by their Oron account ID. They can review the invitation from My groups or open this page’s link.</p>
        </>}
        <ul className="divide-y divide-border">{view.members.filter(member=>member.actor!==actor).map(member=><li key={member.actor} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="break-all">{member.actor} · {member.pilotAdmissionEnded ? "Pilot access ended" : member.state === "invited" ? "Invited" : "Joined"}</span>
          <Button type="button" variant="outline" disabled={busy} aria-label={`Revoke access for ${member.actor}`} onClick={()=>void change({operation:"revoke",participant:member.actor})}>Revoke access</Button>
        </li>)}</ul>
      </section> : <Button type="button" variant="outline" disabled={busy} onClick={() => void change({operation:"leave"})}>Leave group</Button>}
    </>}
  </div>;
}
