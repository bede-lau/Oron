import { HttpError } from './auth';
import { db, put, runtime, type Data } from './store';

const KIND = 'coordination-group';
const INVITE_TTL = 48 * 60 * 60_000;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
type Member = { actor: string; state: 'invited'|'joined'|'left'|'declined'|'revoked'; expiresAt?: number };
type Task = { id: string; title: string; assignee: string | null; status: 'open'|'done' };
type Group = { title: string; revision: string; members: Member[]; tasks: Task[] };
type Row = { id: string; owner: string; data: string };
type GroupPreview = { id: string; title: string; revision: string };
export type GroupView =
  | (GroupPreview & { access: 'invited'; expiresAt?: number })
  | (GroupPreview & { access: 'owner' | 'member'; members: Member[]; tasks: Task[] });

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

function groupView(row: Pick<Row,'id'|'owner'>, group: Group, actor: string, now: number): GroupView {
  const state = membership(group,actor,now);
  const basic = {id:row.id,title:group.title,revision:group.revision};
  if (state === 'invited') return {...basic,access:'invited',expiresAt:group.members.find(item=>item.actor===actor)?.expiresAt};
  if (state !== 'joined') throw unavailable();
  const own = actor === row.owner;
  const members = group.members.filter(item=>item.state==='joined'||own&&item.state==='invited'&&(item.expiresAt??0)>now);
  return {...basic,access:own?'owner':'member',members,tasks:group.tasks};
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
