import { HttpError } from './auth';
import { db, put, runtime, type Data } from './store';

const KIND = 'coordination-group';
const INVITE_TTL = 48 * 60 * 60_000;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
type TimeWindow = { start: number; end: number };
type Member = { actor: string; state: 'invited'|'joined'|'left'|'declined'|'revoked'; expiresAt?: number; availability?: TimeWindow[] };
type Task = { id: string; title: string; assignee: string | null; status: 'open'|'done' };
type Group = { title: string; revision: string; members: Member[]; tasks: Task[] };
type Row = { id: string; owner: string; data: string };
type GroupPreview = { id: string; title: string; revision: string };
export type GroupView =
  | (GroupPreview & { access: 'invited'; expiresAt?: number })
  | (GroupPreview & { access: 'owner' | 'member'; members: Member[]; tasks: Task[]; overlap: TimeWindow[] });

export function groupPreviewEnabled() {
  return runtime().GROUP_COORDINATION_PREVIEW === 'true';
}

const unavailable = () => new HttpError(404,'Group or invitation not found.');
const stale = () => new HttpError(409,'The group changed. Refresh it before trying again.');
function title(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\r\n\x00]/.test(value)) throw new HttpError(400,`Enter a title up to ${limit} characters.`);
  return value.trim();
}
function subject(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_:.-]{1,160}$/.test(value);
}
function membership(group: Group, actor: string, now: number): Member['state'] | undefined {
  const member = group.members.find(item=>item.actor===actor);
  return member?.state === 'invited' && (member.expiresAt ?? 0)<=now ? undefined : member?.state;
}

async function loadGroup(id: string) {
  if (!ID.test(id)) throw unavailable();
  const row = await db().prepare("SELECT id,owner,data FROM records WHERE id=? AND kind=?").bind(id,KIND).first<Row>();
  if (!row) throw unavailable();
  return {row,group:JSON.parse(row.data) as Group};
}

function mergeWindows(windows: TimeWindow[]) {
  const merged: TimeWindow[] = [];
  for (const window of [...windows].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && window.start <= last.end) last.end = Math.max(last.end, window.end);
    else merged.push({ ...window });
  }
  return merged;
}

function groupOverlap(members: Member[], now: number): TimeWindow[] {
  const joined = members.filter(member => member.state === 'joined');
  if (joined.length < 2) return [];
  let common = (joined[0].availability ?? []).map(window => ({start: Math.max(window.start, now), end: window.end}));
  for (const member of joined.slice(1)) {
    const intersections: TimeWindow[] = [];
    for (const first of common) {
      for (const second of member.availability ?? []) {
        const start = Math.max(first.start, second.start);
        const end = Math.min(first.end, second.end);
        if (start < end) intersections.push({start, end});
      }
    }
    common = intersections;
  }
  return common;
}

function shareWindow(member: Member, body: Data, now: number) {
  const {start, end} = body;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < now || end <= start || !Number.isFinite(new Date(end).getTime())) {
    throw new HttpError(400, 'Choose a future start and a later end.');
  }
  const windows = mergeWindows([...(member.availability ?? []).filter(window => window.end > now), {start, end}]);
  if (windows.length > 8) throw new HttpError(400, 'Share up to eight separate time windows.');
  member.availability = windows;
}

function groupView(row: Pick<Row,'id'|'owner'>, group: Group, actor: string, now: number): GroupView {
  const state = membership(group,actor,now);
  const basic = {id:row.id,title:group.title,revision:group.revision};
  if (state === 'invited') return {...basic,access:'invited',expiresAt:group.members.find(item=>item.actor===actor)?.expiresAt};
  if (state !== 'joined') throw unavailable();
  const own = actor === row.owner;
  const members = group.members.filter(item=>item.state==='joined'||own&&item.state==='invited'&&(item.expiresAt??0)>now);
  const currentMembers = members.map(member => member.availability ? {...member, availability: member.availability.filter(window => window.end > now)} : member);
  return {...basic,access:own?'owner':'member',members:currentMembers,tasks:group.tasks,overlap:groupOverlap(currentMembers,now)};
}

