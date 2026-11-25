"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, RefreshCw, Check, CircleAlert, ChevronRight, ChevronDown, LoaderCircle } from "lucide-react";
import { OronAvatar } from "@/components/oron/marks";
import { useOronRuntime, type OronWorkspaceRequest } from "@/components/oron/agent-runtime";
import { ExactThinking, ExactDecisionFlow, ExactInsights, ExactQuestion, ExactRecommendation, ExactSources, ExactTasks } from "@/components/oron/exact-agent-cards";
import { ORON_SKILLS } from "@/components/oron/agent-skills";
import { taskPresentation } from "@/lib/oron/task-presentation";
import { isSourceEligible } from "@/lib/oron/knowledge";
import type { MetricsResponse } from "@/lib/oron/metrics";
import type { OronAgentStage } from "@/lib/oron/agent-ui-contract";
import type { TaskDetail, TaskDetailScope } from "@/lib/oron/task-detail";
import { request, type Navigate, type State } from "./oron-shared";
import { LearnedWorkflows } from "./oron-learned-workflows";

type Outcome = { id: string; objective: string; result: string; completion?: { status?: unknown } | null; observableResult: unknown; conversationId?: string; sourceIds?: string[]; latencyMs?: number; route?: { tier?: string; web?: boolean; reason?: string } };
type Learning = { outcomes: Outcome[]; skills: { id: string; status: string; version: number; definition: { title: string } }[] };
type Decision = { id: string; title: string; detail?: string; kind: string; status: string; commitment?: { conversationId: string }; reminderSentAt?: number; snoozedUntil?: number; reminderRevision?: number };
type Scope = TaskDetailScope | null;
type OutcomeEvidence = TaskDetail;
const emptyLearning: Learning = { outcomes: [], skills: [] };
const stageLabels: Record<OronAgentStage, string> = { validate: "Checking your request", gather_context: "Gathering authorised context", public_research: "Researching public sources", synthesize: "Preparing your answer", validate_and_persist: "Validating and saving your answer" };
const answered = (outcome: Outcome) => outcome.result === "answered" || outcome.result === "success";
function citationCount(outcome: Outcome) { const value = outcome.observableResult; return value && typeof value === "object" && "citationCount" in value && typeof value.citationCount === "number" ? value.citationCount : null; }
function taskTitle(outcome: Outcome) { return outcome.objective || "File-only request"; }

