import {changeSharedTask,releaseMemberTasks,type SharedTask} from './group-tasks';
import {isGroupSubject,groupPilotAllowed} from './group-access';
import {exactGroupAdmissionGuard,groupAdmission,inactiveGroupMembers,joinedGroupGuard,matchesGroupAdmission,type GroupAdmission,type GroupStudentMembership} from './group-membership-access';
import {groupChannelConsent,groupNoticeStatuses,queueGroupNotice,type GroupChannel,type GroupNoticeStatus} from './group-notice-delivery';
import {studentDeliveryBinding} from './student-telegram';
import {studentGroupNoticeCandidates,studentGroupNoticeGrantEnabled,studentWorkspace} from './student-workspace';
import {calendarTimestamp,calendarText,calendarLines} from './calendar-file';
import { HttpError } from './auth';
import { containsCredential,redactWithContext } from './credential-guard';
import {hash} from './student-google-provider';
import { db, put, type Data } from './store';

const KIND = 'coordination-group';
const INVITE_TTL = 48 * 60 * 60_000;
const HANDOFF_TTL = 24 * 60 * 60_000;
const DIRECTORY_PAGE_SIZE=25;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const DIRECTORY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const isGroupDirectoryCursor=(value:unknown):value is string=>typeof value==='string'&&DIRECTORY_ID.test(value);
type TimeWindow = { start: number; end: number };
type NoticeKind='proposed'|'time-changed'|'details-changed'|'accepted'|'agreed'|'vote-withdrawn'|'response-changed'|'withdrawn';
type PlanNotice={id:string;kind:NoticeKind;at:number;planId?:string;superseded?:boolean};
const GROUP_MEETING_FORMATS = ['online', 'in-person', 'either'] as const;
export type MeetingFormat = typeof GROUP_MEETING_FORMATS[number];
type Member = { student?:GroupStudentMembership; meetingFormat?: MeetingFormat; telegram?:GroupChannel; notices?:PlanNotice[]; actor: string; state: 'invited'|'joined'|'left'|'declined'|'revoked'; expiresAt?: number; availability?: TimeWindow[] };
type PlanResponse='unanswered'|'accepted'|'unavailable';
type Plan = TimeWindow & { id: string; title: string; format?:'online'|'in-person'; place?:string; proposer: string; acceptedBy: string[]; unavailableBy?:string[]; latestResponseNotice?:string };
type VisiblePlan=Omit<Plan,'unavailableBy'|'latestResponseNotice'>&{agreed:boolean;myResponse:PlanResponse;unavailableCount:number;awaitingCount:number};
type OwnerHandoff = { id:string; from:string; to:string; expiresAt:number };
type GroupAnswerReceipt={id:string;createdAt:number;expiresAt:number;revision:string;planId:string|null;taskIds:string[]};
type Group = { title: string; revision: string; members: Member[]; tasks: SharedTask[]; plan?: Plan; ownerHandoff?:OwnerHandoff; sharedAnswer?:GroupAnswerReceipt };
type Row = { id: string; owner: string; data: string };
type GroupPreview = { id: string; title: string; revision: string };
export type GroupView =
  | (GroupPreview & { access: 'invited'; expiresAt?: number })
  | (GroupPreview & { access: 'owner' | 'member'; pilotPaused?:true; members: (Omit<Member,'notices'|'telegram'|'student'> & {pilotAdmissionEnded?:true;ownershipEligible?:false})[]; tasks: SharedTask[]; overlap: TimeWindow[]; noticesEnabled:boolean; telegramEligible:boolean; telegramEnabled:boolean; personalCalendarEligible?:false; telegramDestination?:{version:string;suffix:string}; notices:(PlanNotice & {currentTime?:TimeWindow;delivery?:GroupNoticeStatus})[]; plan: VisiblePlan | null; ownerHandoff?:OwnerHandoff; sharedAnswer?:{id:string;createdAt:number;plan:GroupAnswerSnapshot['plan'];tasks:GroupAnswerSnapshot['tasks']}; });
export type GroupDirectoryEntry={id:string;title:string;access:'owner'|'member'|'invited';expiresAt?:number};
export type GroupDirectory={entries:GroupDirectoryEntry[];next:string|null};
export type GroupAnswerSnapshot={id:string;revision:string;raw:string;planId:string|null;taskIds:string[];plan:{title:string;start:number;end:number;agreed:boolean;format?:'online'|'in-person';place?:string}|null;tasks:{title:string;status:'open'|'done';assignee:'you'|'owner'|'member'|'unassigned'}[]};
export type GroupAnswerShareClaims={kind:'group-answer-share';groupId:string;actor:string;revision:string;digest:string;planId:string|null;taskIds:string[];shareId:string;expiresAt:number};

const unavailable = () => new HttpError(404,'Group or invitation not found.');
const stale = () => new HttpError(409,'The group changed. Refresh it before trying again.');
function requireGroupPilot(actor:string){
  if(!groupPilotAllowed(actor))throw unavailable();
}
function title(value: unknown, limit: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\r\n\x00]/.test(value)) throw new HttpError(400,`Enter a title up to ${limit} characters.`);
  return value.trim();
}

