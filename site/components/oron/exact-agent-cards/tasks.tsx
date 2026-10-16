"use client";

import { useId, useState, type ReactNode } from "react";

export type ExactTask = { id: string; title: string; status: "pending" | "running" | "completed" | "failed"; details?: string[]; statusLabel?: string; onRetry?: () => void };
function Ring({ active, children }: { active?: boolean; children?: ReactNode }) { return <span className="exact-task-ring" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" /><circle className={active ? "exact-spinner" : ""} cx="12" cy="12" r="11" /></svg><b>{children}</b></span>; }
function Badge({ error = false }: { error?: boolean }) { return <span className={`exact-task-badge ${error ? "exact-task-badge--error" : ""}`} aria-hidden="true">{error ? <svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12" /></svg> : <svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5" /></svg>}</span>; }

/** Supplied task-row capsules with status rings and expandable detail threads. */
export function ExactTasks({ tasks, selectedId, onSelect, actionLabel = "Retry task" }: { tasks: ExactTask[]; selectedId?: string; onSelect?: (id: string) => void; actionLabel?: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const panelId = useId();
  return <section className="exact-tasks" aria-label="Agent tasks">{tasks.map((task, index) => {
    const expanded = open === task.id;
    const selected = selectedId === task.id;
    const mark = task.status === "completed" ? <Badge /> : task.status === "failed" ? <Badge error /> : <Ring active={task.status === "running"}>{index + 1}</Ring>;
    const detailId = `${panelId}-${task.id}`;
    return <article key={task.id} className={`exact-task exact-task--${task.status} ${expanded ? "exact-task--open" : ""}`} data-selected={selected || undefined}>
      <button type="button" className="exact-task__header" aria-expanded={expanded} aria-controls={detailId} aria-current={selected ? "true" : undefined} onClick={() => { onSelect?.(task.id); setOpen(expanded ? null : task.id); }}>
        <span>{mark}</span><strong>{task.title}</strong><em>{task.statusLabel || (task.status === "completed" ? "Completed" : task.status === "failed" ? "Failed" : task.status === "running" ? "Working" : "Waiting")}</em><svg className={expanded ? "exact-rotate" : ""} width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      <div className={`exact-expand ${expanded ? "exact-expand--open" : ""}`}><div id={detailId} className="exact-task__detail" aria-hidden={!expanded} inert={!expanded}><span aria-hidden="true" /> <div><p className="exact-task__objective">{task.title}</p>{task.details?.map((detail) => <p key={detail}>{detail}</p>)}{!task.details?.length && <p>No additional details.</p>}{task.status === "failed" && task.onRetry && <button type="button" onClick={task.onRetry}>{actionLabel}</button>}</div></div></div>
    </article>;
  })}</section>;
}
