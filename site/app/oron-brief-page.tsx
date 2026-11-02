"use client";
import { Form } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import { Archive, BookOpen, Check, ChevronDown, CircleAlert, Clock3, Sun } from "lucide-react";
import { FormEvent, useEffect, useRef, useState } from "react";
import { PageIllustration } from "./oron-ui";
import { Watches } from "./oron-watches";
import { Goals } from "./oron-goals";
import { SourceStatus } from "@/components/oron/source-status";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { type StateUpdater, type Navigate, type Reply, type State, request, toDate, Spinner, ReplyCard } from "./oron-shared";


export default function Brief({
  active,
  state,
  onState,
  onError,
  onNavigate,
}: {
  active: boolean;
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNavigate: Navigate;
}) {
  const [brief, setBrief] = useState<Reply | null>(null);
  const [loading, setLoading] = useState(false);
  const [scheduleEnabled, setScheduleEnabled] = useState(state.brief?.enabled ?? false);
  const [briefTime, setBriefTime] = useState(state.brief?.briefTime || state.settings.briefTime || "08:00");
  const [timeZone, setTimeZone] = useState(state.brief?.timeZone || state.settings.timeZone || "Europe/London");
  const [quietStart, setQuietStart] = useState(state.brief?.quietHours?.start || state.settings.quietHours?.start || "22:00");
  const [quietEnd, setQuietEnd] = useState(state.brief?.quietHours?.end || state.settings.quietHours?.end || "07:00");
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleNotice, setScheduleNotice] = useState("");
  const [scheduleErrors, setScheduleErrors] = useState<{ timeZone?: string; briefTime?: string; quietStart?: string; quietEnd?: string }>({});
  const [quietHoursOpen, setQuietHoursOpen] = useState(false);
  const briefTimeInputRef = useRef<HTMLInputElement>(null);
  const timeZoneInputRef = useRef<HTMLInputElement>(null);
  const quietStartInputRef = useRef<HTMLInputElement>(null);
  const quietEndInputRef = useRef<HTMLInputElement>(null);
  const quietFieldToFocusRef = useRef<"start" | "end" | null>(null);
  const saveScheduleButtonRef = useRef<HTMLButtonElement>(null);
  const restoreSaveScheduleFocusRef = useRef(false);
  useEffect(() => {
    if (quietHoursOpen && quietFieldToFocusRef.current) {
      (quietFieldToFocusRef.current === "start" ? quietStartInputRef : quietEndInputRef).current?.focus();
      quietFieldToFocusRef.current = null;
    }
  }, [quietHoursOpen]);
  useEffect(() => {
    if (!savingSchedule && restoreSaveScheduleFocusRef.current) {
      restoreSaveScheduleFocusRef.current = false;
      if (document.activeElement === document.body) saveScheduleButtonRef.current?.focus();
    }
  }, [savingSchedule]);
  const savedTimeZone = state.brief?.timeZone || state.settings.timeZone || "Europe/London";
  const safeSavedTimeZone = (() => {
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: savedTimeZone }).format();
      return savedTimeZone;
    } catch {
      return "Europe/London";
    }
  })();
  const saveSchedule = async (event: FormEvent) => {
    event.preventDefault();
    if (savingSchedule) return;
    restoreSaveScheduleFocusRef.current = document.activeElement === saveScheduleButtonRef.current;
    const errors: typeof scheduleErrors = {};
    try {
      new Intl.DateTimeFormat("en-GB", { timeZone: timeZone.trim() }).format();
    } catch {
      errors.timeZone = "Enter a valid time zone, such as Europe/London.";
    }
    const validTime = (value: string) => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
    if (!validTime(briefTime)) errors.briefTime = "Enter a valid time in 24-hour format.";
    if (!validTime(quietStart)) errors.quietStart = "Enter a valid time in 24-hour format.";
    if (!validTime(quietEnd)) errors.quietEnd = "Enter a valid time in 24-hour format.";
    setScheduleErrors(errors);
    if (Object.keys(errors).length) {
      if (errors.briefTime) briefTimeInputRef.current?.focus();
      else if (errors.timeZone) timeZoneInputRef.current?.focus();
      else if (errors.quietStart) {
        quietFieldToFocusRef.current = "start";
        setQuietHoursOpen(true);
        if (quietHoursOpen) requestAnimationFrame(() => {
          quietStartInputRef.current?.focus();
          quietFieldToFocusRef.current = null;
        });
      } else if (errors.quietEnd) {
        quietFieldToFocusRef.current = "end";
        setQuietHoursOpen(true);
        if (quietHoursOpen) requestAnimationFrame(() => {
          quietEndInputRef.current?.focus();
          quietFieldToFocusRef.current = null;
        });
      }
      restoreSaveScheduleFocusRef.current = false;
      return;
    }
    setScheduleNotice("");
    setSavingSchedule(true);
    try {
      await request("/api/brief/settings", {
        method: "POST",
        body: JSON.stringify({
          briefEnabled: scheduleEnabled,
          briefTime,
          timeZone: timeZone.trim(),
          quietHours: { start: quietStart, end: quietEnd },
        }),
      });
      const refreshed = await request<State>("/api/state");
      onState((current) => ({ ...current, settings: refreshed.settings, brief: refreshed.brief }));
      setScheduleNotice(scheduleEnabled ? "Morning brief schedule saved." : "Morning brief schedule turned off.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Brief schedule could not be saved.");
    } finally {
      setSavingSchedule(false);
    }
  };
  const readyCount = state.sources.filter((source) => source.status === "ready" || source.status === "stale").length;
  const deliveryConfigured = state.brief?.enabled === true && state.brief.triggerReady === true && state.brief.deliveryReady === true;
  const formatScheduleStamp = (value?: string | number) => {
    const date = toDate(value);
    return date ? new Intl.DateTimeFormat("en-GB", {
      day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: safeSavedTimeZone, timeZoneName: "short",
    }).format(date) : "";
  };
  const createBrief = async () => {
    setLoading(true);
    try {
      const data = await request<{ reply: Reply; id: string }>("/api/brief", {
        method: "POST",
      });
      setBrief(data.reply);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Unable to prepare your brief.");
    } finally {
      setLoading(false);
    }
  };
  /* One call to action at a time: while there is nothing to read it belongs
     in the empty state; once a brief exists it moves to the header. */
  const action = (label: string) => (
    <Button variant="default" size="default"
      className={`primary-button${loading ? " is-busy" : ""}`}
      onClick={() => void createBrief()}
      disabled={loading}
    >
      {loading ? <Spinner /> : <Sun size={16} aria-hidden="true" />}
      {loading ? "Preparing…" : label}
    </Button>
  );
  return (
    <section className="page brief-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Daily overview</p>
          <h1>Morning brief</h1>
          <p>A focused overview of what matters, whenever you need it.</p>
        </div>
        {brief && action("Prepare again")}
      <PageIllustration page="brief" /></header>
      <div className="brief-dateline"><span>{new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: safeSavedTimeZone })}</span><Badge variant="outline">{deliveryConfigured ? "Delivery configured" : state.brief?.enabled ? "Schedule saved · setup needed" : "On demand · schedule off"}</Badge></div>
      <Card render={<section />} className="brief-schedule-card" aria-labelledby="brief-schedule-title">
        <div className="brief-schedule-head"><div><h2 id="brief-schedule-title">Delivery schedule</h2><p>Choose a target time for Telegram delivery.</p></div><SourceStatus status={deliveryConfigured ? "connected" : state.brief?.enabled ? "error" : "idle"} label={deliveryConfigured ? "Configured" : state.brief?.enabled ? "Setup needed" : "Off"} /></div>
        <Form className="brief-schedule-form" onSubmit={saveSchedule} noValidate>
          <label className="brief-enabled-control"><Checkbox checked={scheduleEnabled} disabled={savingSchedule} onCheckedChange={(checked) => setScheduleEnabled(checked === true)} /><span><strong>Enable scheduled brief</strong><small>{deliveryConfigured ? "Schedule, trigger and delivery are configured." : state.brief?.enabled ? `Schedule is saved. ${state.brief.triggerReady ? "Telegram delivery needs setup." : "The scheduled trigger needs setup."}` : "Off · prepare briefs whenever you choose."}</small></span></label>
          <div className="brief-schedule-fields">
            <div className="brief-time-group"><p className="brief-control-label">Delivery time</p><div className="brief-primary-fields">
              <Field><FieldLabel htmlFor="brief-time">Preferred time</FieldLabel><Input ref={briefTimeInputRef} id="brief-time" name="briefTime" type="time" value={briefTime} onChange={(event) => setBriefTime(event.target.value)} disabled={savingSchedule} aria-invalid={!!scheduleErrors.briefTime} aria-describedby={scheduleErrors.briefTime ? "brief-time-error" : undefined} />{scheduleErrors.briefTime && <small className="brief-field-error" id="brief-time-error">{scheduleErrors.briefTime}</small>}</Field>
              <Field><FieldLabel htmlFor="brief-time-zone">Time zone</FieldLabel><Input ref={timeZoneInputRef} id="brief-time-zone" name="timeZone" value={timeZone} onChange={(event) => setTimeZone(event.target.value)} disabled={savingSchedule} placeholder="Europe/London" autoComplete="off" aria-invalid={!!scheduleErrors.timeZone} aria-describedby={scheduleErrors.timeZone ? "brief-time-zone-error" : undefined} />{scheduleErrors.timeZone && <small className="brief-field-error" id="brief-time-zone-error">{scheduleErrors.timeZone}</small>}</Field>
            </div></div>
            <details className="brief-advanced" open={quietHoursOpen} onToggle={(event) => setQuietHoursOpen(event.currentTarget.open)}><summary><span className="brief-advanced-label">Quiet hours</span><span>Optional · {quietStart}–{quietEnd}</span><ChevronDown className="brief-advanced-chevron" size={16} aria-hidden="true" /></summary><div className="brief-quiet-fields">
              <Field><FieldLabel htmlFor="brief-quiet-start">Start</FieldLabel><Input ref={quietStartInputRef} id="brief-quiet-start" name="quietStart" type="time" value={quietStart} onChange={(event) => setQuietStart(event.target.value)} disabled={savingSchedule} aria-invalid={!!scheduleErrors.quietStart} aria-describedby={scheduleErrors.quietStart ? "brief-quiet-start-error" : undefined} />{scheduleErrors.quietStart && <small className="brief-field-error" id="brief-quiet-start-error">{scheduleErrors.quietStart}</small>}</Field>
              <Field><FieldLabel htmlFor="brief-quiet-end">End</FieldLabel><Input ref={quietEndInputRef} id="brief-quiet-end" name="quietEnd" type="time" value={quietEnd} onChange={(event) => setQuietEnd(event.target.value)} disabled={savingSchedule} aria-invalid={!!scheduleErrors.quietEnd} aria-describedby={scheduleErrors.quietEnd ? "brief-quiet-end-error" : undefined} />{scheduleErrors.quietEnd && <small className="brief-field-error" id="brief-quiet-end-error">{scheduleErrors.quietEnd}</small>}</Field>
            </div></details>
          </div>
          <div className="brief-schedule-actions"><Button ref={saveScheduleButtonRef} variant="outline" size="default" type="submit" className="secondary-button" disabled={savingSchedule}>{savingSchedule ? <Spinner /> : <Check size={15} aria-hidden="true" />}{savingSchedule ? "Saving schedule…" : "Save settings"}</Button><span className="brief-saved-state">Saved: {state.brief?.enabled ? "scheduled" : "on demand"}</span></div>
        </Form>
        <p className="brief-schedule-status" role="status" aria-live="polite">{scheduleNotice}</p>
        {((state.brief?.enabled && state.brief.nextDue) || state.brief?.lastRun) && <div className="brief-delivery-facts" aria-live="polite">
          {state.brief?.enabled && state.brief.nextDue && <p><Clock3 size={14} aria-hidden="true" /> Next target time: {formatScheduleStamp(state.brief.nextDue)}</p>}
          {state.brief?.lastRun && <p><Check size={14} aria-hidden="true" /> Last run: {state.brief.lastRun.status.replaceAll("_", " ")} · updated {formatScheduleStamp(state.brief.lastRun.updatedAt)}{state.brief.lastRun.sentAt ? ` · sent ${formatScheduleStamp(state.brief.lastRun.sentAt)}` : ""}</p>}
          {state.brief?.lastRun?.error && <p className="brief-delivery-error"><CircleAlert size={14} aria-hidden="true" /> {state.brief.lastRun.error}</p>}
        </div>}
      </Card>
      <Goals active={active} timeZone={safeSavedTimeZone} onError={onError} deliveryReady={state.brief?.deliveryReady===true} triggerReady={state.brief?.triggerReady===true} />
      <Watches state={state} onError={onError} />
      <div className="brief-overview">
          <div className={brief ? "brief-reading" : "brief-intro"}>
            {brief ? <ReplyCard reply={brief} /> : <>
              <h2>Your day, in perspective.</h2>
              <p>One concise brief from the context you’ve connected.</p>
              <ul className="brief-agenda">
                <li><span>Priorities</span><small>What deserves your attention</small></li>
                <li><span>Context</span><small>The notes and details behind it</small></li>
                <li><span>Next steps</span><small>A useful place to begin</small></li>
              </ul>
              {action("Prepare my brief")}
              <small>Missing context is flagged in your brief.</small>
            </>}
          </div>
          <aside className="brief-context" aria-label="Brief context">
            <h3>Built from your context</h3>
            <div><Archive size={18} aria-hidden="true" /><span><strong>{readyCount} ready source{readyCount === 1 ? "" : "s"}</strong><small>Notes and connected accounts</small></span></div>
            <div><BookOpen size={18} aria-hidden="true" /><span><strong>{state.memories.length} saved memor{state.memories.length === 1 ? "y" : "ies"}</strong><small>Your preferences and priorities</small></span></div>
            <Button variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("sources")}>{state.sources.length ? "Manage sources" : "Add a source"}</Button>
            <p><Clock3 size={15} aria-hidden="true" />{deliveryConfigured ? `Scheduled for ${state.brief?.briefTime || state.settings.briefTime || "your preferred time"} (${state.brief?.timeZone || safeSavedTimeZone}).` : state.brief?.enabled ? "Schedule is saved, but delivery setup is incomplete." : `Automatic delivery is off. Preferred time: ${state.brief?.briefTime || state.settings.briefTime || "not set"} (${safeSavedTimeZone}).`}</p>
          </aside>
        </div>
    </section>
  );
}
