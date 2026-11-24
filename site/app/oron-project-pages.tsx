"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { FolderOpen, Plus, RefreshCw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ProjectPage, ProjectPlanRow, ProjectReport } from "@/lib/oron/project-pages";
import { projectCriteriaDraft, projectWatchDraft } from "@/lib/oron/project-followups";
import { formatStamp, request, Spinner } from "./oron-shared";
import "./oron-project-pages.css";

type ProjectFields = Pick<ProjectPage, "title" | "criteria" | "notes" | "query">;
type ReportSource = ProjectReport["sources"][number];
type PlanDraftRow = ProjectPlanRow & { key: number };

// Mirrors projectPlanLimits on the server.
const planLimits = { rows: 12, project: 160, roles: 240 };
let planKey = 0;

function planDraft(page?: ProjectPage): PlanDraftRow[] {
  return (page?.plan ?? []).map(row => ({ key: ++planKey, project: row.project, roles: row.roles }));
}

// Rows as the server stores them: trimmed, with untouched blank rows left out.
function planRows(rows: ProjectPlanRow[] = []): ProjectPlanRow[] {
  return rows.map(row => ({ project: row.project.trim(), roles: row.roles.trim() })).filter(row => row.project || row.roles);
}

const samePlan = (a: ProjectPlanRow[] | undefined, b: ProjectPlanRow[] | undefined) => JSON.stringify(planRows(a)) === JSON.stringify(planRows(b));
const planRowUnnamed = (row: ProjectPlanRow) => !row.project.trim() && row.roles.trim() !== "";
const planInputId = (key: number, field: keyof ProjectPlanRow) => `project-plan-${key}-${field}`;

const emptyProject: ProjectFields = { title: "", criteria: "", notes: "", query: "" };
const fields = ["title", "criteria", "notes", "query"] as const;
const fieldLabels: Record<keyof ProjectFields, string> = {
  title: "Title", criteria: "Criteria", notes: "Notes", query: "Public search query",
};
const api = "/api/project-pages";
const projectPath = (id: string) => `${api}/${encodeURIComponent(id)}`;

function projectFields(page?: ProjectPage): ProjectFields {
  return page ? { title: page.title, criteria: page.criteria, notes: page.notes, query: page.query } : emptyProject;
}

function sourcesFor(report: ProjectReport) {
  const seen = new Set<string>();
  return report.sources.filter(source => {
    if (!/^https?:\/\//i.test(source.url) || seen.has(source.url)) return false;
    seen.add(source.url);
    return true;
  });
}

function ProjectTime({ timestamp, compact = false }: { timestamp: number; compact?: boolean }) {
  const stamp = formatStamp(timestamp);
  if (!stamp.full) return null;
  return <time dateTime={new Date(timestamp).toISOString()} title={stamp.full}>{compact ? stamp.short : stamp.full}</time>;
}

function SourceLinks({ sources }: { sources: ReportSource[] }) {
  return <ul className="project-source-links">{sources.map(source => (
    <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title || source.url}</a></li>
  ))}</ul>;
}

function Report({ report }: { report: ProjectReport }) {
  return <>
    <p className="project-report-query"><strong>Query</strong> {report.query}</p>
    <div className="project-report-text">{report.text}</div>
    <SourceLinks sources={sourcesFor(report)} />
  </>;
}

function SourceChanges({ latest, previous }: { latest: ProjectReport; previous: ProjectReport }) {
  if (latest.query !== previous.query) return <p className="project-muted">The public search query changed between these reports.</p>;
  const latestSources = sourcesFor(latest);
  const previousSources = sourcesFor(previous);
  const latestUrls = new Set(latestSources.map(source => source.url));
  const previousUrls = new Set(previousSources.map(source => source.url));
  const added = latestSources.filter(source => !previousUrls.has(source.url));
  const removed = previousSources.filter(source => !latestUrls.has(source.url));
  if (!added.length && !removed.length) return <p className="project-muted">The cited links are the same as in the previous report.</p>;
  return <details className="project-report-details">
    <summary>{added.length} new {added.length === 1 ? "link" : "links"}, {removed.length} no longer cited</summary>
    {added.length > 0 && <><h4>Newly cited</h4><SourceLinks sources={added} /></>}
    {removed.length > 0 && <><h4>No longer cited</h4><SourceLinks sources={removed} /></>}
  </details>;
}

