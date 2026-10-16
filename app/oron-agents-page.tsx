"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, RefreshCw, Bot, Check, CircleAlert, ChevronRight } from "lucide-react";
import { OronAvatar } from "@/components/oron/marks";
import { useOronRuntime } from "@/components/oron/agent-runtime";
import { ExactThinking, ExactDecisionFlow, ExactInsights, ExactQuestion, ExactRecommendation, ExactTasks } from "@/components/oron/exact-agent-cards";
import { ORON_SKILLS } from "@/components/oron/agent-skills";
import { isSourceEligible } from "@/lib/oron/knowledge";
import type { MetricsResponse } from "@/lib/oron/metrics";
import { readReply, request, type Navigate, type State } from "./oron-shared";

type Outcome = { id: string; objective: string; result: string; observableResult: unknown; conversationId?: string; sourceIds?: string[]; latencyMs?: number; route?: { tier?: string; web?: boolean; reason?: string } };
type Learning = { outcomes: Outcome[]; skills: { id: string; status: string; version: number; definition: { title: string } }[] };
type Decision = { id: string; title: string; detail?: string; kind: string; status: string; sourceUrl?: string };
const emptyLearning: Learning = { outcomes: [], skills: [] };
const answered = (outcome: Outcome) => outcome.result === "answered" || outcome.result === "success";
function citationCount(outcome: Outcome) { const value = outcome.observableResult; return value && typeof value === "object" && "citationCount" in value && typeof value.citationCount === "number" ? value.citationCount : null; }