function membership(group: Group, actor: string, now: number): Member['state'] | undefined {
  const member = group.members.find(item=>item.actor===actor);
  return member?.state === 'invited' && (member.expiresAt ?? 0)<=now ? undefined : member?.state;
}

async function requireGroupAdmission(actor:string){
 const admission=await groupAdmission(actor);
 if(!admission)throw unavailable();
 return admission;
}

function requireMatchingMember(group:Group,admission:GroupAdmission,now:number){
 const member=group.members.find(item=>item.actor===admission.actor);
 const state=membership(group,admission.actor,now);
 if(!matchesGroupAdmission(member,admission)||(state!=='invited'&&state!=='joined'))throw unavailable();
 return state;
}

function activeHandoff(group:Group,owner:string,now:number):OwnerHandoff|undefined{
 const handoff=group.ownerHandoff;
 if(handoff&&handoff.from===owner&&handoff.expiresAt>now&&membership(group,handoff.to,now)==='joined')return handoff;
}

function ownershipChange(group:Group,owner:string,actor:string,body:Data,now:number):string{
 const handoff=activeHandoff(group,owner,now);
 const offer=body.operation==='offer-ownership';
 const permitted=['operation','revision',offer?'participant':'handoffId'];
 if(Object.keys(body).some(key=>!permitted.includes(key)))throw new HttpError(400,'Review the exact group ownership handoff.');
 if(offer){
  if(actor!==owner)throw new HttpError(403,'Only the group owner can offer ownership.');
  const participant=body.participant;
  if(!isGroupSubject(participant)||participant===owner||!groupPilotAllowed(participant)||membership(group,participant,now)!=='joined'){
   throw new HttpError(400,'Choose another joined member.');
  }
  if(handoff)throw new HttpError(409,'Resolve the current ownership offer first.');
  group.ownerHandoff={id:crypto.randomUUID(),from:owner,to:participant,expiresAt:now+HANDOFF_TTL};
  return owner;
 }
 if(!handoff||handoff.id!==body.handoffId||(actor!==handoff.from&&actor!==handoff.to)){
  throw new HttpError(404,'Ownership handoff not found.');
 }
 if(body.operation==='cancel-ownership'){
  delete group.ownerHandoff;
  return owner;
 }
 if(actor!==handoff.to)throw new HttpError(403,'Only the chosen member can accept ownership.');
 delete group.ownerHandoff;
 return actor;
}

async function loadGroup(id: string) {
  if (!ID.test(id)) throw unavailable();
  const row = await db().prepare("SELECT id,owner,data FROM records WHERE id=? AND kind=?").bind(id,KIND).first<Row>();
  if (!row) throw unavailable();
  return {row,group:JSON.parse(row.data) as Group};
}