export async function createGroup(actor: string, body: Data, now = Date.now()) {
  const group: Group = {title:title(body?.title,100),revision:crypto.randomUUID(),members:[{actor,state:'joined'}],tasks:[]};
  const row = await put(actor,KIND,group);
  return groupView({id:row.id,owner:actor},group,actor,now);
}

export async function readGroup(actor: string, id: string, now = Date.now()) {
  const {row,group}=await loadGroup(id);
  return groupView(row,group,actor,now);
}

function setMember(group: Group, actor: string, state: Member['state'], expiresAt?: number) {
  const next = {actor,state,...(expiresAt !== undefined ? {expiresAt} : {})};
  const index = group.members.findIndex(item=>item.actor===actor);
  if (index<0) group.members.push(next);
  else group.members[index]=next;
  if (state==='left'||state==='revoked') {
    for (const task of group.tasks) if (task.assignee===actor && task.status==='open') task.assignee=null;
  }
}

/** Group contents consist only of explicit group input. Exact record revisions
 * fence membership changes and group writes in the same compare-and-set. */
export async function changeGroup(actor: string, id: string, body: Data, now = Date.now()) {
  const {row,group}=await loadGroup(id);
  const state=membership(group,actor,now);
  if (state!=='invited'&&state!=='joined') throw unavailable();
  const own=actor===row.owner;
  const op=body?.operation;
  if (state==='invited' && op!=='join' && op!=='decline') throw unavailable();
  if (body?.revision!==group.revision) throw stale();
  if (op==='invite'||op==='revoke') {
    if (!own) throw new HttpError(403,'Only the group owner can manage invitations.');
    const participant=body.participant;
    if (!subject(participant)||participant===actor) throw new HttpError(400,'Choose a different participant account.');
    const current=membership(group,participant,now);
    if (op==='invite') {
      if (current==='joined'||current==='invited') throw new HttpError(409,'That participant is already a member or has an active invitation.');
      if (group.members.filter(item=>item.state==='joined'||item.state==='invited'&&(item.expiresAt??0)>now).length>=8) throw new HttpError(409,'The preview supports up to eight active members and invitations.');
      if (group.members.length>=50&&!group.members.some(item=>item.actor===participant)) throw new HttpError(409,'This group has reached its invitation history limit.');
      setMember(group,participant,'invited',now+INVITE_TTL);
    } else {
      if (current!=='joined'&&current!=='invited') throw new HttpError(409,'That participant has no active access.');
      setMember(group,participant,'revoked');
    }
  } else if (op==='join'||op==='decline') {
    if (state!=='invited') throw new HttpError(409,'That invitation is no longer open.');
    setMember(group,actor,op==='join'?'joined':'declined');
  } else if (op==='leave') {
    if (own) throw new HttpError(409,'The group owner must remain in this preview.');
    setMember(group,actor,'left');
  } else if (op==='share-availability' || op==='withdraw-availability') {
    if ('participant' in body || 'actor' in body) throw new HttpError(400,'You can only change your own availability.');
    const member = group.members.find(member => member.actor === actor)!;
    if (op==='share-availability') shareWindow(member, body, now);
    else delete member.availability;
  } else if (op==='add-task') {
    if (group.tasks.length>=40) throw new HttpError(409,'This group has reached its task limit.');
    group.tasks.push({id:crypto.randomUUID(),title:title(body.title,180),assignee:actor,status:'open'});
  } else if (op==='complete-task') {
    const task=group.tasks.find(item=>item.id===body.taskId);
    if(!task || !own && task.assignee!==actor) throw new HttpError(404,'Task not found or unavailable to you.');
    task.status='done';
  } else {
    throw new HttpError(400,'Choose a supported group action.');
  }
  group.revision=crypto.randomUUID();
  const result=await db().prepare('UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND data=?')
    .bind(JSON.stringify(group),now,row.owner,KIND,row.id,row.data).run();
  if (!result.meta.changes) throw stale();
  return op==='leave'||op==='decline' ? {id:row.id,revision:group.revision,access:op==='leave'?'left':'declined'} : groupView(row,group,actor,now);
}