export default function Agents({ active, state, onNavigate, onPrompt }: { active: boolean; state: State; onNavigate: Navigate; onPrompt: (text: string) => void }) {
  const runtime = useOronRuntime();
  const runBusy = runtime.activity.some(step => step.status === "pending");
  const [learning, setLearning] = useState<Learning>(emptyLearning);
  const [metrics, setMetrics] = useState<MetricsResponse | null>(null);
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [selectedTask, setSelectedTask] = useState<string | null>(null);
  const [skillQuery, setSkillQuery] = useState("");
  const [selectedSuggestion, setSelectedSuggestion] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    setBusy(true); setError("");
    try {
      const [next, measured, followups] = await Promise.all([request<Learning>("/api/learning"), request<MetricsResponse>("/api/metrics"), request<{ followups: Decision[] }>("/api/followups")]);
      setLearning(next); setMetrics(measured); setDecisions(followups.followups.filter(item => item.kind === "decision" && ["active", "snoozed"].includes(item.status)));
    } catch (error) { setError(error instanceof Error ? error.message : "Could not load agent activity. Try refreshing."); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => { if (active) void refresh(); }, [active, refresh]);
  const eligible = state.sources.filter(source => isSourceEligible(source));
  const gmailReady = eligible.some(source => source.provider === "gmail") && state.settings.googleConnected;
  const pendingDrafts = state.drafts.filter(draft => draft.status === "draft");
  const attention = state.sources.filter(source => !isSourceEligible(source));
  const latestAssistant = state.messages.findLast(message => message.role === "assistant");
  const latest = latestAssistant ? readReply(latestAssistant.content) : null;
  const outcome = learning.outcomes.find(item => item.id === selectedTask) || learning.outcomes[0];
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
    { id: "requests", title: "Recorded requests", detail: "The latest measured sample, not lifetime usage.", value: String(metrics?.sampleSize ?? learning.outcomes.length), chart: "bars" as const, series: metrics?.models.map(model => ({ label: model.model, value: model.totalRequests })) },
    { id: "outcomes", title: "Answered requests", detail: `${completed} of the latest ${learning.outcomes.length} outcomes recorded an answer. This does not score answer accuracy.`, value: String(completed) },
    { id: "sources", title: "Available sources", detail: `${attention.length} sources need attention. Availability is checked again for every answer.`, value: String(eligible.length) },
  ];
  const flow: { id: string; title: string; detail?: string; status: "complete" | "pending" | "error" }[] = outcome ? [
    { id: "request", title: "Request received", detail: outcome.objective || "File-only request", status: "complete" },
    ...(outcome.route ? [{ id: "route", title: outcome.route.tier === "fast" ? "Quick answer route" : "Standard answer route", detail: outcome.route.web ? "Public web research was used." : "Answering from permitted context.", status: "complete" as const }] : []),
    { id: "result", title: answered(outcome) ? "Answer saved" : "Request did not complete", detail: (citationCount(outcome) || 0) > 0 ? `${citationCount(outcome)} cited sources in the answer.` : undefined, status: answered(outcome) ? "complete" : "error" },
  ] : [];

  return <div className="agents-page">
    <header className="agents-page__header"><div><h1>Agents</h1><p>Oron’s skills and recent work.</p></div><button className="agents-quiet-button" type="button" disabled={busy} onClick={() => void refresh()} aria-label="Refresh agent activity"><RefreshCw size={16} className={busy ? "agents-spin" : ""} />Refresh</button></header>
    {error && <div className="agents-error" role="alert"><CircleAlert size={17} /><span>{error}</span><button type="button" onClick={() => void refresh()}>Try again</button></div>}
    <div className="agents-overview"><div className="agents-identity"><OronAvatar /><div><h2>Oron</h2><span><i className={state.status.openai ? "is-ready" : ""} />{state.status.openai ? "Ready to help" : "Needs setup"}</span></div></div><button className="agents-primary-button" type="button" onClick={() => onPrompt("")}>Open chat<ArrowUpRight size={15} /></button></div>
    {runtime.activity.length > 0 && <div className="agents-live-activity"><ExactThinking busy={runBusy} label={runBusy ? "Oron is working" : runtime.error ? "Last request needs attention" : "Latest agent activity"} steps={runtime.activity} /></div>}
    <div className="agents-columns"><div className="agents-main">
      <section className="agents-section"><div className="agents-section__heading"><h2>Skills</h2><input type="search" value={skillQuery} onChange={event => setSkillQuery(event.target.value)} aria-label="Find a skill" placeholder="Find a skill…" /></div><div className="agents-skills">{ORON_SKILLS.filter(skill => `${skill.title} ${skill.detail}`.toLowerCase().includes(skillQuery.toLowerCase())).map(skill => { const available = (!skill.requiresSources || eligible.length > 0) && (!skill.requiresGmail || gmailReady) && (state.status.openai || !!skill.page); return <button type="button" key={skill.id} className="agents-skill" disabled={!available} onClick={() => skill.page ? onNavigate(skill.page) : onPrompt(skill.prompt || "")}><skill.icon size={18} /><span><strong>{skill.title}</strong><small>{available ? skill.detail : skill.requiresGmail ? "Connect Gmail to use this skill." : skill.requiresSources ? "Add an available source first." : "Finish model setup first."}</small></span><ChevronRight size={15} /></button>; })}</div>{activeSkills.length > 0 && <div className="agents-custom-skills"><h3>Approved reply templates</h3>{activeSkills.map(skill => <p key={skill.id}><Check size={14} />{skill.definition.title}<small>v{skill.version}</small></p>)}</div>}</section>
      <section className="agents-section"><div className="agents-section__heading"><h2>Recent tasks</h2><span>{learning.outcomes.length} recorded</span></div>{busy && !learning.outcomes.length ? <p role="status" className="agents-empty">Loading recent work…</p> : learning.outcomes.length ? <><div className="agents-task-selector"><label htmlFor="agents-task">View task</label><select id="agents-task" value={outcome?.id || ""} onChange={event => setSelectedTask(event.target.value)}>{learning.outcomes.slice(0, 20).map(item => <option key={item.id} value={item.id}>{item.objective || "File-only request"}</option>)}</select></div><ExactTasks tasks={learning.outcomes.slice(0, 8).map(item => ({ id: item.id, title: item.objective || "File-only request", status: answered(item) ? "completed" : "failed", details: [answered(item) ? "The response was saved to its conversation." : "The request ended without a saved answer.", ...((citationCount(item) || 0) > 0 ? [`${citationCount(item)} sources cited.`] : [])], onRetry: !answered(item) && item.objective.trim() ? () => onPrompt(item.objective) : undefined }))} /></> : <p className="agents-empty">Tasks appear here after you ask Oron to do something.</p>}</section>
      <section className="agents-section"><div className="agents-section__heading"><h2>Decisions and actions</h2><span>Recorded activity</span></div>{outcome ? <ExactDecisionFlow steps={runBusy ? runtime.activity.map(step => ({ id: step.id, title: step.label, status: step.status })) : flow} /> : <p className="agents-empty">Select a completed task to see its recorded path.</p>}{decisions.map(decision => <ExactQuestion key={decision.id} question={[decision.title, decision.detail].filter(Boolean).join(" — ")} onAnswer={value => { if (value) onPrompt(`${decision.title}: ${value}`); }} />)}</section>
    </div><aside className="agents-aside" aria-label="Agent insights"><ExactInsights items={insights} /><ExactRecommendation key={suggestion.id} title={suggestion.title} body={suggestion.detail} options={suggestions.filter(item => item.id !== suggestion.id).map(item => ({ id: item.id, title: item.title, detail: item.detail }))} onChoose={setSelectedSuggestion} onPrimary={() => onNavigate(suggestion.page)} primaryLabel={suggestion.title === "Review your drafts" ? "Review drafts" : "Open"} />{latest?.followUp && <ExactQuestion key={latest.followUp} question={latest.followUp} onAnswer={value => { if (value) onPrompt(value); }} />}</aside></div>
  </div>;
}