async function assertBoundBoardRead(row:Row,group:Group,admission:GroupAdmission,checkJoined:boolean,now:number){
 const actorGuard=exactGroupAdmissionGuard(admission),boardGuard=checkJoined?joinedGroupGuard(group.members):{sql:'',bindings:[]};
 if(!actorGuard.sql&&!boardGuard.sql)return;
 const exists=await db().prepare('SELECT 1 FROM records WHERE id=? AND kind=? AND owner=? AND data=?'+actorGuard.sql+boardGuard.sql)
  .bind(row.id,KIND,row.owner,row.data,...actorGuard.bindings,...boardGuard.bindings).first();
 if(exists)return;
 if(admission.student){
  const current=await loadGroup(row.id);
  requireMatchingMember(current.group,await requireGroupAdmission(admission.actor),now);
 }
 throw stale();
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

function availableForPlan(windows: TimeWindow[], start: number, end: number) {
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start < end &&
    windows.some(window => window.start <= start && end <= window.end);
}

function planDetails(body:Data,current?:Plan){
 const hasFormat=Object.hasOwn(body,'format'),hasPlace=Object.hasOwn(body,'place');
 if(!hasFormat&&!hasPlace)return {format:current?.format,place:current?.place};
 if(hasPlace&&typeof body.place!=='string')throw new HttpError(400,'Enter plain meeting details up to 120 characters.');
 const format=hasFormat?body.format:current?.format;
 if(format!=='online'&&format!=='in-person')throw new HttpError(400,'Choose Online or In person for this plan.');
 let place:string;
 if(hasPlace){
  const raw=body.place as string;
  if(Array.from(raw).length>120||/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(raw))throw new HttpError(400,'Enter plain meeting details up to 120 characters.');
  place=raw.trim();
  if(containsCredential(place))throw new HttpError(400,'Remove account secrets from meeting details.');
 }else if(current&&format===current.format)place=current.place??'';
 else place='';
 if(format==='in-person'&&!place)throw new HttpError(400,'Add the in-person place before proposing this plan.');
 return {format,place};
}
function planLocation(plan:Plan){
 if(plan.format==='in-person')return plan.place?`In person · ${plan.place}`:'In person';
 if(plan.format==='online')return plan.place?`Online · ${plan.place}`:'Online';
 return '';
}

function visiblePlan(group: Group, windows: TimeWindow[], actor:string):VisiblePlan|null {
  const plan = group.plan;
  if (!plan || !availableForPlan(windows, plan.start, plan.end)) return null;
  const {id,title,start,end,format,place,proposer,acceptedBy}=plan;
  const joined=group.members.filter(member=>member.state==='joined');
  const unavailableCount=joined.filter(m=>plan.unavailableBy?.includes(m.actor)).length;
  const acceptedCount=joined.filter(m=>acceptedBy.includes(m.actor)).length;
  return {id,title,start,end,...(format?{format}:{}),...(place?{place}:{}),proposer,acceptedBy,unavailableCount,awaitingCount:joined.length-acceptedCount-unavailableCount,
    myResponse:acceptedBy.includes(actor)?'accepted':plan.unavailableBy?.includes(actor)?'unavailable':'unanswered',
    agreed:unavailableCount===0&&acceptedCount===joined.length};
}

function planAction(group: Group, actor: string, body: Data, now: number) {
  if (['actor','participant','acceptedBy','unavailableBy','declinedBy','reason','myResponse'].some(key=>key in body)) throw new HttpError(400, 'You can only respond for yourself.');
  const windows = groupOverlap(group.members, now);
  const current = visiblePlan(group, windows,actor);
  if (body.operation === 'propose-plan' || body.operation === 'reschedule-plan') {
    const changing=body.operation==='reschedule-plan';
    if(changing && (!current || current.id!==body.planId || current.proposer!==actor))throw new HttpError(409,'Only the proposer can change the current plan time.');
    const details=planDetails(body,changing?group.plan:undefined);
    const sameDetails=changing&&details.format===current!.format&&(details.place??'')===(current!.place??'');
    const timeChanged=changing&&(current!.start!==body.start||current!.end!==body.end);
    if(changing && current!.start===body.start && current!.end===body.end && sameDetails)return;
    if (!changing && current) throw new HttpError(409, 'Withdraw the current plan before proposing another.');
    if (!availableForPlan(windows, body.start, body.end)) throw new HttpError(409, 'Choose a future time inside everyone’s shared availability.');
    const name = changing?current!.title:title(body.title, 100);
    if (Array.from(name).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
      throw new HttpError(400, 'Enter a single-line plan title without control characters.');
    }
    if (body.start % 1000 !== 0 || body.end % 1000 !== 0 || new Date(body.end).getUTCFullYear() > 9999) {
      throw new HttpError(400, 'Choose calendar dates and times to the nearest second.');
    }
    group.plan = {id: crypto.randomUUID(), title: name, start: body.start, end: body.end, ...details, proposer: actor, acceptedBy: []};
    return changing?(timeChanged?'time-changed' as const:'details-changed' as const):'proposed' as const;
  }
  if (!current || current.id !== body.planId) throw new HttpError(409, 'This plan is no longer available. Refresh the board.');
  const plan = group.plan!;
  if (body.operation === 'withdraw-plan') {
    if (plan.proposer !== actor) throw new HttpError(403, 'Only the proposer can withdraw this plan.');
    delete group.plan;
    return 'withdrawn' as const;
  }
  const response=body.operation==='accept-plan'?'accepted':body.operation==='unavailable-plan'?'unavailable':'unanswered';
  if(current.myResponse===response)return;
  plan.acceptedBy=plan.acceptedBy.filter(voter=>voter!==actor);
  plan.unavailableBy=(plan.unavailableBy??[]).filter(voter=>voter!==actor);
  if(response==='accepted'){
    plan.acceptedBy.push(actor);
    return group.members.filter(m=>m.state==='joined').every(m=>plan.acceptedBy.includes(m.actor))?'agreed' as const:'accepted' as const;
  }
  if(response==='unavailable')plan.unavailableBy.push(actor);
  return response==='unanswered'&&current.myResponse==='accepted'?'vote-withdrawn' as const:'response-changed' as const;
}

// A member opts in to future board notices by creating an empty private list.
function notifyMembers(group:Group,actor:string,kind:NoticeKind,now:number,inactive:Set<string>){
  const notice={id:crypto.randomUUID(),kind,at:now,...(group.plan?{planId:group.plan.id}:{})};
  if(group.plan && ['accepted','agreed','vote-withdrawn','response-changed'].includes(kind))group.plan.latestResponseNotice=notice.id;
  const recipients:{actor:string;channel:GroupChannel;notice:string}[]=[];
  for(const member of group.members){
    if(member.actor===actor || member.state!=='joined' || !member.notices || inactive.has(member.actor))continue;
    member.notices=[notice,...member.notices].slice(0,12);
    if(member.telegram)recipients.push({actor:member.actor,channel:member.telegram,notice:notice.id});
  }
  return recipients;
}

function calendarFile(plan: Plan, now: number) {
  const location=planLocation(plan);
  return calendarLines(['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Oron//Group plans//EN','BEGIN:VEVENT',
    'UID:' + plan.id + '@oron','DTSTAMP:' + calendarTimestamp(now),'DTSTART:' + calendarTimestamp(plan.start),'DTEND:' + calendarTimestamp(plan.end),
    'SUMMARY:' + calendarText(plan.title),...(location?['LOCATION:'+calendarText(location)]:[]),'END:VEVENT','END:VCALENDAR']);
}

function answerFacts(group:Group,actor:string,owner:string,now:number){
 const planView=visiblePlan(group,groupOverlap(group.members,now),actor);
 const plan=planView&&!containsCredential(planView.title)?{title:planView.title,start:planView.start,end:planView.end,agreed:planView.agreed,
  ...(planView.format?{format:planView.format}:{}),...(planView.place&&redactWithContext(planView.title,planView.place)===planView.place?{place:planView.place}:{})}:null;
 const joined=group.members.filter(member=>member.state==='joined').map(member=>member.actor);
 const taskFacts=group.tasks.filter(task=>typeof task.id==='string'&&task.id.length>0&&typeof task.title==='string'&&!containsCredential(task.title)&&(task.status==='open'||task.status==='done'))
  .map(task=>({id:task.id,fact:{title:task.title,status:task.status,assignee:!task.assignee||!joined.includes(task.assignee)?'unassigned':task.assignee===actor?'you':task.assignee===owner?'owner':'member'} as const}));
 return {planId:plan?planView!.id:null,plan,taskIds:taskFacts.map(item=>item.id),tasks:taskFacts.map(item=>item.fact)};
}

function sharedAnswerView(group:Group,actor:string,owner:string,now:number){
 const receipt=group.sharedAnswer;
 if(!receipt||receipt.revision!==group.revision||!Number.isSafeInteger(receipt.createdAt)||!Number.isSafeInteger(receipt.expiresAt)||receipt.expiresAt<=now||
  !Array.isArray(receipt.taskIds)||new Set(receipt.taskIds).size!==receipt.taskIds.length)return undefined;
 const plan=group.plan;
 // A published plan stays readable during the meeting. The receipt's end-time check still applies.
 const factsAt=plan&&plan.id===receipt.planId?Math.min(now,plan.start):now;
 const facts=answerFacts(group,actor,owner,factsAt);
 if(receipt.planId!==null&&receipt.planId!==facts.planId)return undefined;
 const selected=receipt.taskIds.map(id=>facts.taskIds.indexOf(id));
 if(selected.some(index=>index<0)||(!receipt.planId&&!selected.length))return undefined;
 return {id:receipt.id,createdAt:receipt.createdAt,plan:receipt.planId?facts.plan:null,tasks:selected.map(index=>facts.tasks[index]!)};
}

function groupView(row: Pick<Row,'id'|'owner'>, group: Group, actor: string, now: number,inactive=new Set<string>()): GroupView {
  const state = membership(group,actor,now);
  const basic = {id:row.id,title:group.title,revision:group.revision};
  if (state === 'invited') return {...basic,access:'invited',expiresAt:group.members.find(item=>item.actor===actor)?.expiresAt};
  if (state !== 'joined') throw unavailable();
  const own = actor === row.owner;
  if (inactive.size) {
    const members=own?group.members.filter(member=>inactive.has(member.actor))
      .map(member=>({actor:member.actor,state:member.state,pilotAdmissionEnded:true as const})):[];
    return {...basic,access:own?'owner':'member',pilotPaused:true,members,tasks:[],overlap:[],noticesEnabled:false,telegramEligible:false,telegramEnabled:false,notices:[],plan:null};
  }
  const members = group.members.filter(item=>item.state==='joined'||own&&item.state==='invited'&&(item.expiresAt??0)>now);
  const currentMembers = members.map(member => ({
    actor:member.actor,state:member.state,...(member.expiresAt!==undefined?{expiresAt:member.expiresAt}:{}),
    ...(member.student?{ownershipEligible:false as const}:{}),
    ...(member.meetingFormat ? { meetingFormat: member.meetingFormat } : {}),
    ...(member.availability?{availability:member.availability.filter(window=>window.end>now)}:{}),
  }));
  const personal=members.find(member=>member.actor===actor)!;
  const overlap = groupOverlap(currentMembers, now);
  const plan=visiblePlan(group,overlap,actor);
  const notices=(personal.notices??[]).map(notice=>plan && notice.planId===plan.id ? {...notice,currentTime:{start:plan.start,end:plan.end}} : notice);
  const handoff=activeHandoff(group,row.owner,now);
  const sharedAnswer=sharedAnswerView(group,actor,row.owner,now);
  return {...basic,access:own?'owner':'member',members:currentMembers,tasks:group.tasks,overlap,noticesEnabled:!!personal.notices,telegramEligible:studentGroupNoticeCandidates().includes(actor),telegramEnabled:!!personal.telegram,...(personal.student?{personalCalendarEligible:false as const}:{}),notices,plan,
   ...(handoff&&(actor===handoff.from||actor===handoff.to)?{ownerHandoff:handoff}:{}),
   ...(sharedAnswer?{sharedAnswer}:{}),
  };
}

export async function createGroup(actor: string, body: Data, now = Date.now()) {
  requireGroupPilot(actor);
  const group: Group = {title:title(body?.title,100),revision:crypto.randomUUID(),members:[{actor,state:'joined'}],tasks:[]};
  const row = await put(actor,KIND,group);
  return groupView({id:row.id,owner:actor},group,actor,now);
}

export async function readGroup(actor: string, id: string, now = Date.now()) {
  const admission=await requireGroupAdmission(actor);
  const {row,group}=await loadGroup(id);
  requireMatchingMember(group,admission,now);
  const inactive=await inactiveGroupMembers(group.members);
  if(inactive.has(actor))throw unavailable();
  const view=groupView(row,group,actor,now,inactive),personal=group.members.find(m=>m.actor===actor);
  if(view.access!=='invited' && view.telegramEligible){
    const access=await studentWorkspace(actor);
    view.telegramEligible=access.mode==='student'&&studentGroupNoticeGrantEnabled(access.grant);
    const binding=access.mode==='student'&&view.telegramEligible&&view.noticesEnabled?await studentDeliveryBinding(access.grant):null;
    if(binding)view.telegramDestination={version:binding.version,suffix:binding.chatId.slice(-4)};
    view.telegramEnabled=!!(binding && personal?.telegram?.binding===binding.version && access.mode==='student' && personal.telegram.generation===access.grant.generation);
    if(view.telegramEnabled && personal?.telegram && view.notices.length){
      const statuses=await groupNoticeStatuses(id,personal.telegram,view.notices);
      for(const n of view.notices)n.delivery=statuses.get(n.id);
    }
  }
  await assertBoundBoardRead(row,group,admission,view.access!=='invited'&&!inactive.size,now);
  return view;
}

/** Read only the current, explicitly shared plan and task facts for a private group answer. */
export async function groupAnswerSnapshot(actor:string,id:string,revision:unknown,now=Date.now()):Promise<GroupAnswerSnapshot>{
 const admission=await requireGroupAdmission(actor);
 if(typeof revision!=='string')throw stale();
 const {row,group}=await loadGroup(id);
 if(requireMatchingMember(group,admission,now)!=='joined')throw unavailable();
 if((await inactiveGroupMembers(group.members)).size||group.revision!==revision)throw stale();
 await assertBoundBoardRead(row,group,admission,true,now);
 const facts=answerFacts(group,actor,row.owner,now);
 return {id:row.id,revision:group.revision,raw:row.data,...facts};
}

/** Verify access and the exact record after a slow, read-only model call. */
export async function assertGroupAnswerCurrent(actor:string,snapshot:Pick<GroupAnswerSnapshot,'id'|'revision'|'raw'|'plan'>,now=Date.now()){
 const admission=await requireGroupAdmission(actor);
 const {row,group}=await loadGroup(snapshot.id);
 if(requireMatchingMember(group,admission,now)!=='joined')throw unavailable();
 if((await inactiveGroupMembers(group.members)).size||group.revision!==snapshot.revision||row.data!==snapshot.raw)throw stale();
 if(snapshot.plan&&!visiblePlan(group,groupOverlap(group.members,now),actor))throw stale();
}

function sameShare(receipt:GroupAnswerReceipt|undefined,claims:GroupAnswerShareClaims,revision:string,now:number){
 return !!receipt&&receipt.id===claims.shareId&&receipt.revision===revision&&receipt.expiresAt>now&&receipt.planId===claims.planId&&
  receipt.taskIds.length===claims.taskIds.length&&receipt.taskIds.every((id,index)=>id===claims.taskIds[index]);
}
/** Commit a reference-only share with the same exact-row CAS as ordinary board edits. */
export async function commitGroupAnswerShare(actor:string,claims:GroupAnswerShareClaims,now=Date.now()):Promise<{id:string;revision:string}>{
 const admission=await requireGroupAdmission(actor);
 if(claims.kind!=='group-answer-share'||claims.actor!==actor||!isGroupDirectoryCursor(claims.groupId)||!isGroupDirectoryCursor(claims.shareId)||
  !isGroupDirectoryCursor(claims.revision)||typeof claims.digest!=='string'||claims.digest.length>100||!Number.isSafeInteger(claims.expiresAt)||claims.expiresAt<=now||
  (claims.planId!==null&&typeof claims.planId!=='string')||!Array.isArray(claims.taskIds)||claims.taskIds.length>40||new Set(claims.taskIds).size!==claims.taskIds.length||
  claims.taskIds.some(id=>typeof id!=='string'||id.length>100)||(!claims.planId&&!claims.taskIds.length))throw stale();
 const {row,group}=await loadGroup(claims.groupId);
 if(requireMatchingMember(group,admission,now)!=='joined')throw unavailable();
 if((await inactiveGroupMembers(group.members)).size)throw stale();
 if(sameShare(group.sharedAnswer,claims,group.revision,now))return {id:claims.shareId,revision:group.revision};
 if(group.revision!==claims.revision||await hash(row.data)!==claims.digest)throw stale();
 const facts=answerFacts(group,actor,row.owner,now);
 if((claims.planId!==null&&facts.planId!==claims.planId)||claims.taskIds.some(id=>!facts.taskIds.includes(id)))throw stale();
 const expiresAt=claims.planId&&facts.plan?facts.plan.end:Number.MAX_SAFE_INTEGER;
 if(expiresAt<=now)throw stale();
 const nextRevision=crypto.randomUUID();
 group.sharedAnswer={id:claims.shareId,createdAt:now,expiresAt,revision:nextRevision,planId:claims.planId,taskIds:[...claims.taskIds]};
 group.revision=nextRevision;
 const data=JSON.stringify(group);
 const guard=joinedGroupGuard(group.members);
 const result=await db().prepare('UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND data=?'+guard.sql).bind(data,now,row.owner,KIND,row.id,row.data,...guard.bindings).run();
 if(!result.meta.changes){
  const current=await loadGroup(claims.groupId);
  if(requireMatchingMember(current.group,await requireGroupAdmission(actor),now)==='joined'&&!(await inactiveGroupMembers(current.group.members)).size&&sameShare(current.group.sharedAnswer,claims,current.group.revision,now))return {id:claims.shareId,revision:current.group.revision};
  throw stale();
 }
 return {id:claims.shareId,revision:nextRevision};
}

/** Minimal, uncached group index derived only from the caller's current membership. */
export async function listStudentGroups(actor:string,after?:string|null,now=Date.now()):Promise<GroupDirectory>{
 const admission=await requireGroupAdmission(actor);
 if(after!==undefined&&after!==null&&!isGroupDirectoryCursor(after))throw new HttpError(400,'Choose a valid group directory cursor.');
 const cursor=after??'',student=admission.student,access=exactGroupAdmissionGuard(admission);
 const result=await db().prepare(`WITH member_rows AS (
   SELECT r.id,r.owner,
    CASE WHEN json_valid(r.data) THEN json_extract(r.data,'$.title') ELSE NULL END AS title,
    CASE WHEN m.type='object' THEN json_extract(m.value,'$.actor') ELSE NULL END AS actor,
    CASE WHEN m.type='object' THEN json_extract(m.value,'$.state') ELSE NULL END AS state,
    CASE WHEN m.type='object' AND json_type(m.value,'$.student')='object' THEN json_extract(m.value,'$.student') ELSE NULL END AS student,
    CASE WHEN m.type='object' THEN CASE WHEN json_type(m.value,'$.expiresAt')='integer'
     THEN json_extract(m.value,'$.expiresAt') ELSE NULL END ELSE NULL END AS expires_at
   FROM records r JOIN json_each(CASE WHEN json_valid(r.data) THEN
    CASE WHEN json_type(r.data,'$.members')='array' THEN r.data ELSE '{"members":[]}' END
    ELSE '{"members":[]}' END,'$.members') m
   WHERE r.kind=? AND r.id>? AND r.id=lower(r.id) AND length(r.id)=36
    AND length(replace(r.id,'-',''))=32 AND substr(r.id,9,1)='-' AND substr(r.id,14,1)='-' AND substr(r.id,15,1)='4'
    AND substr(r.id,19,1)='-' AND substr(r.id,20,1) GLOB '[89ab]' AND substr(r.id,24,1)='-'
    AND lower(replace(r.id,'-','')) NOT GLOB '*[^0-9a-f]*'
    AND CASE WHEN json_valid(r.data) THEN
     CASE WHEN json_type(r.data,'$.title')='text' AND json_type(r.data,'$.members')='array'
      AND length(trim(json_extract(r.data,'$.title'))) BETWEEN 1 AND 100 THEN 1 ELSE 0 END
     ELSE 0 END
  ), actor_groups AS (
   SELECT id,owner,title,MAX(state) AS member_state,MAX(expires_at) AS expires_at
   FROM member_rows WHERE actor=? GROUP BY id,owner,title
   HAVING COUNT(*)=1 AND json_extract(MAX(student),'$.invitation') IS ?
    AND json_extract(MAX(student),'$.owner') IS ? AND json_extract(MAX(student),'$.scope') IS ?
    AND json_extract(MAX(student),'$.generation') IS ? AND (MAX(state)='joined' OR
    (MAX(state)='invited' AND MAX(expires_at)>? AND MAX(expires_at)<=8640000000000000))
  )
  SELECT id,title,CASE WHEN member_state='invited' THEN 'invited' WHEN owner=? THEN 'owner' ELSE 'member' END AS access,
   CASE WHEN member_state='invited' THEN expires_at ELSE NULL END AS expires_at
  FROM actor_groups WHERE 1=1${access.sql} ORDER BY id LIMIT ?`).bind(KIND,cursor,actor,student?.invitation??null,student?.owner??null,student?.scope??null,student?.generation??null,now,actor,...access.bindings,DIRECTORY_PAGE_SIZE+1).all<{id:string;title:string;access:string;expires_at:number|null}>();
 const rows=result.results??[],hasMore=rows.length>DIRECTORY_PAGE_SIZE;
 const entries:GroupDirectoryEntry[]=rows.slice(0,DIRECTORY_PAGE_SIZE).flatMap(row=>{
  if(!isGroupDirectoryCursor(row.id)||typeof row.title!=='string'||!['owner','member','invited'].includes(row.access))return [];
  const entry={id:row.id,title:row.title,access:row.access as GroupDirectoryEntry['access']};
  if(entry.access==='invited'&&Number.isSafeInteger(row.expires_at)&&Number(row.expires_at)>now)return [{...entry,expiresAt:Number(row.expires_at)}];
  if(entry.access==='invited')return [];
  return [entry];
 });
 return {entries,next:hasMore?entries.at(-1)?.id??null:null};
}

function setMember(group: Group, actor: string, state: Member['state'], expiresAt?: number,student?:GroupStudentMembership) {
  const next = {actor,state,...(expiresAt !== undefined ? {expiresAt} : {}),...(student?{student}:{})};
  const index = group.members.findIndex(item=>item.actor===actor);
  if (index<0) group.members.push(next);
  else group.members[index]=next;
  if (state==='left'||state==='revoked') {
    if(group.ownerHandoff?.to===actor)delete group.ownerHandoff;
    releaseMemberTasks(group.tasks,actor);
  }
}

/** Group contents consist only of explicit group input. Exact record revisions
 * fence membership changes and group writes in the same compare-and-set. */
export async function changeGroup(actor: string, id: string, body: Data, now = Date.now()) {
  const started=Date.now();
  const admission=await requireGroupAdmission(actor);
  const {row,group}=await loadGroup(id);
  const state=requireMatchingMember(group,admission,now);
  const own=actor===row.owner;
  const op=body?.operation;
  if (state==='invited' && op!=='join' && op!=='decline') throw unavailable();
  const invitationExpiry=state==='invited'?group.members.find(member=>member.actor===actor)?.expiresAt:undefined;
  if (body?.revision!==group.revision) throw stale();
  const inactive=await inactiveGroupMembers(group.members);
  if(inactive.has(actor))throw unavailable();
  const recovering=op==='revoke'||op==='leave'||op==='decline'||op==='cancel-ownership';
  if (inactive.size && !recovering) {
    throw new HttpError(409,'Group coordination is paused until the owner removes the account whose pilot access ended.');
  }
  const previousPlan=group.plan && group.plan.start>now?group.plan:undefined;
  let notice:NoticeKind|undefined;
  let nextOwner=row.owner;
  const access=exactGroupAdmissionGuard(admission),groupGuard=recovering?{sql:'',bindings:[]}:joinedGroupGuard(group.members);
  let guard:{sql:string;bindings:(string|null)[]}={sql:'',bindings:[]};
  if(op==='offer-ownership'||op==='accept-ownership'||op==='cancel-ownership'){
    nextOwner=ownershipChange(group,row.owner,actor,body,now);
  } else if (op==='invite'||op==='revoke') {
    if (!own) throw new HttpError(403,'Only the group owner can manage invitations.');
    const participant=body.participant;
    if (!isGroupSubject(participant)||participant===actor) throw new HttpError(400,'Choose a different participant account.');
    const current=membership(group,participant,now);
    if (op==='invite') {
      const invited=await groupAdmission(participant);
      if(!invited)throw new HttpError(400,'Ask the participant to join the student workspace or opt into the pilot before inviting them.');
      if (current==='joined'||current==='invited'&&matchesGroupAdmission(group.members.find(member=>member.actor===participant),invited)) throw new HttpError(409,'That participant is already a member or has an active invitation.');
      if (group.members.filter(item=>item.actor!==participant&&(item.state==='joined'||item.state==='invited'&&(item.expiresAt??0)>now)).length>=8) throw new HttpError(409,'The preview supports up to eight active members and invitations.');
      if (group.members.length>=50&&!group.members.some(item=>item.actor===participant)) throw new HttpError(409,'This group has reached its invitation history limit.');
      setMember(group,participant,'invited',now+INVITE_TTL,invited.student);
      guard=exactGroupAdmissionGuard(invited);
    } else {
      if (current === 'joined') delete group.plan;
      if (current!=='joined'&&current!=='invited') throw new HttpError(409,'That participant has no active access.');
      setMember(group,participant,'revoked');
    }
  } else if (op==='join'||op==='decline') {
    if (state!=='invited') throw new HttpError(409,'That invitation is no longer open.');
    if (op === 'join') delete group.plan;
    setMember(group,actor,op==='join'?'joined':'declined',undefined,op==='join'?admission.student:undefined);
  } else if (op==='leave') {
    if (own) throw new HttpError(409,'Hand ownership to another joined member before leaving.');
    delete group.plan;
    setMember(group,actor,'left');
  } else if (op === 'set-meeting-format') {
    const format: unknown = body.format;
    if ('actor' in body || 'participant' in body ||
        (format !== null && !GROUP_MEETING_FORMATS.some(option => option === format))) {
      throw new HttpError(400, 'Choose your own meeting preference.');
    }
    const member = group.members.find(item => item.actor === actor)!;
    if ((member.meetingFormat ?? null) === format) return readGroup(actor, id, now);
    if (format === null) delete member.meetingFormat;
    else member.meetingFormat = format as MeetingFormat;
  } else if (op==='withdraw-availability-window') {
    if(Object.keys(body).some(key=>!['operation','revision','start','end'].includes(key))||!Number.isSafeInteger(body.start)||!Number.isSafeInteger(body.end)||body.start>=body.end)throw new HttpError(400,'Choose one of your shared time windows.');
    const member=group.members.find(item=>item.actor===actor)!;
    const windows=member.availability??[],index=windows.findIndex(window=>window.start===body.start&&window.end===body.end&&window.end>now);
    if(index<0)throw stale();
    member.availability=windows.filter((_,i)=>i!==index);
    if(previousPlan&&!availableForPlan(groupOverlap(group.members,now),previousPlan.start,previousPlan.end)){
      for(const recipient of group.members)for(const old of recipient.notices??[]){
        if(old.kind==='proposed'||old.kind==='time-changed'||old.kind==='details-changed')old.superseded=true;
      }
      delete group.plan;
    }
  } else if (op==='share-availability' || op==='withdraw-availability') {
    if ('participant' in body || 'actor' in body) throw new HttpError(400,'You can only change your own availability.');
    const member = group.members.find(member => member.actor === actor)!;
    if (op==='share-availability') shareWindow(member, body, now);
    else { delete member.availability; delete group.plan; }
  } else if (['propose-plan','reschedule-plan','withdraw-plan','accept-plan','unavailable-plan','withdraw-plan-vote'].includes(op)) {
    notice=planAction(group, actor, body, now);
    if(!notice)return readGroup(actor,id,now);
  } else if (op==='set-telegram-notices'){
    if('actor' in body||'participant' in body||typeof body.enabled!=='boolean')throw new HttpError(400,'Choose your own private Telegram notification preference.');
    const member=group.members.find(m=>m.actor===actor)!;
    if(body.enabled){
      if(!member.notices)throw new HttpError(409,'Enable board notices first.');
      const consent=await groupChannelConsent(actor,body.binding);
      member.telegram=consent.channel;guard=consent.guard;
    }else delete member.telegram;
  } else if (op==='set-plan-notices' || op==='clear-plan-notices') {
    if('actor' in body || 'participant' in body)throw new HttpError(400,'You can only change your own notices.');
    const member=group.members.find(member=>member.actor===actor)!;
    if(op==='clear-plan-notices'){if(member.notices)member.notices=[];}
    else {
      if(typeof body.enabled!=='boolean')throw new HttpError(400,'Choose whether to receive board notices.');
      if(body.enabled)member.notices??=[];
      else {delete member.notices;delete member.telegram;}
    }
  } else if (op === 'export-plan') {
    const current = visiblePlan(group, groupOverlap(group.members, now),actor);
    if (!current?.agreed || current.id !== body.planId) throw new HttpError(409, 'Every joined member must accept this current plan before exporting.');
    await assertBoundBoardRead(row,group,admission,true,now);
    return {calendar: calendarFile(current, now)};
  } else if (['add-task','offer-task','accept-task','decline-task','withdraw-task-offer','complete-task','withdraw-task-completion-note','release-task'].includes(op)) {
    changeSharedTask(group.tasks,actor,row.owner,group.members.filter(member=>member.state==='joined').map(member=>member.actor),body);
  } else {
    throw new HttpError(400,'Choose a supported group action.');
  }
  if(!notice && previousPlan && !group.plan)notice='withdrawn';
  const recipients=notice?notifyMembers(group,actor,notice,now,inactive):[];
  group.revision=crypto.randomUUID();
  const data=JSON.stringify(group);
  if(invitationExpiry!==undefined&&invitationExpiry<=now+Math.max(0,Date.now()-started))throw unavailable();
  const condition=' WHERE owner=? AND kind=? AND id=? AND data=?'+access.sql+groupGuard.sql+guard.sql;
  const expected=[row.owner,KIND,row.id,row.data,...access.bindings,...groupGuard.bindings,...guard.bindings];
  const write=nextOwner===row.owner
    ? db().prepare('UPDATE records SET data=?,updated_at=?'+condition).bind(data,now,...expected)
    : db().prepare('UPDATE records SET data=?,owner=?,updated_at=?'+condition).bind(data,nextOwner,now,...expected);
  const result=recipients.length?(await db().batch([write,...recipients.map(r=>queueGroupNotice(row.id,group.revision,r.actor,r.channel,r.notice,now))]))[0]:await write.run();
  if (!result.meta.changes) throw stale();
  return op==='leave'||op==='decline' ? {id:row.id,revision:group.revision,access:op==='leave'?'left':'declined'} : await readGroup(actor,id,now);
}


/** Exact, server-derived source for a personal calendar review. */
export async function agreedGroupCalendarSource(actor:string,id:unknown,revision:unknown,planId:unknown,now=Date.now()) {
  const admission=await requireGroupAdmission(actor);
  if (typeof id!=='string' || typeof revision!=='string' || typeof planId!=='string') throw unavailable();
  const {row,group}=await loadGroup(id);
  if (requireMatchingMember(group,admission,now)!=='joined') throw unavailable();
  const plan=visiblePlan(group,groupOverlap(group.members,now),actor);
  if ((await inactiveGroupMembers(group.members)).size || group.revision!==revision || !plan?.agreed || plan.id!==planId || plan.start<=now) throw stale();
  await assertBoundBoardRead(row,group,admission,true,now);
  return {id:row.id,revision,planId,raw:row.data,admissionGuard:joinedGroupGuard(group.members),title:plan.title,location:planLocation(plan),start:plan.start,end:plan.end};
}
export function groupCalendarGuard(source:{id:string;raw:string;admissionGuard:ReturnType<typeof joinedGroupGuard>}) {
  return {sql:" AND EXISTS (SELECT 1 FROM records WHERE id=? AND kind='coordination-group' AND data=?)"+source.admissionGuard.sql,bindings:[source.id,source.raw,...source.admissionGuard.bindings]};
}
export async function assertGroupCalendarSource(actor:string,source:{id:string;revision:string;planId:string;digest:string}) {
  const current=await agreedGroupCalendarSource(actor,source.id,source.revision,source.planId);
  if(await hash(current.raw)!==source.digest)throw stale();
  return current;
}
