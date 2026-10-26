"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, CalendarClock, Mic, Plug, Shuffle, Sparkles, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { request } from "./oron-shared";

type Data = Record<string, unknown>;
type Loaded<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };

function when(value: number | string | null | undefined) {
  if (value === null || value === undefined) return "Not scheduled";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Unavailable" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(parsed);
}

/** Small fetch-on-mount hook shared by the capability cards; refresh() reloads. */
function useLoad<T>(path: string) {
  const [state, setState] = useState<Loaded<T>>({ status: "loading" });
  const [key, setKey] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch(path, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const body = await response.json().catch(() => ({})) as T & { error?: string };
        if (!response.ok) throw new Error(body.error || "That could not be loaded");
        if (!controller.signal.aborted) setState({ status: "ready", data: body });
      })
      .catch(error => { if (!controller.signal.aborted) setState({ status: "error", message: error instanceof Error ? error.message : "That could not be loaded" }); });
    return () => controller.abort();
  }, [path, key]);
  const refresh = useCallback(() => { setState(current => current.status === "ready" ? current : { status: "loading" }); setKey(k => k + 1); }, []);
  return { state, refresh };
}

function CardHeader({ icon: Icon, title, text, onRefresh }: { icon: typeof Bot; title: string; text: string; onRefresh?: () => void }) {
  return (
    <div className="settings-title capability-title">
      <Icon size={19} aria-hidden="true" />
      <div><h2>{title}</h2><p>{text}</p></div>
      {onRefresh && <Button type="button" variant="ghost" size="sm" onClick={onRefresh} aria-label={`Refresh ${title.toLowerCase()}`}><RefreshCw aria-hidden="true" size={16} /></Button>}
    </div>
  );
}

function Notice({ notice }: { notice: { kind: "ok" | "error"; text: string } | null }) {
  if (!notice) return null;
  return <p className={`capability-notice capability-notice--${notice.kind}`} role={notice.kind === "error" ? "alert" : "status"}>{notice.text}</p>;
}

function useAction(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const run = useCallback(async (work: () => Promise<string | void>) => {
    setBusy(true);
    try { const text = await work(); setNotice(text ? { kind: "ok", text } : null); onDone(); }
    catch (error) { setNotice({ kind: "error", text: error instanceof Error ? error.message : "That did not work" }); }
    finally { setBusy(false); }
  }, [onDone]);
  return { busy, notice, run };
}

