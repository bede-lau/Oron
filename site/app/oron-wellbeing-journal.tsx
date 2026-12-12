"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { BookHeart } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { JournalEntry, JournalView } from "@/lib/oron/wellbeing-journal";
import { request } from "./oron-shared";
import StudentGrowthReminder from "./student-growth-reminder";

type RatedDays = NonNullable<JournalView["overview"]>["evidence"];
type JournalClearReview = { phase:"review"; token:string; count:number; expiresAt:number };
function journalView(value:unknown):value is JournalView {
  if (!value||typeof value!=="object"||Array.isArray(value)) return false;
  const row=value as Record<string,unknown>,preferences=row.preferences;
  return Array.isArray(row.entries)&&typeof row.today==="string"&&/^\d{4}-\d\d-\d\d$/.test(row.today)&&!!preferences&&typeof preferences==="object"&&!Array.isArray(preferences)&&
    typeof (preferences as Record<string,unknown>).enabled==="boolean"&&typeof (preferences as Record<string,unknown>).overview==="boolean";
}
function reportDate(value:string,today:string){return /^\d{4}-\d\d-\d\d$/.test(value)&&value<='9999-12-31'&&value<=today;}

function RatedEntries({days,entries,label}:{days:RatedDays;entries:ReadonlyMap<string,JournalEntry>;label:string}) {
  return <details>
    <summary>{label}</summary>
    <ul>{days.map(day => {
      const ids = day.entryIds ?? [day.entryId];
      return <li key={day.date}>
        <time dateTime={day.date}>{day.date}</time>
        <ul>{ids.map((id,index) => {
          const entry = entries.get(id);
          if (!entry || entry.mood === null) return null;
          const entryLabel = ids.length === 1 ? "Entry" : `Entry ${index+1} of ${ids.length}`;
          return <li key={id}>
            <Button type="button" variant="ghost" aria-label={`View ${entryLabel.toLowerCase()} from ${day.date}, rating ${entry.mood} out of 5`}
              onClick={()=>document.getElementById(`oron-journal-entry-${id}`)?.focus()}>
              {entryLabel} · {entry.mood}/5
            </Button>
          </li>;
        })}</ul>
      </li>;
    })}</ul>
  </details>;
}

type JournalPath = "/api/journal" | "/api/student-workspace/journal";

export default function WellbeingJournal({apiPath="/api/journal",growthReminders=false}:{apiPath?:JournalPath;growthReminders?:boolean}={}) {
  return <JournalPanel key={apiPath} apiPath={apiPath} growthReminders={growthReminders} />;
}