export default function Agents({ active, state, onNavigate, onPrompt, requestRun }: { active: boolean; state: State; onNavigate: Navigate; onPrompt: (text: string, conversationId?: string, scope?: Scope) => Promise<boolean>; requestRun?: OronWorkspaceRequest }) {
  const runtime = useOronRuntime();
  const [learning, setLearning] = useState<Learning>(emptyLearning);
  const [metrics, setMetrics] = useState<MetricsResponse | null>(null);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selectedTask, setSelectedTask] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<OutcomeEvidence | null>(null);
  const [evidenceError, setEvidenceError] = useState("");
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [questionBusy, setQuestionBusy] = useState(false);
  const [skillQuery, setSkillQuery] = useState("");
  const [selectedSuggestion, setSelectedSuggestion] = useState<string | null>(null);
  const [learningRevision, setLearningRevision] = useState(0);
  const [decisionVersion, setDecisionVersion] = useState(0);
  const refreshSequence = useRef(0);
  const evidenceSequence = useRef(0);
  const runtimeRun = runtime.currentRun ? { ...runtime.currentRun, transport: "agent" as const } : undefined;
  const displayedRun = requestRun ?? runtimeRun;
  const displayedRunId = displayedRun?.id;
  const displayedRunStatus = displayedRun?.status;
  const currentRun = displayedRun?.status === "running" ? displayedRun : null;
  const attentionRun = displayedRun?.status === "failed" ? displayedRun : null;
  const sdkLive = !!currentRun && currentRun.transport === "agent" && runtime.currentRun?.status === "running" && runtime.currentRun.conversationId === currentRun.conversationId;

  const refresh = useCallback(async () => {
    const sequence = ++refreshSequence.current;
    setBusy(true); setError("");
    const [learningResult, metricsResult, followupsResult] = await Promise.allSettled([
      request<Learning>("/api/learning"), request<MetricsResponse>("/api/metrics"), request<{ followups: Decision[] }>("/api/followups"),
    ]);
    if (sequence !== refreshSequence.current) return;
    const unavailable: string[] = [];
    if (learningResult.status === "fulfilled") { setLearning(learningResult.value); setLearningRevision(current => current + 1); } else unavailable.push("recent tasks");
    if (metricsResult.status === "fulfilled") setMetrics(metricsResult.value); else unavailable.push("usage insights");
    if (followupsResult.status === "fulfilled") setDecisions(followupsResult.value.followups.filter(item => (item.kind === "decision" || item.commitment) && ["active", "snoozed"].includes(item.status))); else unavailable.push("decisions");
    if (unavailable.length) setError(`Could not refresh ${unavailable.join(", ")}. Existing information is still shown where available.`);
    setBusy(false);
  }, []);

  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(timer);
  }, [active, refresh]);
  useEffect(() => {
    if (!active || !displayedRunId || !displayedRunStatus || !["succeeded", "failed", "cancelled"].includes(displayedRunStatus)) return;
    const timer = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(timer);
  }, [active, displayedRunId, displayedRunStatus, refresh]);

  const outcome = learning.outcomes.find(item => item.id === selectedTask) || learning.outcomes[0];
  const outcomePresentation = outcome ? taskPresentation(outcome) : null;
  useEffect(() => {
    const sequence = ++evidenceSequence.current;
    const id = outcome?.id;
    const timer = window.setTimeout(() => {
      if (!active || !id) { setEvidence(null); setEvidenceError(""); setEvidenceLoading(false); return; }
      setEvidence(null); setEvidenceError(""); setEvidenceLoading(true);
      void request<OutcomeEvidence>(`/api/learning/outcomes/${encodeURIComponent(id)}`)
        .then(next => { if (sequence === evidenceSequence.current) setEvidence(next); })
        .catch(reason => { if (sequence === evidenceSequence.current) setEvidenceError(reason instanceof Error ? reason.message : "Could not load this task's answer and sources."); })
        .finally(() => { if (sequence === evidenceSequence.current) setEvidenceLoading(false); });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [active, learningRevision, outcome?.id]);

  const eligible = state.sources.filter(source => isSourceEligible(source));
  const gmailReady = eligible.some(source => source.provider === "gmail") && state.settings.googleConnected && state.settings.googleLiveStatus !== "needs_attention";
  const pendingDrafts = state.drafts.filter(draft => draft.status === "draft");
  const attention = state.sources.filter(source => !isSourceEligible(source));
  const completed = learning.outcomes.filter(answered).length;
  const activeSkills = learning.skills.filter(skill => skill.status === "active");
  const suggestions = useMemo(() => [
    ...(!state.status.openai ? [{ id: "model", title: "Finish model setup", detail: "Connect the model before starting a chat.", page: "settings" as const }] : []),
    ...(pendingDrafts.length ? [{ id: "drafts", title: "Review your drafts", detail: `${pendingDrafts.length} ${pendingDrafts.length === 1 ? "draft is" : "drafts are"} ready for review.`, page: "drafts" as const }] : []),
    ...(attention.length ? [{ id: "sources", title: "Check source access", detail: `${attention.length} ${attention.length === 1 ? "source needs" : "sources need"} attention before use.`, page: "sources" as const }] : []),
    { id: "knowledge", title: eligible.length ? "Explore your sources" : "Connect a source", detail: eligible.length ? `${eligible.length} ${eligible.length === 1 ? "source is" : "sources are"} available for grounded answers.` : "Add a source to make Oron more useful to you.", page: "sources" as const },
  ], [state.status.openai, pendingDrafts.length, attention.length, eligible.length]);
  const suggestion = suggestions.find(item => item.id === selectedSuggestion) || suggestions[0];
  const insights = [
    { id: "requests", title: "Recorded requests", detail: metrics?.sampleDescription || "No measured request sample is available yet.", value: metrics ? String(metrics.sampleSize) : "—", chart: "bars" as const, series: metrics?.models.map(model => ({ label: model.model, value: model.totalRequests })) },
    { id: "outcomes", title: "Saved answers", detail: `${completed} of ${learning.outcomes.length} recorded outcomes saved an answer. This does not assess answer quality.`, value: String(completed) },
    { id: "sources", title: "Available sources", detail: `${attention.length} sources need attention. Availability is checked again for every answer.`, value: String(eligible.length) },
  ];
  const flow: { id: string; title: string; detail?: string; status: "complete" | "pending" | "error" }[] = outcome ? [
    { id: "request", title: "Request received", detail: taskTitle(outcome), status: "complete" },
    ...(outcome.route ? [{ id: "route", title: outcome.route.tier === "fast" ? "Quick answer route" : "Standard answer route", detail: outcome.route.web ? "Public web research was used." : "Answering from permitted context.", status: "complete" as const }] : []),
    { id: "result", title: answered(outcome) ? "Answer saved" : "Request did not complete", detail: evidence?.failureReason || ((citationCount(outcome) || 0) > 0 ? `${citationCount(outcome)} cited ${citationCount(outcome) === 1 ? "source" : "sources"} in the answer.` : undefined), status: answered(outcome) ? "complete" : "error" },
  ] : [];
  const recordedSteps = evidence?.stages?.map((stage, index, stages) => ({ id: stage, label: stageLabels[stage], status: index === stages.length - 1 && !answered(outcome!) ? "error" as const : "complete" as const }));
  const historicalFlow = evidence?.stages?.length ? [
    ...evidence.stages.map((stage, index, stages) => ({ id: stage, title: stageLabels[stage], detail: stage === "validate" && outcome?.route ? outcome.route.web ? "Public web research was requested." : "Answering from permitted context." : undefined, status: index === stages.length - 1 && !answered(outcome!) ? "error" as const : "complete" as const })),
    { id: "recorded-result", title: answered(outcome!) ? "Answer saved" : "Request did not complete", detail: evidence.failureReason, status: answered(outcome!) ? "complete" as const : "error" as const },
  ] : flow;
  const answerSections = (evidence?.reply?.sections || []).reduce<{ count: number; sections: { title: string; items: string[] }[] }>((preview, section) => {
    const items = section.items.slice(0, Math.max(0, 5 - preview.count));
    return items.length ? { count: preview.count + items.length, sections: [...preview.sections, { title: section.title, items }] } : preview;
  }, { count: 0, sections: [] }).sections;
  const dismissQuestion = useCallback(async () => {
    if (!evidence) return false;
    setQuestionBusy(true);
    try {
      await request(`/api/learning/outcomes/${encodeURIComponent(evidence.outcomeId)}/question/dismiss`, { method: "POST", body: "{}" });
      setEvidence(current => current?.outcomeId === evidence.outcomeId ? { ...current, followUpPending: false } : current);
      return true;
    } catch (reason) { setEvidenceError(reason instanceof Error ? reason.message : "Could not dismiss this question."); return false; }
    finally { setQuestionBusy(false); }
  }, [evidence]);
  const continueQuestion = useCallback(async (answer: string) => {
    if (!evidence) return;
    if (!answer) { await dismissQuestion(); return; }
    if (!evidence.conversationId) return;
    const scope = evidence.scope;
    if (!scope) return onPrompt("", evidence.conversationId);
    return onPrompt(answer, evidence.conversationId, scope);
  }, [dismissQuestion, evidence, onPrompt]);
  const dismissDecision = useCallback(async (id: string) => {
    try {
      await request(`/api/followups/${encodeURIComponent(id)}/dismiss`, { method: "POST", body: "{}" });
      setDecisions(current => current.filter(decision => decision.id !== id));
      return true;
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not dismiss this decision."); return false; }
  }, []);
  const completeCommitment = useCallback(async (id: string) => {
    try {
      await request(`/api/followups/${encodeURIComponent(id)}/complete`, { method: "POST", body: "{}" });
      setDecisions(current => current.filter(decision => decision.id !== id));
      await refresh();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not mark this commitment done.");
    }
  }, [refresh]);
  const stageDecision = useCallback(async (decision: Decision, value: string) => {
    if (!value) return dismissDecision(decision.id);
    const opened = await onPrompt(`${decision.title}: ${value}`);
    if (opened) setDecisionVersion(current => current + 1);
    return opened;
  }, [dismissDecision, onPrompt]);

  return <div className="agents-page">
    <header className="agents-page__header"><div><h1>Agents</h1><p>Oron’s skills and recent work.</p></div><button className="agents-quiet-button" type="button" disabled={busy} onClick={() => void refresh()} aria-label="Refresh agent activity"><RefreshCw size={16} className={busy ? "agents-spin" : ""} />Refresh</button></header>
    {error && <div className="agents-error" role="alert"><CircleAlert size={17} /><span>{error}</span><button type="button" onClick={() => void refresh()}>Try again</button></div>}
    <div className="agents-overview"><div className="agents-identity"><OronAvatar /><div><h2>Oron</h2><span><i className={state.status.openai ? "is-ready" : ""} />{state.status.openai ? "Ready to help" : "Needs setup"}</span></div></div><button className="agents-primary-button" type="button" onClick={() => { void onPrompt(""); }}>Open chat<ArrowUpRight size={15} /></button></div>
    {currentRun && <section className="agents-live-activity" aria-label="Current request"><p className="agents-live-activity__label">{currentRun.transport === "native" ? "Waiting for Oron’s answer" : "Live request"}</p><strong>{currentRun.objective || "Working on your request"}</strong>{sdkLive ? <><ExactThinking busy label="Oron is working" steps={runtime.activity} /><ExactDecisionFlow steps={runtime.activity.map(step => ({ id: `live-${step.id}`, title: step.label, status: step.status }))} /></> : <p className="agents-live-activity__waiting" role="status"><LoaderCircle size={15} className="agents-spin" aria-hidden="true" />Waiting for Oron’s answer. Detailed stages are unavailable for this request.</p>}</section>}
    {attentionRun && <section className="agents-live-activity agents-live-activity--attention" aria-label="Request needs attention"><p className="agents-live-activity__label">Request needs attention</p><strong>{attentionRun.objective || "Recent request"}</strong><p>Open the original chat to check whether an answer was saved before trying again.</p><button type="button" className="agents-open-chat" onClick={() => { void onPrompt("", attentionRun.conversationId); }}>Open original chat <ArrowUpRight size={14} /></button></section>}
    <div className="agents-columns"><div className="agents-main">
      <section className="agents-section"><div className="agents-section__heading"><h2>Skills</h2><span className="agents-skill-search"><input type="search" value={skillQuery} onChange={event => setSkillQuery(event.target.value)} aria-label="Find a skill" placeholder="Find a skill…" />{skillQuery && <button type="button" onClick={() => setSkillQuery("")}>Clear</button>}</span></div><div className="agents-skills">{ORON_SKILLS.filter(skill => `${skill.title} ${skill.detail}`.toLowerCase().includes(skillQuery.trim().toLowerCase())).map(skill => { const available = !currentRun && (!skill.requiresSources || eligible.length > 0) && (!skill.requiresGmail || gmailReady) && (state.status.openai || !!skill.page); return <button type="button" key={skill.id} className="agents-skill" disabled={!available} onClick={() => skill.page ? onNavigate(skill.page) : void onPrompt(skill.prompt || "")}><skill.icon size={18} /><span><strong>{skill.title}</strong><small>{available ? skill.detail : currentRun ? "Wait for the current request to finish." : skill.requiresGmail ? "Connect Gmail to use this skill." : skill.requiresSources ? "Add an available source first." : "Finish model setup first."}</small></span><ChevronRight size={15} /></button>; })}</div>{!ORON_SKILLS.some(skill => `${skill.title} ${skill.detail}`.toLowerCase().includes(skillQuery.trim().toLowerCase())) && <p className="agents-empty">No skills match “{skillQuery.trim()}”.</p>}{activeSkills.length > 0 && <div className="agents-custom-skills"><h3>Approved reply templates</h3>{activeSkills.map(skill => <p key={skill.id}><Check size={14} />{skill.definition.title}<small>v{skill.version}</small></p>)}</div>}</section>
      <LearnedWorkflows active={active} />
      <section className="agents-section"><div className="agents-section__heading"><h2>Recent tasks</h2><span>{learning.outcomes.length} recorded</span></div>{busy && !learning.outcomes.length ? <p role="status" className="agents-empty">Loading recent work…</p> : learning.outcomes.length ? <><div className="agents-task-selector"><label htmlFor="agents-task">View task</label><div className="agents-task-select"><select id="agents-task" value={outcome?.id || ""} onChange={event => setSelectedTask(event.target.value)}>{learning.outcomes.map(item => <option key={item.id} value={item.id}>{taskTitle(item)}</option>)}</select><ChevronDown aria-hidden="true" /></div></div><ExactTasks selectedId={outcome?.id} onSelect={setSelectedTask} tasks={learning.outcomes.slice(0, 8).map(item => ({ id: item.id, title: taskTitle(item), status: taskPresentation(item).status, statusLabel: taskPresentation(item).label, details: [taskPresentation(item).detail, ...((citationCount(item) || 0) > 0 ? [`${citationCount(item)} cited ${citationCount(item) === 1 ? "source" : "sources"}.`] : [])] }))} /></> : <p className="agents-empty">Tasks appear here after you ask Oron to do something.</p>}</section>
      <section className="agents-section"><div className="agents-section__heading"><h2>Selected task</h2><span>Recorded activity</span></div>{outcome ? <><p className="agents-selected-objective">{taskTitle(outcome)}</p>{outcomePresentation?.status === "pending" && <p className="agents-completion-note" role="status"><strong>Recorded result: {outcomePresentation.label}.</strong> {outcomePresentation.detail}</p>}{evidenceLoading && <p className="agents-empty" role="status">Loading task evidence…</p>}{evidenceError && <p className="agents-evidence-error" role="alert">{evidenceError}</p>}{evidence?.reply && <div className="agents-answer-preview"><h3>Saved answer</h3><p>{evidence.reply.summary}</p>{answerSections.length > 0 && <div className="agents-answer-preview__sections">{answerSections.map(section => <section key={section.title}><h4>{section.title}</h4><ul>{section.items.map((item, index) => <li key={`${section.title}-${index}`}>{item}</li>)}</ul></section>)}</div>}<ExactSources sources={evidence.reply.sources || []} /></div>}{evidence && !evidence.reply && <p className="agents-empty">{evidence.unavailableReason || "The saved answer is no longer available."}</p>}{evidence?.canContinue && evidence.conversationId && <button type="button" className="agents-open-chat" disabled={!!currentRun} onClick={() => { void onPrompt("", evidence.conversationId ?? undefined); }}>Open original chat <ArrowUpRight size={14} /></button>}{evidence?.reply?.followUp && evidence.followUpPending && evidence.scope && evidence.conversationId && <ExactQuestion key={evidence.outcomeId} question={evidence.reply.followUp} disabled={questionBusy || !!currentRun} onAnswer={continueQuestion} onDismiss={dismissQuestion} />}{evidence?.reply?.followUp && evidence.followUpPending && !evidence.scope && evidence.canContinue && evidence.conversationId && <section className="agents-question-handoff"><p>{evidence.reply.followUp}</p><small>Open the original chat to answer using its current context.</small><button type="button" disabled={!!currentRun} onClick={() => { void onPrompt("", evidence.conversationId ?? undefined); }}>Open original chat <ArrowUpRight size={14} /></button></section>}{recordedSteps?.length ? <ExactThinking key={`thinking-${outcome.id}`} busy={false} label="Recorded stages" steps={recordedSteps} /> : null}<ExactDecisionFlow key={`flow-${outcome.id}`} steps={historicalFlow} /></> : <p className="agents-empty">Select a completed task to see its recorded path.</p>}</section>
    </div><aside className="agents-aside" aria-label="Agent insights"><ExactInsights items={insights} /><ExactRecommendation key={suggestion.id} title={suggestion.title} body={suggestion.detail} options={suggestions.filter(item => item.id !== suggestion.id).map(item => ({ id: item.id, title: item.title, detail: item.detail }))} onChoose={setSelectedSuggestion} onPrimary={() => onNavigate(suggestion.page)} primaryLabel={suggestion.title === "Review your drafts" ? "Review drafts" : "Open"} />{decisions.length > 0 && <section className="agents-pending-decisions" aria-label="Decisions and commitments"><h2>Decisions and commitments</h2>{decisions.map(decision => decision.commitment ? <div key={decision.id}>
      <p><strong>{decision.title}</strong></p>
      {decision.detail && <p>{decision.detail}</p>}
      {decision.reminderSentAt && <p>Reminder sent</p>}
      <button type="button" className="agents-open-chat" onClick={() => { void onPrompt("", decision.commitment?.conversationId); }}>Open original chat <ArrowUpRight size={14} /></button>
      {decision.status === "snoozed" && decision.snoozedUntil && !decision.reminderSentAt && <p>Next reminder {new Date(decision.snoozedUntil).toLocaleString()}</p>}
      <form onSubmit={async event => {
        event.preventDefault();
        const form = event.currentTarget;
        const until = new Date(String(new FormData(form).get("until"))).getTime();
        if (!Number.isFinite(until) || until <= Date.now()) { setError("Choose a future reminder time."); return; }
        try {
          await request(`/api/followups/${encodeURIComponent(decision.id)}/snooze`, { method: "POST", body: JSON.stringify({ until, expectedRevision: decision.reminderRevision ?? 0 }) });
          form.reset();
          await refresh();
        } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not move this reminder."); }
      }}>
        <label>Remind me again ({Intl.DateTimeFormat().resolvedOptions().timeZone}) <input required type="datetime-local" name="until" /></label>
        <button type="submit" className="agents-quiet-button">Set reminder</button>
      </form>
      <button type="button" className="agents-quiet-button" onClick={() => { void completeCommitment(decision.id); }}>Mark done</button>
    </div> : <ExactQuestion key={`${decision.id}-${decisionVersion}`} primaryLabel="Review in chat" question={[decision.title, decision.detail].filter(Boolean).join(" — ")} disabled={!!currentRun} onAnswer={value => stageDecision(decision, value)} onDismiss={() => dismissDecision(decision.id)} />)}</section>}</aside></div>
  </div>;
}