type Job = { id: string; title: string; status: string; schedule: { type: string; time: string; date?: string; weekday?: number }; action: { type: string; text?: string; prompt?: string }; nextRunAt: number | null; lastRunStatus?: string; runCount: number; timeZone: string };
type JobsView = { jobs: Job[]; summary: { active: number; paused: number; uncertainRuns: number; uncertain?: Array<{ jobId: string; runId: string; scheduledFor: number }> } };
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function JobsCard() {
  const { state, refresh } = useLoad<JobsView>("/api/jobs");
  const { busy, notice, run } = useAction(refresh);
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [type, setType] = useState<"once" | "daily" | "weekly">("once");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("09:00");
  const [weekday, setWeekday] = useState(1);
  const [respectQuietHours, setRespectQuietHours] = useState(true);
  const schedule = type === "once" ? { type, date, time } : type === "daily" ? { type, time } : { type, weekday, time };
  const create = () => run(async () => {
    await request("/api/jobs", { method: "POST", body: JSON.stringify({ title: title.trim() || text.trim().slice(0, 60), schedule, action: { type: "reminder", text: text.trim() }, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, respectQuietHours, missedPolicy: "catch_up_once" }) });
    setTitle(""); setText(""); setDate("");
    return "Reminder scheduled";
  });
  const act = (id: string, action: string) => run(async () => { await request(`/api/jobs/${encodeURIComponent(id)}/${action}`, { method: "POST", body: "{}" }); });
  const acknowledge = (jobId: string, runId: string, received: boolean) => run(async () => { await request(`/api/jobs/${encodeURIComponent(jobId)}/runs/${encodeURIComponent(runId)}/acknowledge`, { method: "POST", body: JSON.stringify({ received }) }); return received ? "Marked as received" : "Marked as not received, it will be resent"; });
  const describe = (job: Job) => job.schedule.type === "once" ? `Once on ${job.schedule.date} at ${job.schedule.time}` : job.schedule.type === "daily" ? `Daily at ${job.schedule.time}` : `Every ${WEEKDAYS[job.schedule.weekday ?? 0]} at ${job.schedule.time}`;
  return (
    <Card render={<section />} className="settings-card capability-card" data-testid="jobs-card">
      <CardHeader icon={CalendarClock} title="Scheduled jobs" text="Reminders and prompts that run on a schedule, in your time zone. Quiet hours are on by default." onRefresh={refresh} />
      <div className="capability-form">
        <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="Title (optional)" aria-label="Job title" maxLength={120} />
        <Textarea value={text} onChange={e => setText(e.target.value)} placeholder="What should Oron send?" aria-label="Reminder text" rows={2} maxLength={2000} />
        <div className="capability-row">
          <select aria-label="Schedule type" value={type} onChange={e => setType(e.target.value as typeof type)}>
            <option value="once">Once</option><option value="daily">Daily</option><option value="weekly">Weekly</option>
          </select>
          {type === "once" && <Input type="date" aria-label="Date" value={date} onChange={e => setDate(e.target.value)} />}
          {type === "weekly" && <select aria-label="Weekday" value={weekday} onChange={e => setWeekday(Number(e.target.value))}>{WEEKDAYS.map((name, index) => <option key={name} value={index}>{name}</option>)}</select>}
          <Input type="time" aria-label="Time" value={time} onChange={e => setTime(e.target.value)} />
          <label className="capability-toggle"><span>Respect quiet hours</span><Switch checked={respectQuietHours} onCheckedChange={setRespectQuietHours} aria-label="Respect quiet hours" /></label>
          <Button type="button" variant="default" size="sm" disabled={busy || !text.trim() || (type === "once" && !date)} onClick={create}>Schedule</Button>
        </div>
      </div>
      <Notice notice={notice} />
      {state.status === "loading" && <p>Loading jobs…</p>}
      {state.status === "error" && <p>{state.message}</p>}
      {state.status === "ready" && (
        <>
          {state.data.summary.uncertain && state.data.summary.uncertain.length > 0 && (
            <ul className="capability-list capability-list--attention" aria-label="Unconfirmed deliveries">
              {state.data.summary.uncertain.map(item => (
                <li key={item.runId}>
                  <span>Did the message scheduled for {when(item.scheduledFor)} arrive? Oron will not resend until you say.</span>
                  <span className="capability-actions">
                    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => acknowledge(item.jobId, item.runId, true)}>Yes, it arrived</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => acknowledge(item.jobId, item.runId, false)}>No, resend</Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {state.data.jobs.length === 0 ? <p className="capability-empty">No jobs yet</p> : (
            <ul className="capability-list" aria-label="Jobs">
              {state.data.jobs.map(job => (
                <li key={job.id} data-status={job.status}>
                  <div>
                    <strong>{job.title}</strong>
                    <span>{describe(job)} · {job.timeZone}</span>
                    <small>{job.status === "active" ? `Next ${when(job.nextRunAt)}` : job.status} · {job.runCount} run{job.runCount === 1 ? "" : "s"}{job.lastRunStatus ? ` · last ${job.lastRunStatus}` : ""}</small>
                  </div>
                  <span className="capability-actions">
                    {job.status === "active" && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => act(job.id, "pause")}>Pause</Button>}
                    {job.status === "paused" && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => act(job.id, "resume")}>Resume</Button>}
                    {(job.status === "active" || job.status === "paused") && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => act(job.id, "cancel")}>Cancel</Button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

type Skill = { id: string; name?: string; version: number; status?: string; definition?: { name?: string; title?: string }; packageMeta?: { name?: string; version?: string } };
type Proposal = { id: string; status: string; baseSkillId?: string | null; baseVersion?: number; lesson?: string; origin?: string; evaluation?: { passed?: boolean; passRate?: number } | null; definition?: { name?: string; title?: string }; templateChangeNeeded?: boolean; archivedFrom?: string };
type LearningState = { skills: Skill[]; proposals: Proposal[] };

export function SkillsCard({ improvementEnabled, onImprovementEnabled }: { improvementEnabled: boolean; onImprovementEnabled: (next: boolean) => Promise<void> }) {
  const { state, refresh } = useLoad<LearningState>("/api/learning");
  const { busy, notice, run } = useAction(refresh);
  const [packageText, setPackageText] = useState("");
  const [inspection, setInspection] = useState<Data | null>(null);
  const parsePackage = () => { try { return JSON.parse(packageText) as Data; } catch { throw new Error("Paste the package as JSON"); } };
  const inspect = () => run(async () => { const result = await request<Data>("/api/learning/skills/inspect", { method: "POST", body: JSON.stringify({ package: parsePackage() }) }); setInspection(result); });
  const importPackage = () => run(async () => { await request("/api/learning/skills/import", { method: "POST", body: JSON.stringify({ package: parsePackage() }) }); setInspection(null); setPackageText(""); return "Imported as a proposal. Evaluate and promote it below"; });
  const proposalAction = (id: string, action: string) => run(async () => { await request(`/api/learning/proposals/${encodeURIComponent(id)}/${action}`, { method: "POST", body: "{}" }); });
  const skillAction = (id: string, action: string) => run(async () => { await request(`/api/learning/skills/${encodeURIComponent(id)}/${action}`, { method: "POST", body: "{}" }); return action === "improve" ? "Checked traces for a proposal" : undefined; });
  const exportSkill = (id: string) => run(async () => {
    const pkg = await request<Data>(`/api/learning/skills/${encodeURIComponent(id)}/export`);
    const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = `${String(pkg.name || id)}.skill.json`; a.click(); URL.revokeObjectURL(url);
  });
  const skillName = (skill: Skill) => skill.definition?.title || skill.packageMeta?.name || skill.definition?.name || skill.name || skill.id;
  const findings = inspection && Array.isArray(inspection.findings) ? inspection.findings as Array<{ severity: string; message: string }> : [];
  const errors = findings.filter(f => f.severity === "error").map(f => f.message);
  const warnings = findings.filter(f => f.severity !== "error").map(f => f.message);
  const pkg = inspection && inspection.package && typeof inspection.package === "object" ? inspection.package as Data : null;
  const manifest = pkg && pkg.manifest && typeof pkg.manifest === "object" ? pkg.manifest as Data : null;
  return (
    <Card render={<section />} className="settings-card capability-card" data-testid="skills-card">
      <CardHeader icon={Sparkles} title="Skills" text="Portable reply skills you import and review. Nothing runs until you evaluate and promote it." onRefresh={refresh} />
      <div className="capability-toggle">
        <span>Propose improvements from reviewed traces</span>
        <Switch checked={improvementEnabled} onCheckedChange={next => void onImprovementEnabled(next)} aria-label="Propose skill improvements from traces" />
      </div>
      <div className="capability-form">
        <Textarea value={packageText} onChange={e => { setPackageText(e.target.value); setInspection(null); }} placeholder='Paste an oron-skill-package/1 JSON file' aria-label="Skill package JSON" rows={3} />
        <div className="capability-row">
          <Button type="button" size="sm" variant="outline" disabled={busy || !packageText.trim()} onClick={inspect}>Inspect</Button>
          <Button type="button" size="sm" variant="default" disabled={busy || !inspection || inspection.ok !== true} onClick={importPackage}>Import as proposal</Button>
        </div>
        {inspection && (
          <div className="capability-inspection" data-testid="skill-inspection">
            <strong>{String(pkg?.name || "package")} {pkg?.version ? `v${String(pkg.version)}` : ""}</strong>
            <span>{inspection.ok === true ? "Looks valid" : "Rejected"}{manifest && Array.isArray(manifest.capabilities) ? ` · capabilities: ${(manifest.capabilities as string[]).join(", ") || "none"}` : ""}{inspection.packageHash ? ` · hash ${String(inspection.packageHash).slice(0, 12)}` : ""}</span>
            {errors.length > 0 && <ul>{errors.map(error => <li key={error}>{error}</li>)}</ul>}
            {warnings.length > 0 && <ul>{warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>}
          </div>
        )}
      </div>
      <Notice notice={notice} />
      {state.status === "loading" && <p>Loading skills…</p>}
      {state.status === "error" && <p>{state.message}</p>}
      {state.status === "ready" && (
        <>
          <h3>Active skills</h3>
          {state.data.skills.length === 0 ? <p className="capability-empty">No skills yet</p> : (
            <ul className="capability-list" aria-label="Skills">
              {state.data.skills.map(skill => (
                <li key={skill.id} data-status={skill.status === "disabled" ? "disabled" : "enabled"}>
                  <div><strong>{skillName(skill)}</strong><span>v{skill.version}{skill.packageMeta?.version ? ` · package ${skill.packageMeta.version}` : ""} · {skill.status === "disabled" ? "disabled" : "enabled"}</span></div>
                  <span className="capability-actions">
                    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => skillAction(skill.id, skill.status === "disabled" ? "enable" : "disable")}>{skill.status === "disabled" ? "Enable" : "Disable"}</Button>
                    <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => exportSkill(skill.id)}>Export</Button>
                    {improvementEnabled && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => skillAction(skill.id, "improve")}>Propose improvement</Button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <h3>Proposals</h3>
          {state.data.proposals.length === 0 ? <p className="capability-empty">No proposals</p> : (
            <ul className="capability-list" aria-label="Skill proposals">
              {state.data.proposals.map(proposal => (
                <li key={proposal.id} data-status={proposal.status}>
                  <div>
                    <strong>{proposal.definition?.title || proposal.definition?.name || proposal.id}</strong>
                    <span>{proposal.status}{proposal.origin ? ` · ${proposal.origin}` : ""}{proposal.baseSkillId ? ` · revises v${proposal.baseVersion ?? "?"}` : ""}{proposal.evaluation ? ` · replay ${proposal.evaluation.passed ? "passed" : "failed"}` : ""}</span>
                    {proposal.lesson && <small>{proposal.lesson}</small>}
                  </div>
                  <span className="capability-actions">
                    {(proposal.status === "proposed" || proposal.status === "evaluated" || proposal.status === "failed") && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => proposalAction(proposal.id, "evaluate")}>Evaluate</Button>}
                    {proposal.status === "evaluated" && proposal.evaluation?.passed && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => proposalAction(proposal.id, "promote")}>Promote</Button>}
                    {proposal.status !== "rejected" && proposal.status !== "archived" && proposal.status !== "promoted" && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => proposalAction(proposal.id, "reject")}>Reject</Button>}
                    {proposal.status !== "archived" && proposal.status !== "promoted" && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => proposalAction(proposal.id, "archive")}>Archive</Button>}
                    {proposal.status === "archived" && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => proposalAction(proposal.id, "restore")}>Restore</Button>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

type Profile = { id: string; label: string; purpose: string; maxChildren: number; maxDepth: number; budgetMs: number; maxCitations: number; privacySlice: string; writes: boolean };
type SpecialistTask = { id: string; requestText: string; status: string; budget: { totalMs: number }; createdAt: number; synthesis?: { summary: string; limitations: string[]; evidence: Array<{ id: string; title: string; reference: string; snippet: string; kind: string }>; perSpecialist: Array<{ childId: string; profileId: string; status: string; evidence: number; detail?: string }> } };
type SourceOption = { id: string; title?: string; status?: string; accessStatus?: string };
export function SpecialistsCard() {
  const { state, refresh } = useLoad<{ profiles: Profile[] }>("/api/specialists");
  const tasks = useLoad<{ tasks: SpecialistTask[] }>("/api/specialists/tasks");
  const sources = useLoad<SourceOption[] | { sources: SourceOption[] }>("/api/sources");
  const { busy, notice, run } = useAction(() => { refresh(); tasks.refresh(); });
  const [requestText, setRequestText] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [date, setDate] = useState("");
  const [publicQuery, setPublicQuery] = useState("");
  const options: SourceOption[] = sources.state.status === "ready" ? (Array.isArray(sources.state.data) ? sources.state.data : sources.state.data.sources ?? []).filter(s => ["ready", "stale"].includes(String(s.status ?? "ready")) && !["revoked", "denied", "disconnected", "forgotten"].includes(String(s.accessStatus ?? ""))) : [];
  const toggle = (id: string) => setPicked(current => current.includes(id) ? current.filter(x => x !== id) : current.length >= 3 ? current : [...current, id]);
  const start = () => run(async () => {
    const specialists: Array<Record<string, unknown>> = picked.map(id => ({ profileId: "document-analyst", sourceIds: [id] }));
    if (date) specialists.push({ profileId: "calendar-analyst", date });
    if (publicQuery.trim()) specialists.push({ profileId: "public-researcher", query: publicQuery.trim() });
    const result = await request<{ task: SpecialistTask }>("/api/specialists/tasks", { method: "POST", body: JSON.stringify({ requestText: requestText.trim(), specialists }) });
    setRequestText(""); setPicked([]); setDate(""); setPublicQuery("");
    return `Joined task ${result.task.status}: ${result.task.synthesis?.summary ?? ""}`.slice(0, 200);
  });
  const cancel = (id: string) => run(async () => { await request(`/api/specialists/tasks/${encodeURIComponent(id)}/cancel`, { method: "POST", body: "{}" }); return "Task cancelled"; });
  return (
    <Card render={<section />} className="settings-card capability-card" data-testid="specialists-card">
      <CardHeader icon={Bot} title="Specialists" text="Read-only helper profiles. A joined task runs them in parallel, each on its own slice, and reports evidence for you to read. Never any writes or approvals." onRefresh={() => { refresh(); tasks.refresh(); sources.refresh(); }} />
      {state.status === "loading" && <p>Loading profiles…</p>}
      {state.status === "error" && <p>{state.message}</p>}
      {state.status === "ready" && (
        <ul className="capability-list" aria-label="Specialist profiles">
          {state.data.profiles.map(profile => (
            <li key={profile.id}>
              <div>
                <strong>{profile.label}</strong>
                <span>{profile.purpose}</span>
                <small>Up to {profile.maxChildren} parallel · {Math.round(profile.budgetMs / 1000)} s each · {profile.maxCitations} citations · {profile.privacySlice === "public_only" || profile.privacySlice === "public" ? "public web only" : profile.privacySlice === "selected_sources" ? "selected sources only" : profile.privacySlice === "calendar_agenda" ? "one calendar range" : profile.privacySlice} · read-only</small>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="capability-form" data-testid="specialist-task-form">
        <Textarea value={requestText} onChange={e => setRequestText(e.target.value)} placeholder="What should the specialists look into?" aria-label="Joined task request" maxLength={600} rows={2} />
        {options.length > 0 && (
          <div className="capability-row" role="group" aria-label="Documents for the analyst (up to 3)">
            {options.slice(0, 12).map(source => (
              <label key={source.id} className="capability-check"><input type="checkbox" checked={picked.includes(source.id)} onChange={() => toggle(source.id)} /> {source.title || source.id}</label>
            ))}
          </div>
        )}
        <div className="capability-row">
          <Input type="date" value={date} onChange={e => setDate(e.target.value)} aria-label="Calendar day for the analyst (optional)" />
          <Input value={publicQuery} onChange={e => setPublicQuery(e.target.value)} placeholder="Public web question (optional)" aria-label="Public research query" maxLength={200} />
          <Button type="button" onClick={start} disabled={busy || !requestText.trim() || (!picked.length && !date && !publicQuery.trim())}>Run joined task</Button>
        </div>
        {notice && <p role="status" className={notice.kind === "error" ? "capability-error" : undefined}>{notice.text}</p>}
      </div>
      {tasks.state.status === "ready" && tasks.state.data.tasks.length > 0 && (
        <ul className="capability-list" aria-label="Recent joined tasks">
          {tasks.state.data.tasks.slice(0, 5).map(task => (
            <li key={task.id}>
              <div>
                <strong>{task.requestText}</strong>
                <span>{task.status}{task.synthesis ? ` · ${task.synthesis.summary}` : ""}</span>
                {task.synthesis && <small>{task.synthesis.limitations.join(". ")}</small>}
                {task.synthesis && task.synthesis.evidence.slice(0, 4).map(item => <small key={item.id}>{item.kind}: {item.title} · {item.snippet.slice(0, 140)}</small>)}
              </div>
              {["queued", "running"].includes(task.status) && <Button type="button" variant="outline" size="sm" onClick={() => cancel(task.id)} disabled={busy}>Cancel</Button>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

type McpTool = { name: string; description: string };
type Connection = { id: string; label: string; url: string; status: string; server: { name: string; version: string }; tools: McpTool[]; allowedTools: string[]; toolsRevision: string; invalidReason?: string; hasToken: boolean; callCount: number; lastCallAt?: number };
export function McpCard() {
  const { state, refresh } = useLoad<{ connections: Connection[] }>("/api/mcp-connections");
  const { busy, notice, run } = useAction(refresh);
  const [url, setUrl] = useState("");
  const [label, setLabel] = useState("");
  const [token, setToken] = useState("");
  const [preview, setPreview] = useState<{ server: { name: string; version: string }; tools: McpTool[]; toolsRevision: string } | null>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const inspect = () => run(async () => { const result = await request<typeof preview>("/api/mcp-connections/inspect", { method: "POST", body: JSON.stringify({ url: url.trim(), token: token || undefined }) }); setPreview(result); });
  const connect = () => run(async () => { await request("/api/mcp-connections", { method: "POST", body: JSON.stringify({ url: url.trim(), label: label.trim() || undefined, token: token || undefined }) }); setPreview(null); setUrl(""); setLabel(""); setToken(""); return "Connected. Choose which tools to allow, then approve"; });
  const toggleTool = (id: string, name: string) => setPicked(current => { const list = current[id] ?? []; return { ...current, [id]: list.includes(name) ? list.filter(n => n !== name) : [...list, name] }; });
  const approve = (connection: Connection) => run(async () => { await request(`/api/mcp-connections/${encodeURIComponent(connection.id)}/approve`, { method: "POST", body: JSON.stringify({ allowedTools: picked[connection.id] ?? [], toolsRevision: connection.toolsRevision }) }); return "Approved"; });
  const act = (id: string, action: string) => run(async () => { const result = await request<Data>(`/api/mcp-connections/${encodeURIComponent(id)}/${action}`, { method: "POST", body: "{}" }); if (action === "refresh") return result.drift ? "The tool list changed, review it again" : "No changes on the server"; if (action === "revoke") return "Revoked and token removed"; });
  return (
    <Card render={<section />} className="settings-card capability-card" data-testid="mcp-card">
      <CardHeader icon={Plug} title="Remote MCP tools" text="Connect an https MCP server, review its tools, and allow only the ones you want. Results are treated as data, never instructions." onRefresh={refresh} />
      <div className="capability-form">
        <div className="capability-row">
          <Input value={url} onChange={e => { setUrl(e.target.value); setPreview(null); }} placeholder="https://server.example/mcp" aria-label="MCP server URL" />
          <Input value={label} onChange={e => setLabel(e.target.value)} placeholder="Label (optional)" aria-label="Connection label" maxLength={80} />
          <Input value={token} onChange={e => setToken(e.target.value)} type="password" placeholder="Bearer token (optional)" aria-label="Bearer token" autoComplete="off" />
        </div>
        <div className="capability-row">
          <Button type="button" size="sm" variant="outline" disabled={busy || !url.trim()} onClick={inspect}>Inspect</Button>
          <Button type="button" size="sm" variant="default" disabled={busy || !preview} onClick={connect}>Connect for review</Button>
        </div>
        {preview && (
          <div className="capability-inspection" data-testid="mcp-inspection">
            <strong>{preview.server.name} {preview.server.version}</strong>
            <span>{preview.tools.length} tool{preview.tools.length === 1 ? "" : "s"} · schema {preview.toolsRevision.slice(0, 12)}</span>
            <ul>{preview.tools.map(tool => <li key={tool.name}><code>{tool.name}</code> {tool.description}</li>)}</ul>
          </div>
        )}
      </div>
      <Notice notice={notice} />
      {state.status === "loading" && <p>Loading connections…</p>}
      {state.status === "error" && <p>{state.message}</p>}
      {state.status === "ready" && (state.data.connections.length === 0 ? <p className="capability-empty">No remote servers connected</p> : (
        <ul className="capability-list capability-list--stacked" aria-label="MCP connections">
          {state.data.connections.map(connection => (
            <li key={connection.id} data-status={connection.status}>
              <div>
                <strong>{connection.label}</strong>
                <span>{connection.server.name} {connection.server.version} · {connection.url}</span>
                <small>{connection.status.replace("_", " ")}{connection.invalidReason ? ` · ${connection.invalidReason}` : ""} · {connection.hasToken ? "token stored" : "no token"} · {connection.callCount} call{connection.callCount === 1 ? "" : "s"}</small>
                {(connection.status === "pending_review" || connection.status === "invalidated") && (
                  <fieldset className="capability-tools">
                    <legend>Allow these tools</legend>
                    {connection.tools.map(tool => (
                      <label key={tool.name}>
                        <input type="checkbox" checked={(picked[connection.id] ?? []).includes(tool.name)} onChange={() => toggleTool(connection.id, tool.name)} />
                        <code>{tool.name}</code> <span>{tool.description}</span>
                      </label>
                    ))}
                  </fieldset>
                )}
                {connection.status === "active" && <small>Allowed: {connection.allowedTools.join(", ")}</small>}
              </div>
              <span className="capability-actions">
                {(connection.status === "pending_review" || connection.status === "invalidated") && <Button type="button" size="sm" variant="default" disabled={busy || (picked[connection.id] ?? []).length === 0} onClick={() => approve(connection)}>Approve</Button>}
                {connection.status !== "revoked" && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => act(connection.id, "refresh")}>Refresh</Button>}
                {connection.status !== "revoked" && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => act(connection.id, "revoke")}>Revoke</Button>}
              </span>
            </li>
          ))}
        </ul>
      ))}
    </Card>
  );
}

type FailoverView = { settings: { enabled: boolean; fallbackDataRoutes: Array<"public" | "private"> }; providers: Array<{ id: string; model: string; dataRoutes: string[]; active: boolean; host: string }>; cooldowns: Array<{ provider: string; until: number | null }>; receipts: Array<{ provider: string; model: string; status: string; failure?: string; durationMs: number; dataRoute: string; createdAt: number }> };
export function FailoverCard({ onSave }: { onSave: (next: { enabled: boolean; fallbackDataRoutes: Array<"public" | "private"> }) => Promise<void> }) {
  const { state, refresh } = useLoad<FailoverView>("/api/failover");
  const { busy, notice, run } = useAction(refresh);
  const save = (next: { enabled: boolean; fallbackDataRoutes: Array<"public" | "private"> }) => run(async () => { await onSave(next); return next.enabled ? "Failover on" : "Failover off"; });
  const fallbackConfigured = state.status === "ready" && state.data.providers.some(p => p.id !== "openai");
  const [probeMode, setProbeMode] = useState("server_error");
  const check = () => run(async () => { const result = await request<{ ok: boolean; model: string }>("/api/failover/probe", { method: "POST", body: JSON.stringify({ mode: probeMode }) }); if (!result.ok) throw new Error("The failover check did not pass"); return probeMode === "auth" ? "Authorization errors stop safely without a retry" : `${probeMode === "primary" ? "Primary" : "Backup"} check passed (${result.model})`; });
  return (
    <Card render={<section />} className="settings-card capability-card" data-testid="failover-card">
      <CardHeader icon={Shuffle} title="Provider failover" text="Off by default. When on, a slow or failing primary model can hand the same request to a fallback you configured, within the turn's deadline and budget." onRefresh={refresh} />
      {state.status === "loading" && <p>Loading…</p>}
      {state.status === "error" && <p>{state.message}</p>}
      {state.status === "ready" && (
        <>
          <div className="capability-toggle">
            <span>Use the fallback provider when the primary fails</span>
            <Switch checked={state.data.settings.enabled} disabled={busy || !fallbackConfigured} onCheckedChange={next => void save({ enabled: next, fallbackDataRoutes: state.data.settings.fallbackDataRoutes })} aria-label="Enable provider failover" />
          </div>
          {!fallbackConfigured && <p className="capability-empty">No fallback provider is configured in the private environment settings (GENERATION_FALLBACK_*), so this stays off</p>}
          <div className="capability-toggle">
            <span>Allow private context (your sources and chats) to reach the fallback</span>
            <Switch checked={state.data.settings.fallbackDataRoutes.includes("private")} disabled={busy || !fallbackConfigured} onCheckedChange={next => void save({ enabled: state.data.settings.enabled, fallbackDataRoutes: next ? ["public", "private"] : ["public"] })} aria-label="Allow private data on the fallback provider" />
          </div>
          {fallbackConfigured && <div className="capability-form"><label>Failover check<select aria-label="Failover check" value={probeMode} onChange={event => setProbeMode(event.target.value)} disabled={busy}><option value="server_error">Primary unavailable</option><option value="timeout">Primary timeout</option><option value="primary">Healthy primary</option><option value="auth">Authorization error</option></select></label><Button type="button" variant="outline" disabled={busy || !state.data.settings.enabled} onClick={() => void check()}>Run failover check</Button><p className="field-hint">Uses a short synthetic prompt. Fault checks simulate a failure for this check only, then contact the real backup model.</p></div>}
          <Notice notice={notice} />
          <ul className="capability-list" aria-label="Providers">
            {state.data.providers.map(provider => {
              const cooldown = state.data.cooldowns.find(c => c.provider === provider.id)?.until ?? null;
              return <li key={provider.id}><div><strong>{provider.id}</strong><span>{provider.host} · {provider.model} · routes {provider.dataRoutes.join(", ")}</span><small>{cooldown ? `Cooling down until ${when(cooldown)}` : provider.active ? "Ready" : "Inactive until failover is on"}</small></div></li>;
            })}
          </ul>
          {state.data.receipts.length > 0 && (
            <>
              <h3>Recent attempts</h3>
              <ul className="capability-list" aria-label="Provider receipts">
                {state.data.receipts.map((receipt, index) => <li key={`${receipt.createdAt}-${index}`}><div><strong>{receipt.provider} · {receipt.status}{receipt.failure ? ` (${receipt.failure})` : ""}</strong><span>{receipt.model} · {receipt.dataRoute} route · {receipt.durationMs} ms · {when(receipt.createdAt)}</span></div></li>)}
              </ul>
            </>
          )}
        </>
      )}
    </Card>
  );
}

type Transcript = { id: string; status: string; text: string; confidence: number | null; reason: string | null; caption: string | null; durationSec: number; receivedAt: number; expiresAt: number };
export function VoiceCard() {
  const { state, refresh } = useLoad<{ transcripts: Transcript[] }>("/api/voice-transcripts");
  return (
    <Card render={<section />} className="settings-card capability-card" data-testid="voice-card">
      <CardHeader icon={Mic} title="Voice notes" text="Telegram voice notes from your linked chat are transcribed and answered like text. Transcripts are kept for seven days and can never approve an action." onRefresh={refresh} />
      {state.status === "loading" && <p>Loading…</p>}
      {state.status === "error" && <p>{state.message}</p>}
      {state.status === "ready" && (state.data.transcripts.length === 0 ? <p className="capability-empty">No voice notes yet</p> : (
        <ul className="capability-list" aria-label="Voice transcripts">
          {state.data.transcripts.map(item => (
            <li key={item.id} data-status={item.status}>
              <div>
                <strong>{item.status === "transcribed" ? (item.text || "(empty)") : item.status === "uncertain" ? "Not confident enough to use" : "Rejected"}</strong>
                <span>{item.durationSec} s · {when(item.receivedAt)}{item.caption ? ` · caption: ${item.caption}` : ""}</span>
                {item.reason && <small>{item.reason}</small>}
              </div>
            </li>
          ))}
        </ul>
      ))}
    </Card>
  );
}

export default function OronCapabilities({ skillImprovementEnabled, onSaveSettings }: { skillImprovementEnabled: boolean; onSaveSettings: (patch: Data) => Promise<void> }) {
  return (
    <>
      <JobsCard />
      <SkillsCard improvementEnabled={skillImprovementEnabled} onImprovementEnabled={next => onSaveSettings({ skillImprovementEnabled: next })} />
      <SpecialistsCard />
      <McpCard />
      <FailoverCard onSave={next => onSaveSettings({ generationFailover: next })} />
      <VoiceCard />
    </>
  );
}
