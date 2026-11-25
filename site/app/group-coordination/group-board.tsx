"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import type { GroupView } from "@/lib/oron/group-coordination";

const api = "/api/group-coordination";
const inputClass = "min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm";
type Operation = { operation: "join" | "decline" | "leave" | "withdraw-availability" }
  | { operation: "share-availability"; start: number; end: number }
  | { operation: "add-task"; title: string }
  | { operation: "complete-task"; taskId: string }
  | { operation: "invite" | "revoke"; participant: string };
type Closed = { access: "left" | "declined" };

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
  const pending = useRef(false);
  const path = `${api}/${encodeURIComponent(initial.id)}`;

  const run = useCallback(async (input?: Operation & { revision: string }) => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await requestGroup<GroupView | Closed>(path, input);
      if (result.access === "left" || result.access === "declined") {
        setView(null);
        setMessage(result.access === "left" ? "You left the group." : "You declined the invitation.");
      } else if ("title" in result) setView(result);
      return true;
    } catch (reason) {
      if (reason instanceof GroupRequestError && [401, 403, 404].includes(reason.status)) {
        setView(null);
        setError("This group or invitation is no longer available to this account.");
      } else setError(reason instanceof Error ? reason.message : "I couldn’t refresh the group.");
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, [path]);

  const hasAccess = view !== null;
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

  function change(input: Operation) {
    return view ? run({ ...input, revision: view.revision }) : Promise.resolve(false);
  }
  async function submit(event: FormEvent<HTMLFormElement>, kind: "task" | "invite") {
    event.preventDefault();
    const form = event.currentTarget;
    const value = String(new FormData(form).get("value") ?? "");
    const input: Operation = kind === "task" ? { operation: "add-task", title: value } : { operation: "invite", participant: value };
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

  return <div className="space-y-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="min-w-0 break-words text-2xl font-semibold">{view?.title || "Study group"}</h1>
      {view && <Button type="button" variant="outline" disabled={busy} onClick={() => void run()}>Refresh group</Button>}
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
            {member.availability?.length ? <ul>{member.availability.map(window => <li key={window.start}>{timeRange(window)}</li>)}</ul> : <span> · No times shared</span>}
          </li>)}
        </ul>
        {view.members.some(member => member.actor === actor && member.availability?.length) &&
          <Button type="button" variant="outline" disabled={busy} onClick={() => void change({operation:"withdraw-availability"})}>Withdraw my availability</Button>}
        <h3 className="font-medium">Suggested times</h3>
        {view.overlap.length ? <ul className="text-sm">{view.overlap.map(window => <li key={window.start}>{timeRange(window)}</li>)}</ul>
          : <p className="text-sm">A time appears here when at least two members have joined and everyone has shared an overlapping window.</p>}
      </section>
      <section className="space-y-3" aria-label="Shared tasks">
        <h2 className="text-lg font-semibold">Shared tasks</h2>
        {!view.tasks.length ? <p>No shared tasks yet.</p> : <ul className="divide-y divide-border">
          {view.tasks.map(task => <li key={task.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div className="min-w-0 flex-1"><p className="break-words font-medium">{task.title}</p><p className="text-sm text-muted-foreground">{task.status === "done" ? "Done" : task.assignee === actor ? "Assigned to you" : task.assignee ? "Assigned to a member" : "Unassigned"}</p></div>
            {task.status === "open" && (view.access === "owner" || task.assignee === actor) && <Button type="button" variant="outline" disabled={busy} aria-label={`Mark ${task.title} done`} onClick={() => void change({operation:"complete-task",taskId:task.id})}>Mark done</Button>}
          </li>)}
        </ul>}
        <form className="space-y-2" onSubmit={event => void submit(event,"task")}>
          <label className="block text-sm font-medium" htmlFor="group-task">Task to share</label>
          <div className="flex flex-wrap items-center gap-2"><input className={inputClass} id="group-task" name="value" required maxLength={180} /><Button type="submit" disabled={busy}>Add task</Button></div>
        </form>
      </section>
      {view.access === "owner" ? <section className="space-y-3" aria-label="Group access">
        <h2 className="text-lg font-semibold">Group access</h2>
        <form className="space-y-2" onSubmit={event => void submit(event,"invite")}>
          <label className="block text-sm font-medium" htmlFor="group-participant">Participant account ID</label>
          <div className="flex flex-wrap items-center gap-2"><input className={inputClass} id="group-participant" name="value" required maxLength={160} /><Button type="submit" disabled={busy}>Create invitation</Button></div>
        </form>
        <p className="text-sm">Share this page’s link with the invited participant.</p>
        <ul className="divide-y divide-border">{view.members.filter(member=>member.actor!==actor).map(member=><li key={member.actor} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="break-all">{member.actor} · {member.state === "invited" ? "Invited" : "Joined"}</span>
          <Button type="button" variant="outline" disabled={busy} aria-label={`Revoke access for ${member.actor}`} onClick={()=>void change({operation:"revoke",participant:member.actor})}>Revoke access</Button>
        </li>)}</ul>
      </section> : <Button type="button" variant="outline" disabled={busy} onClick={() => void change({operation:"leave"})}>Leave group</Button>}
    </>}
  </div>;
}