export default function Projects({ active, onPrompt, onOpenWiki }: {
  active: boolean;
  onPrompt: (text: string) => Promise<boolean>;
  onOpenWiki: () => void;
}) {
  const [pages, setPages] = useState<ProjectPage[] | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [draft, setDraft] = useState<ProjectFields>(emptyProject);
  const [plan, setPlan] = useState<PlanDraftRow[]>([]);
  const [planErrors, setPlanErrors] = useState<number[]>([]);
  const focusAfterRender = useRef("");
  const [pending, setPending] = useState<"load" | "save" | "refresh" | "reload" | "chat" | "wiki" | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [wikiSaved, setWikiSaved] = useState(false);
  const [showReload, setShowReload] = useState(false);
  const [followUp, setFollowUp] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const titleRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const initialized = useRef(false);
  const pendingOperation = useRef(false);

  const project = pages?.find(item => item.id === editing);
  const planChanged = !samePlan(plan, project?.plan);
  const changed = planChanged || fields.some(field => draft[field] !== (project?.[field] ?? ""));
  const busy = pending !== null;

  const run = useCallback(async (operation: NonNullable<typeof pending>, work: () => Promise<void>, fallback: string) => {
    if (pendingOperation.current) return;
    pendingOperation.current = true;
    setPending(operation);
    setError("");
    setStatus("");
    setWikiSaved(false);
    try { await work(); }
    catch (reason) {
      setError(reason instanceof Error ? reason.message : fallback);
      if (operation === "save" || operation === "refresh") setShowReload(true);
    } finally {
      pendingOperation.current = false;
      setPending(null);
    }
  }, []);

  const load = useCallback(() => run("load", async () => {
    const response = await request<{ pages: ProjectPage[] }>(api, { cache: "no-store" });
    setPages(response.pages);
    const first = response.pages[0];
    if (first) {
      setEditing(first.id);
      setDraft(projectFields(first));
      setPlan(planDraft(first));
    }
  }, "Could not load projects."), [run]);

  useEffect(() => {
    if (!active || initialized.current) return;
    initialized.current = true;
    void load();
  }, [active, load]);

  useEffect(() => {
    if (active && error) errorRef.current?.focus();
  }, [active, error]);

  useEffect(() => {
    if (!focusAfterRender.current) return;
    document.getElementById(focusAfterRender.current)?.focus();
    focusAfterRender.current = "";
  }, [plan, planErrors]);

  function resetPlan(page?: ProjectPage) {
    setPlan(planDraft(page));
    setPlanErrors([]);
  }

  function addPlanRow() {
    if (plan.length >= planLimits.rows) return;
    const key = ++planKey;
    focusAfterRender.current = planInputId(key, "project");
    setPlan(current => [...current, { key, project: "", roles: "" }]);
    setStatus("");
  }

  function updatePlanRow(key: number, field: keyof ProjectPlanRow, value: string) {
    setPlan(current => current.map(row => row.key === key ? { ...row, [field]: value } : row));
    setStatus("");
  }

  function removePlanRow(key: number) {
    const index = plan.findIndex(row => row.key === key);
    const neighbour = plan[index + 1] ?? plan[index - 1];
    focusAfterRender.current = neighbour ? planInputId(neighbour.key, "project") : "project-plan-add";
    setPlan(current => current.filter(row => row.key !== key));
    setPlanErrors(current => current.filter(item => item !== key));
    setStatus(`Plan row ${index + 1} removed. Save the project to keep this change.`);
  }

  function open(page?: ProjectPage) {
    if (changed) {
      setError("Save or discard your changes before switching projects.");
      return;
    }
    setEditing(page?.id ?? "new");
    setDraft(projectFields(page));
    resetPlan(page);
    setFollowUp("");
    setSourceUrl("");
    setShowReload(false);
    setError("");
    setStatus("");
    setWikiSaved(false);
    if (!page) requestAnimationFrame(() => titleRef.current?.focus());
  }

  function remember(page: ProjectPage) {
    setPages(current => [page, ...(current ?? []).filter(item => item.id !== page.id)]
      .sort((a, b) => b.updatedAt - a.updatedAt));
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.title.trim()) { titleRef.current?.focus(); return; }
    const unnamed = plan.filter(planRowUnnamed).map(row => row.key);
    if (unnamed.length) {
      focusAfterRender.current = planInputId(unnamed[0], "project");
      setPlanErrors(unnamed);
      setStatus("");
      return;
    }
    const body = { ...draft, plan: planRows(plan) };
    void run("save", async () => {
      const result = await request<{ page: ProjectPage }>(project ? projectPath(project.id) : api, {
        method: project ? "PATCH" : "POST",
        body: JSON.stringify(project ? { ...body, revision: project.revision } : body),
      });
      remember(result.page);
      setEditing(result.page.id);
      setDraft(projectFields(result.page));
      resetPlan(result.page);
      setShowReload(false);
      setStatus("Project saved.");
    }, "Could not save this project.");
  }

  function refresh() {
    if (!project || changed || !project.query) return;
    void run("refresh", async () => {
      const result = await request<{ page: ProjectPage }>(`${projectPath(project.id)}/refresh`, {
        method: "POST", body: JSON.stringify({ revision: project.revision }),
      });
      remember(result.page);
      setDraft(projectFields(result.page));
      resetPlan(result.page);
      setSourceUrl("");
      setShowReload(false);
      setStatus("Research updated.");
    }, "Could not refresh research.");
  }

  function loadLatest() {
    if (!project) return;
    void run("reload", async () => {
      const { pages: latestPages } = await request<{ pages: ProjectPage[] }>(api, { cache: "no-store" });
      const latest = latestPages.find(item => item.id === project.id);
      if (!latest) throw new Error("This project could not be found. Your edits are still here.");
      const merged = projectFields(latest);
      const conflicts: string[] = [];
      for (const field of fields) {
        if (draft[field] === project[field]) continue;
        if (latest[field] !== project[field] && latest[field] !== draft[field]) conflicts.push(fieldLabels[field]);
        merged[field] = draft[field];
      }
      if (planChanged) {
        if (!samePlan(latest.plan, project.plan) && !samePlan(latest.plan, plan)) conflicts.push("Project plan");
      } else resetPlan(latest);
      setPages(latestPages);
      setDraft(merged);
      setSourceUrl("");
      setShowReload(false);
      setStatus(conflicts.length ? `Your edits were kept. Another edit also changed ${conflicts.join(", ")}. Review those fields before saving.` : changed ? "Latest version loaded. Your edits were kept." : "Latest version loaded.");
    }, "Could not load the latest project version.");
  }

  function saveWikiDraft() {
    if (!project?.report || changed) return;
    void run("wiki", async () => {
      const { created } = await request<{ noteId: string; created: boolean }>(`${projectPath(project.id)}/wiki`, {
        method: "POST", body: JSON.stringify({ revision: project.revision }),
      });
      setWikiSaved(true);
      setStatus(created ? "Research saved as a wiki draft." : "This report is already in the wiki.");
    }, "Could not save research to the wiki.");
  }

  function draftWatch() {
    if (!project?.query || changed) return;
    const prompt = projectWatchDraft(project.query);
    if (!prompt) {
      setError("Use a short public topic such as ‘UK robotics internships’ to draft a daily watch.");
      return;
    }
    void run("chat", async () => {
      if (!await onPrompt(prompt)) throw new Error("Could not open the watch draft in Chat.");
    }, "Could not open the watch draft.");
  }

  function continueInChat(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!followUp.trim()) return;
    const source = project?.report && sourcesFor(project.report).find(item => item.url === sourceUrl);
    const prompt = source ? `${followUp.trim()}\n\nPublic source for reference: ${source.url}` : followUp.trim();
    void run("chat", async () => {
      if (await onPrompt(prompt)) {
        setFollowUp("");
        setSourceUrl("");
      }
    }, "Could not open the chat draft.");
  }

  function updateField(field: keyof ProjectFields, value: string) {
    setDraft(current => ({ ...current, [field]: value }));
    setStatus("");
  }

  return (
    <section className="page project-pages" aria-labelledby="project-pages-title">
      <header className="page-header">
        <div><h1 id="project-pages-title">Projects</h1></div>
        <Button type="button" className="primary-button" disabled={busy || pages === null} onClick={() => open()}><Plus size={17} aria-hidden="true" /> New project</Button>
      </header>

      <div className="project-messages">
        {error && <p ref={errorRef} role="alert" tabIndex={-1} className="project-error">{error}</p>}
        {status && <p role="status">{status}</p>}
        {wikiSaved && <Button type="button" variant="outline" className="secondary-button" onClick={onOpenWiki}>Open Wiki</Button>}
        {pending === "refresh" && <p role="status"><Spinner size={16} /> Searching public sources…</p>}
        {showReload && project && <Button type="button" variant="outline" className="secondary-button" disabled={busy} onClick={loadLatest}>Load latest version</Button>}
      </div>

      {pages === null ? (
        pending === "load" ? <div className="project-empty" role="status"><Spinner /> Loading projects…</div> :
          error && <Button type="button" variant="outline" className="secondary-button" onClick={() => void load()}>Try again</Button>
      ) : (
        <div className="project-layout">
          {pages.length > 0 && <aside className="project-index" aria-label="Saved projects">
            <ul>{pages.map(item => <li key={item.id}>
              <button type="button" aria-current={editing === item.id ? "true" : undefined} disabled={busy} onClick={() => { if (item.id !== editing) open(item); }}>
                <span>{item.title}</span>
                <ProjectTime timestamp={item.updatedAt} compact />
              </button>
            </li>)}</ul>
          </aside>}

          {editing === null ? <div className="project-empty">
            <FolderOpen size={28} aria-hidden="true" />
            <p>Save project criteria and notes alongside research you can refresh.</p>
          </div> : <div className="project-content">
            <form className="project-panel" onSubmit={save} aria-labelledby="project-editor-title">
              <h2 id="project-editor-title">{project ? project.title : "New project"}</h2>
              <fieldset disabled={busy}>
                <label htmlFor="project-title">Title</label>
                <Input nativeInput ref={titleRef} id="project-title" value={draft.title} onChange={event => updateField("title", event.target.value)} maxLength={120} required />
                <label htmlFor="project-criteria">Criteria</label>
                <Textarea id="project-criteria" rows={3} value={draft.criteria} onChange={event => updateField("criteria", event.target.value)} maxLength={4000} />
                <label htmlFor="project-notes">Notes</label>
                <Textarea id="project-notes" rows={4} value={draft.notes} onChange={event => updateField("notes", event.target.value)} maxLength={12000} />
                <label htmlFor="project-query">Public search query</label>
                <p id="project-query-hint" className="project-muted">Only this field is sent to public web research. Keep personal details in criteria or notes.</p>
                <Textarea id="project-query" aria-describedby="project-query-hint" rows={2} value={draft.query} onChange={event => updateField("query", event.target.value)} maxLength={1000} />
              </fieldset>
              <fieldset className="project-plan" disabled={busy} aria-describedby="project-plan-hint">
                <legend>Project plan</legend>
                <p id="project-plan-hint" className="project-muted">Map planned portfolio work to the roles it demonstrates. Private to you: never sent to public research.</p>
                {plan.length > 0 && <ol className="project-plan-rows">{plan.map((row, index) => {
                  // Flagged by a save attempt, shown only while the row still has roles and no name.
                  const invalid = planErrors.includes(row.key) && planRowUnnamed(row);
                  const errorId = `project-plan-${row.key}-error`;
                  return <li key={row.key} role="group" aria-label={`Plan row ${index + 1}`}>
                    <div className="project-plan-field">
                      <label htmlFor={planInputId(row.key, "project")}>Project or upgrade</label>
                      <Input nativeInput id={planInputId(row.key, "project")} value={row.project} onChange={event => updatePlanRow(row.key, "project", event.target.value)} maxLength={planLimits.project} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined} />
                      {invalid && <p id={errorId} className="project-error">Name the project or upgrade, or remove this row.</p>}
                    </div>
                    <div className="project-plan-field">
                      <label htmlFor={planInputId(row.key, "roles")}>Target roles</label>
                      <Input nativeInput id={planInputId(row.key, "roles")} value={row.roles} onChange={event => updatePlanRow(row.key, "roles", event.target.value)} maxLength={planLimits.roles} />
                    </div>
                    <Button type="button" variant="outline" className="secondary-button project-plan-remove" aria-label={`Remove plan row ${index + 1}${row.project.trim() ? `: ${row.project.trim()}` : ""}`} onClick={() => removePlanRow(row.key)}><Trash2 size={16} aria-hidden="true" /> Remove</Button>
                  </li>;
                })}</ol>}
                <div className="project-controls">
                  <Button type="button" id="project-plan-add" variant="outline" className="secondary-button" disabled={plan.length >= planLimits.rows} onClick={addPlanRow}><Plus size={16} aria-hidden="true" /> Add plan row</Button>
                  {plan.length >= planLimits.rows && <span className="project-muted">A plan can have up to {planLimits.rows} rows.</span>}
                </div>
              </fieldset>
              <div className="project-controls">
                <Button type="submit" className="primary-button" disabled={busy || !changed || !draft.title.trim()}>{pending === "save" ? "Saving…" : "Save project"}</Button>
                {changed && <Button type="button" variant="outline" className="secondary-button" disabled={busy} onClick={() => { setDraft(projectFields(project)); resetPlan(project); setError(""); setStatus(""); }}>Discard changes</Button>}
              </div>
            </form>

            {project && <section className="project-panel" aria-labelledby="project-research-title">
              <div className="project-panel-heading">
                <div>
                  <h2 id="project-research-title">Research</h2>
                  <p className="project-muted">{changed ? "Save your changes before refreshing." : !project.query ? "Add a public search query to run research." : project.report && project.report.query !== project.query ? "The saved query has changed since the latest report." : "Refresh when you want a new report."}</p>
                </div>
                <div className="project-controls">
                  <Button type="button" variant="outline" className="secondary-button" disabled={busy || changed || !project.query} onClick={refresh}>
                    <RefreshCw size={16} aria-hidden="true" /> {pending === "refresh" ? "Refreshing…" : "Refresh research"}
                  </Button>
                  {project.query && <Button type="button" variant="outline" className="secondary-button" disabled={busy || changed} onClick={draftWatch}>Draft daily watch</Button>}
                </div>
              </div>

              {project.report && <div className="project-report">
                <h3>Latest report <ProjectTime timestamp={project.report.createdAt} /></h3>
                <Report report={project.report} />
                <div><Button type="button" variant="outline" className="secondary-button" disabled={busy || changed} onClick={saveWikiDraft}>{pending === "wiki" ? "Saving…" : "Save wiki draft"}</Button></div>
                {project.previousReport && <>
                  <SourceChanges latest={project.report} previous={project.previousReport} />
                  <details className="project-report-details">
                    <summary>Previous report <ProjectTime timestamp={project.previousReport.createdAt} /></summary>
                    <Report report={project.previousReport} />
                  </details>
                </>}
              </div>}
            </section>}

            {project?.report && <form className="project-panel" onSubmit={continueInChat} aria-labelledby="project-follow-up-title">
              <h2 id="project-follow-up-title">Follow up in chat</h2>
              <fieldset disabled={busy}>
                <label htmlFor="project-follow-up">What would you like Oron to do?</label>
                {!followUp && <div className="project-controls" aria-label="Suggested follow-ups">
                  {project.criteria && <Button type="button" variant="outline" className="secondary-button" onClick={() => setFollowUp(projectCriteriaDraft(project.criteria))}>Compare with my criteria</Button>}
                  <Button type="button" variant="outline" className="secondary-button" onClick={() => setFollowUp("Draft a concise outreach email about this opportunity. Use only facts supported by my profile and the reference. Mark any missing recipient or details for me to fill in.")}>Outreach email</Button>
                  <Button type="button" variant="outline" className="secondary-button" onClick={() => setFollowUp("Draft three short customer discovery messages about this idea. Ask about the recipient’s current workflow and the problem they encounter. Leave placeholders for details I haven’t provided.")}>Customer discovery</Button>
                  <Button type="button" variant="outline" className="secondary-button" onClick={() => setFollowUp("Help me prepare a Calendar draft for the event in the reference. Confirm the intended date and time with me if either is unclear.")}>Calendar draft</Button>
                </div>}
                <Textarea id="project-follow-up" rows={2} value={followUp} onChange={event => setFollowUp(event.target.value)} placeholder="Ask Oron to draft an email or propose a calendar event" maxLength={6000} required />
                {sourcesFor(project.report).length > 0 && <>
                  <label htmlFor="project-follow-up-source">Reference link</label>
                  <select id="project-follow-up-source" value={sourceUrl} onChange={event => setSourceUrl(event.target.value)}>
                    <option value="">No reference link</option>
                    {sourcesFor(project.report).map(source => <option key={source.url} value={source.url}>{source.title || source.url}</option>)}
                  </select>
                </>}
              </fieldset>
              <div className="project-controls">
                <Button type="submit" variant="outline" className="secondary-button" disabled={busy || !followUp.trim()}>Open chat draft</Button>
                <span className="project-muted">Review the message in chat before sending.</span>
              </div>
            </form>}
          </div>}
        </div>
      )}
    </section>
  );
}