function JournalPanel({apiPath,growthReminders}:{apiPath:JournalPath;growthReminders:boolean}) {
  const [view, setView] = useState<JournalView | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const createRequest = useRef<string | null>(null);
  const exportController = useRef<AbortController | null>(null);
  const readVersion = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const [entry, setEntry] = useState<JournalEntry | null>(null);
  const [growthReminderEntry,setGrowthReminderEntry]=useState<JournalEntry|null>(null);
  const growthReminderTriggers=useRef(new Map<string,HTMLButtonElement>());
  const [date, setDate] = useState("");
  const [mood, setMood] = useState("");
  const [note, setNote] = useState("");
  const [prompt, setPrompt] = useState("");
  const [growthGoal, setGrowthGoal] = useState("");
  const [nextStep, setNextStep] = useState("");
  const [selectedHistoryGoal, setSelectedHistoryGoal] = useState("");
  const [reportChoice,setReportChoice]=useState("");
  const [reportThrough,setReportThrough]=useState("");
  const [reportView,setReportView]=useState<JournalView|null>(null);
  const [reportRefresh,setReportRefresh]=useState(0);
  const reportReadVersion=useRef(0);
  const [clearReview,setClearReview]=useState<JournalClearReview|null>(null);
  const [clearError,setClearError]=useState("");
  const [clearRetryAvailable,setClearRetryAvailable]=useState(false);
  const [clearOutcomeUncertain,setClearOutcomeUncertain]=useState(false);
  const clearHeading=useRef<HTMLHeadingElement|null>(null);
  const clearTrigger=useRef<HTMLButtonElement|null>(null);

  useEffect(()=>{if(clearReview)clearHeading.current?.focus();},[clearReview]);

  function applyFreshJournal(next:JournalView,editing=entry) {
    setView(next);
    setSelectedHistoryGoal(goal=>goal&&!next.entries.some(item=>item.growthGoal===goal)?"":goal);
    if (!next.preferences.enabled || (editing&&!next.entries.some(item=>item.id===editing.id))) {
      setEntry(null);setDate(next.today);setMood("");setNote("");setPrompt("");setGrowthGoal("");setNextStep("");
    }
    if(!next.preferences.enabled||!next.preferences.overview){setReportChoice("");setReportThrough("");setReportView(null);}
    setGrowthReminderEntry(current=>current&&!next.entries.some(item=>item.id===current.id&&item.revision===current.revision)?null:current);
  }
  const applyRead = useEffectEvent((next:JournalView) => {
    applyFreshJournal(next);
    setDate(previous => previous || next.today);
    if(clearOutcomeUncertain&&!clearReview){setClearOutcomeUncertain(false);requestAnimationFrame(()=>clearTrigger.current?.focus());}
  });

  useEffect(() => () => exportController.current?.abort(), []);

  useEffect(()=>{
    if(!reportThrough)return;
    const controller=new AbortController(),version=++reportReadVersion.current;
    request<JournalView>(apiPath+"?through="+encodeURIComponent(reportThrough),{signal:controller.signal})
      .then(next=>{
        if(!journalView(next))throw Error("The selected weekly report is unavailable.");
        if(!next.preferences.enabled||!next.preferences.overview){if(!controller.signal.aborted&&reportReadVersion.current===version){applyFreshJournal(next);setError("Weekly reports are turned off. Refresh your journal to choose a report again.");}return;}
        if(!next.overview||next.overview.period.end!==reportThrough)throw Error("The selected weekly report is unavailable.");
        if(!controller.signal.aborted&&reportReadVersion.current===version)setReportView(next);
      })
      .catch(()=>{if(!controller.signal.aborted&&reportReadVersion.current===version){setReportView(null);setError("The selected weekly report is unavailable. Try again or choose the latest week.");}});
    return ()=>controller.abort();
  // The read inputs deliberately exclude mutable form state captured by applyFreshJournal.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[apiPath,reportThrough,refresh,reportRefresh]);

  useEffect(() => {
    const controller = new AbortController();
    const version = ++readVersion.current;
    request<JournalView>(apiPath, { signal:controller.signal })
      .then(next => {
        if (!journalView(next)) throw Error("Journal response changed.");
        if (!controller.signal.aborted && readVersion.current === version) applyRead(next);
      })
      .catch(() => { if (!controller.signal.aborted && readVersion.current === version) setError("I couldn’t load your journal."); });
    return () => controller.abort();
  }, [apiPath, refresh]);

  async function change(operation: () => Promise<unknown>, message: string, reset = false, preferenceChange = false) {
    if (busy || exportController.current) return;
    const version = ++readVersion.current;
    setBusy(true); setError(""); setNotice("");
    try {
      await operation();
      if (readVersion.current !== version) return;
      setNotice(message);
      if (reset) {
        createRequest.current = null;
        setEntry(null); setDate(view?.today ?? ""); setMood(""); setNote(""); setPrompt(""); setGrowthGoal(""); setNextStep("");
      }
      try {
        const next=await request<JournalView>(apiPath);
        if (!journalView(next)) throw Error("Journal response changed.");
        if (readVersion.current === version) {applyFreshJournal(next,reset?null:entry);if(reportThrough){setReportView(null);setReportRefresh(previous=>previous+1);}}
      } catch {
        if (readVersion.current === version) { setView(null); setError("Your change was saved. Refresh to see the latest entries."); }
      }
    } catch (reason) {
      if (readVersion.current === version) {
        if (preferenceChange) setView(null);
        setError(reason instanceof Error ? reason.message : "I couldn’t update your journal.");
      }
    } finally { setBusy(false); }
  }

  function storePreferences(enabled: boolean, overview: boolean) {
    if (!view) return;
    if (!enabled) { setGrowthReminderEntry(null); setSelectedHistoryGoal(""); }
    if (!enabled||!overview) { setReportChoice("");setReportThrough("");setReportView(null); }
    void change(
      () => request(apiPath+"/preferences",{
        method:"POST",body:JSON.stringify({enabled,overview,preferencesRevision:view.preferencesRevision??null}),
      }),
      enabled ? (overview ? "Weekly overview enabled." : "Journal preferences saved.") : "Journal paused. Your saved entries are still here.",
      !enabled,
      true,
    );
  }

  async function reviewJournalClear() {
    if (!view||busy||exportController.current) return;
    const version=++readVersion.current;
    setBusy(true);setError("");setNotice("");setClearError("");setClearRetryAvailable(false);setClearOutcomeUncertain(false);
    try {
      const review=await request<JournalClearReview>(apiPath+"/clear",{
        method:"POST",body:JSON.stringify({operation:"review",preferencesRevision:view.preferencesRevision??null}),
      });
      if (readVersion.current!==version) return;
      if (review.phase!=="review"||typeof review.token!=="string"||!review.token||!Number.isSafeInteger(review.count)||review.count<0||!Number.isFinite(review.expiresAt)) {
        throw Error("The journal clear review could not be verified. Refresh your journal and try again.");
      }
      setClearReview(review);
    } catch(reason) {
      if(readVersion.current===version)setError(reason instanceof Error?reason.message:"The journal clear review could not be loaded.");
    } finally {if(readVersion.current===version)setBusy(false);}
  }

  async function confirmJournalClear() {
    if (!clearReview||busy||exportController.current) return;
    const version=++readVersion.current,token=clearReview.token;
    setBusy(true);setError("");setNotice("");setClearError("");
    try {
      const result=await request<{phase:"cleared";clearedAt:number}>(apiPath+"/clear",{
        method:"POST",body:JSON.stringify({operation:"confirm",token}),
      });
      if (readVersion.current!==version) return;
      if (result.phase!=="cleared"||!Number.isFinite(result.clearedAt)) throw Error("The clear receipt could not be verified.");
      createRequest.current=null;
      setClearReview(null);setClearRetryAvailable(false);setClearOutcomeUncertain(false);
      setEntry(null);setDate(view?.today??"");setMood("");setNote("");setPrompt("");setGrowthGoal("");setNextStep("");
      setGrowthReminderEntry(null);setSelectedHistoryGoal("");setReportChoice("");setReportThrough("");setReportView(null);
      setView(null);setNotice("Journal cleared and paused. Weekly reports are off. Separately saved reminders remain.");
      setRefresh(previous=>previous+1);
    } catch(reason) {
      if(readVersion.current===version){
        setClearRetryAvailable(true);setClearOutcomeUncertain(true);
        setView(null);setEntry(null);setMood("");setNote("");setPrompt("");setGrowthGoal("");setNextStep("");
        setGrowthReminderEntry(null);setSelectedHistoryGoal("");setReportChoice("");setReportThrough("");setReportView(null);
        setClearError(`${reason instanceof Error?reason.message:"The clear result could not be confirmed."} Retry the same confirmation to check its status, or cancel to refresh the journal.`);
      }
    } finally {if(readVersion.current===version)setBusy(false);}
  }

  function cancelJournalClear() {
    setClearReview(null);setClearError("");setClearRetryAvailable(false);
    if(clearOutcomeUncertain){setRefresh(previous=>previous+1);}
    else requestAnimationFrame(()=>clearTrigger.current?.focus());
  }

  function saveEntry(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setGrowthReminderEntry(null);
    setSelectedHistoryGoal("");
    if (!entry) createRequest.current ??= crypto.randomUUID();
    const body = JSON.stringify({date,mood:mood ? Number(mood) : null,note,prompt,growthGoal,nextStep,preferencesRevision:view?.preferencesRevision??null,...(entry ? {revision:entry.revision} : {requestId:createRequest.current})});
    const target = entry ? `${apiPath}/${encodeURIComponent(entry.id)}` : apiPath;
    void change(() => request(target,{method:entry?"PATCH":"POST",body}),"Entry saved.",true);
  }

  function removeEntry(item: JournalEntry) {
    if (!window.confirm("Remove this journal entry?")) return;
    setGrowthReminderEntry(current=>current?.id===item.id?null:current);
    setSelectedHistoryGoal("");
    void change(() => request(`${apiPath}/${encodeURIComponent(item.id)}`,{method:"DELETE",body:JSON.stringify({revision:item.revision})}),"Entry removed.",entry?.id===item.id);
  }

  async function exportEntries() {
    if (!view || busy || exportController.current) return;
    const version=++readVersion.current,editing=entry,controller=new AbortController();
    exportController.current=controller;
    setBusy(true);setError("");setNotice("");
    try {
      const next=await request<JournalView>(apiPath,{signal:controller.signal,cache:"no-store"});
      if (controller.signal.aborted||readVersion.current!==version) return;
      if (!journalView(next)) throw Error("Journal response changed.");
      applyFreshJournal(next,editing);
      const content=next.entries.map(({date:day,mood:rating,note:text,prompt:question,growthGoal:goal,nextStep:step})=>({date:day,rating,note:text,...(question?{prompt:question}:{}),...(goal?{growthGoal:goal}:{}),...(goal&&step?{nextStep:step}:{})}));
      const link=document.createElement("a"),url=URL.createObjectURL(new Blob([JSON.stringify(content,null,2)],{type:"application/json"}));
      link.href=url;link.download="oron-journal.json";link.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
      setNotice("Current entries exported.");
    } catch {
      if (!controller.signal.aborted&&readVersion.current===version) setError("I couldn’t refresh your journal. Nothing was exported.");
    } finally {
      if (exportController.current===controller) exportController.current=null;
      if (!controller.signal.aborted&&readVersion.current===version) setBusy(false);
    }
  }

  const focusEntry = (item: JournalEntry) => {
    setGrowthReminderEntry(current=>current?.id===item.id?null:current);
    setSelectedHistoryGoal("");
    setEntry(item); setDate(item.date); setMood(item.mood === null ? "" : String(item.mood)); setNote(item.note); setPrompt(item.prompt ?? ""); setGrowthGoal(item.growthGoal ?? ""); setNextStep(item.nextStep ?? "");
    document.getElementById("oron-journal-note")?.focus();
  };

  const report=reportThrough?reportView:view;
  const entriesById = new Map(report?.entries.map(item=>[item.id,item]));
  const ratedDays = report?.overview?.evidence ?? [];
  const growth = report?.overview?.growth ?? [];
  const pastGoals = [...new Set(view?.entries.flatMap(item=>item.growthGoal ? [item.growthGoal] : []))];
  const historyEntries = selectedHistoryGoal ? (view?.entries ?? [])
    .filter(item=>item.growthGoal===selectedHistoryGoal)
    .sort((a,b)=>b.date.localeCompare(a.date)) : [];
  const reminderSaved=()=>{
    setGrowthReminderEntry(null);setNotice("Private reminder saved.");
    window.dispatchEvent(new Event('oron-student-goal-changed'));
  };
  const reminderStale=(message:string)=>{setGrowthReminderEntry(null);setError(message);};

  return <Card render={<section />} className="settings-card" aria-labelledby="oron-wellbeing-title">
    <div className="settings-title">
      <BookHeart size={19} aria-hidden="true" />
      <div><h2 id="oron-wellbeing-title">Private wellbeing journal</h2><p>Reflect on your day. Entries are encrypted and visible in this journal.</p></div>
    </div>
    {error && <div><p role="alert">{error}</p>
      <Button type="button" variant="outline" disabled={busy} onClick={() => {
        setError(""); setRefresh(previous => previous + 1);
      }}>Refresh journal</Button></div>}
    {notice && <p role="status">{notice}</p>}
    {!view && !error && <p role="status">Loading your journal…</p>}
    {clearReview && <section className="settings-card space-y-3" aria-labelledby="oron-journal-clear-title">
      <h3 id="oron-journal-clear-title" ref={clearHeading} tabIndex={-1}>Review journal clear</h3>
      <p>This will erase {clearReview.count} saved {clearReview.count===1?"entry":"entries"}, pause the journal and turn off weekly reports. This cannot be undone.</p>
      <p>Export your entries first if you want a copy. Separately saved growth reminders remain in Your day and can be managed there.</p>
      {clearError&&<p role="alert">{clearError}</p>}
      <div className="settings-actions">
        <Button type="button" variant="outline" disabled={busy||!view||clearOutcomeUncertain||view.entries.length===0} onClick={()=>void exportEntries()}>Export entries before clearing</Button>
        <Button type="button" disabled={busy} onClick={()=>void confirmJournalClear()}>{busy?"Clearing…":clearRetryAvailable?"Retry same clear request":"Delete entries and pause journal"}</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={cancelJournalClear}>Cancel</Button>
      </div>
    </section>}
    {view && !clearReview && <>
      {!view.preferences.enabled ? <Button type="button" disabled={busy} onClick={()=>storePreferences(true,false)}>Enable journal</Button> :
        <>
          <div className="settings-actions">
            <Button type="button" variant="outline" disabled={busy} onClick={()=>storePreferences(false,false)}>Pause journal</Button>
            <Button type="button" variant="outline" disabled={busy} onClick={()=>storePreferences(true,!view.preferences.overview)}>{view.preferences.overview?"Turn off weekly overview":"Enable weekly overview"}</Button>
          </div>
          <form onSubmit={saveEntry} className="settings-card">
            <h3>{entry?"Edit entry":"Add an entry"}</h3>
            <label htmlFor="oron-journal-date">Date</label>
            <input disabled={busy} id="oron-journal-date" type="date" required value={date} max={view.today} onChange={event=>setDate(event.target.value)} />
            <label htmlFor="oron-journal-mood">Mood rating</label>
            <select disabled={busy} id="oron-journal-mood" value={mood} onChange={event=>setMood(event.target.value)}>
              <option value="">Skip</option><option value="1">1 · Very low</option><option value="2">2 · Low</option><option value="3">3 · Okay</option><option value="4">4 · Good</option><option value="5">5 · Very good</option>
            </select>
            <label htmlFor="oron-journal-growth">Growth goal (optional)</label>
            <input disabled={busy} id="oron-journal-growth" list="oron-journal-growth-goals" maxLength={120} value={growthGoal} onChange={event=>{setGrowthGoal(event.target.value);setNextStep("");}} placeholder="Choose a goal or write your own" />
            <datalist id="oron-journal-growth-goals">
              {pastGoals.map(goal=><option key={goal} value={goal} />)}
            </datalist>
            {growthGoal.trim() && <>
              <label htmlFor="oron-journal-next-step">My next small step (optional)</label>
              <input disabled={busy} id="oron-journal-next-step" maxLength={200} value={nextStep} onChange={event=>setNextStep(event.target.value)} />
            </>}
            <label htmlFor="oron-journal-prompt">Reflection question (optional)</label>
            <input disabled={busy} id="oron-journal-prompt" list="oron-journal-prompts" maxLength={200} value={prompt} onChange={event=>setPrompt(event.target.value)} placeholder="Choose a question or write your own" />
            <datalist id="oron-journal-prompts">
              <option value="What gave me energy today?" />
              <option value="What made studying easier or harder?" />
              <option value="What would I like to try tomorrow?" />
              {!!growthGoal.trim() && <>
                <option value="What helped me work toward this goal?" />
                <option value="What small step would I like to try next?" />
              </>}
            </datalist>
            <label htmlFor="oron-journal-note">Reflection</label>
            <textarea disabled={busy} id="oron-journal-note" value={note} onChange={event=>setNote(event.target.value)} maxLength={2000} rows={3} placeholder="What’s on your mind today?" />
            <div className="settings-actions">
              <Button type="submit" disabled={busy || (!note.trim() && !mood)}>Save entry</Button>
              {entry && <Button type="button" variant="ghost" disabled={busy} onClick={()=>{setEntry(null);setDate(view.today);setMood("");setNote(""); setPrompt(""); setGrowthGoal(""); setNextStep("");}}>Cancel edit</Button>}
            </div>
          </form>
        </>}
      {apiPath==="/api/student-workspace/journal" && view.preferences.enabled && <section aria-label="Goal reflection history">
        <h3>Goal reflection history</h3>
        <label htmlFor="oron-journal-history-goal">Growth goal</label>
        <select id="oron-journal-history-goal" disabled={!pastGoals.length} value={selectedHistoryGoal} onChange={event=>setSelectedHistoryGoal(event.target.value)}>
          <option value="">Choose a goal</option>
          {pastGoals.map(goal=><option key={goal} value={goal}>{goal}</option>)}
        </select>
        <Button type="button" variant="ghost" disabled={!selectedHistoryGoal} onClick={()=>setSelectedHistoryGoal("")}>Clear selected goal</Button>
        {!selectedHistoryGoal ? <p>{pastGoals.length ? "Choose a growth goal to see its reflections." : "Save an entry with a growth goal to start a history."}</p> : historyEntries.length===0 ?
          <p>No saved reflections for this goal.</p> : <ul>{historyEntries.map(item=><li key={item.id}>
            <h4><time dateTime={item.date}>{item.date}</time></h4>
            {item.note && <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{item.note}</p>}
            {item.nextStep && <p>My next small step · <bdi>{item.nextStep}</bdi></p>}
            <Button type="button" variant="ghost" disabled={busy} onClick={()=>focusEntry(item)}>
              Edit reflection for {selectedHistoryGoal} from {item.date}
            </Button>
          </li>)}</ul>}
      </section>}
      {apiPath==="/api/student-workspace/journal"&&view.preferences.overview && <section aria-label="Weekly report date">
        <label htmlFor="oron-journal-report-date">Week ending</label>
        <input id="oron-journal-report-date" type="date" max={view.today} disabled={busy} value={reportChoice} onChange={event=>setReportChoice(event.target.value)} />
        <Button type="button" variant="outline" disabled={busy||!reportDate(reportChoice,view.today)} onClick={()=>{setError("");setReportView(null);setReportThrough(reportChoice);setReportRefresh(previous=>previous+1);}}>Show this week</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={()=>{
          setError("");setReportChoice("");setReportView(null);setReportThrough("");
          setView(current=>current?{...current,overview:null}:current);
          setRefresh(previous=>previous+1);
        }}>Latest week</Button>
      </section>}
      {view.preferences.overview && reportThrough && !reportView && !error && <p role="status">Loading the selected weekly report…</p>}
      {view.preferences.overview && !reportThrough && !view.overview && !error && (
        <Button type="button" variant="outline" disabled={busy} onClick={()=>setRefresh(previous=>previous+1)}>
          Refresh weekly overview
        </Button>
      )}
      {report?.overview && <section aria-label="Seven-day overview">
        <h3>Seven-day overview</h3>
        {report.overview.period&&typeof report.overview.period.start==='string'&&typeof report.overview.period.end==='string'&&<p>Report period <time dateTime={report.overview.period.start}>{report.overview.period.start}</time> to <time dateTime={report.overview.period.end}>{report.overview.period.end}</time>.</p>}
        <p>{report.overview.entryCount ? `${report.overview.entryCount} entries on ${report.overview.dates.length} days. ${report.overview.ratingCount} included a mood rating.` : "Add an entry to see your weekly overview."}</p>
        {report.overview.entryCount > 0 && <p>Ratings on {ratedDays.length} of 7 days.</p>}
        {report.overview.range && <p>Your recorded ratings ranged from {report.overview.range.low} to {report.overview.range.high} out of 5.</p>}
        {!!report.overview.dates.length && <p>Entry dates {report.overview.dates.join(", ")}</p>}
        {!!ratedDays.length && <RatedEntries days={ratedDays} entries={entriesById} label="View this week’s ratings" />}
        {growth.length>0 && <section aria-label="Growth reflections">
          <h4>Growth reflections</h4>
          {growth.map(({goal,evidence,nextStep:step})=><details key={goal}>
            <summary>{goal} · {evidence.length} {evidence.length===1?"entry":"entries"}</summary>
            {step && <div>
              <p>Your next small step · <bdi>{step.text}</bdi></p>
              <Button type="button" variant="ghost" aria-label={`View entry for the next step in ${goal} from ${step.date}`}
                onClick={()=>document.getElementById(`oron-journal-entry-${step.entryId}`)?.focus()}>
                From your entry on <time dateTime={step.date}>{step.date}</time>
              </Button>
            </div>}
            <ul>{evidence.map(({id,date}, index)=><li key={id}>
              <Button type="button" variant="ghost" aria-label={`View reflection ${index+1} for ${goal} from ${date}`}
                onClick={()=>document.getElementById(`oron-journal-entry-${id}`)?.focus()}>
                <time dateTime={date}>{date}</time> · Entry {index+1}
              </Button>
            </li>)}</ul>
          </details>)}
        </section>}
        {report.overview.comparison ? <section aria-label="Two-week rating comparison">
          <h4>Compare your ratings</h4>
          <p>Each day you rated counts once. The comparison uses the median of those daily ratings.</p>
          <ul>{report.overview.comparison.map((week, index) => <li key={week.start}>
            <strong>{index === 0 ? reportThrough?"Selected seven days":"Last seven days" : "Previous seven days"}</strong>
            <p><time dateTime={week.start}>{week.start}</time> to <time dateTime={week.end}>{week.end}</time> · {week.median}/5 across {week.evidence.length} rated days</p>
            {index===1 && <RatedEntries days={week.evidence} entries={entriesById} label="View previous week’s ratings" />}
          </li>)}</ul>
        </section> : report.overview.entryCount > 0 && <p>Rate at least three days in each week to see a comparison.</p>}
      </section>}
      {!!view.entries.length && <section aria-label="Saved journal entries">
        <h3>Saved entries</h3>
        <Button type="button" variant="outline" disabled={busy} onClick={()=>void exportEntries()}>Export entries as JSON</Button>
        <ul>{view.entries.map(item=><li key={item.id} id={`oron-journal-entry-${item.id}`} tabIndex={-1}>
          <h4><time dateTime={item.date}>{item.date}</time>{item.mood !== null && ` · Mood ${item.mood}/5`}</h4>
          {item.growthGoal && <p>Growth goal · {item.growthGoal}</p>}
          {item.growthGoal && item.nextStep && <p>My next small step · <bdi>{item.nextStep}</bdi></p>}
          {item.prompt && <p><strong>{item.prompt}</strong></p>}
          {item.note && <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{item.note}</p>}
          {growthReminders && apiPath==="/api/student-workspace/journal" && view.preferences.enabled && item.nextStep && entry?.id!==item.id && <>
            {growthReminderEntry?.id===item.id ?
              <StudentGrowthReminder key={item.id+item.revision} entry={item} onSaved={reminderSaved} onStale={reminderStale} onCancel={()=>{setGrowthReminderEntry(null);requestAnimationFrame(()=>growthReminderTriggers.current.get(item.id)?.focus());}}/> :
              <Button ref={node=>{if(node)growthReminderTriggers.current.set(item.id,node);else growthReminderTriggers.current.delete(item.id);}} type="button" variant="ghost" disabled={busy} onClick={()=>setGrowthReminderEntry(item)} aria-label={`Set a private reminder from entry dated ${item.date}`}>Set a private reminder</Button>}
          </>}
          {view.preferences.enabled && <Button type="button" variant="ghost" disabled={busy} onClick={()=>focusEntry(item)}>Edit <span className="sr-only">entry from {item.date}</span></Button>}
          <Button type="button" variant="ghost" disabled={busy} onClick={()=>removeEntry(item)}>Remove <span className="sr-only">entry from {item.date}</span></Button>
        </li>)}</ul>
      </section>}
      <section aria-label="Journal data controls">
        <h3>Journal data</h3>
        <p>Pausing keeps your entries. Clearing them is a separate, reviewed action.</p>
        <Button ref={clearTrigger} type="button" variant="outline" disabled={busy} onClick={()=>void reviewJournalClear()}>Review clearing all entries</Button>
      </section>
    </>}
  </Card>;
}
