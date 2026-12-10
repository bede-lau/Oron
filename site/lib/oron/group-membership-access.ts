import {groupPilotActors,groupPilotAllowed,groupPreviewEnabled,isGroupSubject} from './group-access';
import {studentInvitationConsentVersion,studentInvitationKind} from './student-admission';
import {studentMutationGuard,studentWorkspace} from './student-workspace';
import {db} from './store';

export type GroupStudentMembership={owner:string;scope:string;generation:string|null;invitation:string};
type Candidate={actor:string;student?:GroupStudentMembership};
type JoinedCandidate=Candidate&{state:string};
export type GroupAdmission=Candidate&{canHost:boolean};

export async function groupAdmission(actor:string):Promise<GroupAdmission|null>{
 if(!groupPreviewEnabled()||!isGroupSubject(actor))return null;
 if(groupPilotAllowed(actor))return {actor,canHost:true};
 const access=await studentWorkspace(actor);
 if(access.mode!=='student'||!access.grant.invitation)return null;
 const {owner,scope,generation,invitation}=access.grant;
 return {actor,canHost:false,student:{owner,scope,generation,invitation}};
}

export function matchesGroupAdmission(member:Candidate|undefined,admission:GroupAdmission){
 if(!member||member.actor!==admission.actor)return false;
 const bound=member.student,current=admission.student;
 if(!bound||!current)return !bound&&!current;
 return bound.owner===current.owner&&bound.scope===current.scope&&bound.generation===current.generation&&bound.invitation===current.invitation;
}

const emptyGuard={sql:'',bindings:[]};
export const exactGroupAdmissionGuard=(member:Candidate)=>member.student?studentMutationGuard({actor:member.actor,...member.student}):emptyGuard;

// The same membership check protects board writes, Calendar reviews and queued notices.
export const currentGroupMemberSql=`CASE
 WHEN json_type(member.value,'$.student') IS NULL THEN json_extract(member.value,'$.actor') IN (SELECT value FROM json_each(?))
 WHEN json_type(member.value,'$.student')='object' THEN
  json_extract(member.value,'$.student.owner')=(SELECT value FROM keys WHERE key='owner')
  AND json_extract(member.value,'$.student.generation') IS (SELECT value FROM keys
   WHERE key='student-workspace-access:'||json_extract(member.value,'$.student.scope'))
  AND (json_type(member.value,'$.student.generation')='null' OR json_extract(member.value,'$.student.generation') LIKE 'active:%')
  AND EXISTS (SELECT 1 FROM records a WHERE a.id=json_extract(member.value,'$.student.invitation')
   AND a.owner=json_extract(member.value,'$.student.owner') AND a.kind='${studentInvitationKind}'
   AND json_extract(a.data,'$.actor')=json_extract(member.value,'$.actor')
   AND json_extract(a.data,'$.status')='accepted'
   AND json_extract(a.data,'$.consentVersion')='${studentInvitationConsentVersion}')
 ELSE 0 END`;
const inactiveMemberWhere=`json_extract(member.value,'$.state')='joined' AND COALESCE((${currentGroupMemberSql}),0)=0`;

export function joinedGroupGuard(members:JoinedCandidate[]){
 if(!members.some(member=>member.state==='joined'&&member.student))return emptyGuard;
 return {sql:` AND NOT EXISTS (SELECT 1 FROM json_each(?) member WHERE ${inactiveMemberWhere})`,
  bindings:[JSON.stringify(members),JSON.stringify(groupPilotActors())]};
}

export async function inactiveGroupMembers(members:JoinedCandidate[]){
 if(!members.some(member=>member.state==='joined'&&member.student))
  return new Set(members.filter(member=>member.state==='joined'&&!groupPilotAllowed(member.actor)).map(member=>member.actor));
 const {results}=await db().prepare(`SELECT json_extract(member.value,'$.actor') AS actor
  FROM json_each(?) member WHERE ${inactiveMemberWhere}`)
  .bind(JSON.stringify(members),JSON.stringify(groupPilotActors())).all<{actor:string}>();
 return new Set(results.map(row=>row.actor));
}
