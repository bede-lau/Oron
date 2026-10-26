import {db,get,list,put,settings,type Data,type RecordItem} from './store';
import {validateSkill,evaluateSkill,type SkillDefinition} from './learning';
import {canonicalJson,sha256Hex} from './workflow-contracts';
import {emitEvent} from './events';

/**
 * Opt-in skill improvement proposals (B3b). Successful and corrected skill traces become
 * replay fixtures in a candidate definition that is proposed, never promoted, by Oron. Each
 * proposal is bound to the hash of the exact definition it evaluates and to the installed
 * skill version; a rejected hash is never proposed again; archived proposals can be restored.
 */
export const SKILL_TRACE_KIND='skill-trace';
export const IMPROVEMENT_LIMITS={maxTraceInput:4_000,maxTraceOutput:12_000,maxTracesScanned:100,maxNewFixtures:6,maxFixtures:20,traceRetentionMs:30*24*60*60_000} as const;
export type SkillTrace=RecordItem&{skillId:string;version:number;input:string;output:string;outcome:'success'|'failure'|'corrected';correction?:string;consumedBy?:string};

export async function improvementEnabled(owner:string){return (await settings(owner)).skillImprovementEnabled===true;}

export async function recordSkillTrace(owner:string,input:{skillId:string;input:unknown;output?:unknown;outcome:unknown;correction?:unknown;now?:number}){
 if(!await improvementEnabled(owner))throw new TypeError('Skill improvement is off; turn it on in Settings before recording traces.');
 const skill=await get(owner,'skill',input.skillId);
 if(!skill)throw new TypeError('Skill not found.');
 if(typeof input.input!=='string'||!input.input.trim()||input.input.length>IMPROVEMENT_LIMITS.maxTraceInput)throw new TypeError('Record the bounded skill input.');
 if(!['success','failure','corrected'].includes(String(input.outcome)))throw new TypeError('Trace outcome must be success, failure or corrected.');
 const outcome=input.outcome as SkillTrace['outcome'];
 const output=typeof input.output==='string'?input.output.slice(0,IMPROVEMENT_LIMITS.maxTraceOutput):'';
 const correction=typeof input.correction==='string'?input.correction.slice(0,IMPROVEMENT_LIMITS.maxTraceOutput):undefined;
 if(outcome==='corrected'&&!correction?.trim())throw new TypeError('A corrected trace needs the corrected output.');
 const trace:Omit<SkillTrace,'id'|'createdAt'|'updatedAt'>={skillId:skill.id,version:skill.version,input:input.input,output,outcome,...(correction?{correction}:{})};
 return await put(owner,SKILL_TRACE_KIND,trace) as SkillTrace;
}

export async function listTraces(owner:string,skillId:string):Promise<SkillTrace[]>{
 const rows=(await db().prepare(`SELECT id,data,created_at,updated_at FROM records WHERE owner=? AND kind='${SKILL_TRACE_KIND}' AND json_extract(data,'$.skillId')=? ORDER BY created_at DESC LIMIT ?`).bind(owner,skillId,IMPROVEMENT_LIMITS.maxTracesScanned).all<{id:string;data:string;created_at:number;updated_at:number}>()).results||[];
 return rows.map(row=>({...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at}) as SkillTrace);
}
/** Traces are owner content: unconsumed ones expire after the retention window; the service tick calls this. */
export async function purgeExpiredTraces(owner:string,now=Date.now()){
 const result=await db().prepare(`DELETE FROM records WHERE owner=? AND kind='${SKILL_TRACE_KIND}' AND json_extract(data,'$.consumedBy') IS NULL AND created_at<=?`).bind(owner,now-IMPROVEMENT_LIMITS.traceRetentionMs).run();
 return result.meta.changes;
}

export const evaluationHashOf=(definition:SkillDefinition,baseVersion:number)=>sha256Hex(canonicalJson({engine:'deterministic-reply-template-v1',baseVersion,definition}));

const fixtureId=(trace:SkillTrace)=>`trace-${trace.id.slice(0,8)}`;

export type ImprovementResult=
 |{status:'disabled'}
 |{status:'no_traces'}
 |{status:'suppressed';evaluationHash:string;rejectedProposalId:string}
 |{status:'existing';proposal:RecordItem}
 |{status:'proposed';proposal:RecordItem;evaluationHash:string;templateChangeNeeded:boolean};

/** Build one candidate from unconsumed traces of the installed version. Oron proposes; the owner decides. */
export async function proposeImprovement(owner:string,skillId:string,now=Date.now()):Promise<ImprovementResult>{
 if(!await improvementEnabled(owner))return {status:'disabled'};
 const skill=await get(owner,'skill',skillId);
 if(!skill)throw new TypeError('Skill not found.');
 const current=validateSkill(skill.definition);
 const all=(await listTraces(owner,skillId)).filter(trace=>trace.version===skill.version&&!trace.consumedBy);
 const traces=all.filter(trace=>trace.outcome!=='failure');
 // Failed examples stay in the proposal as evidence of what went wrong; they never become replay fixtures.
 const failures=all.filter(trace=>trace.outcome==='failure');
 if(!traces.length)return {status:'no_traces'};
 const existingIds=new Set(current.fixtures.map(f=>f.id));
 const existingInputs=new Set(current.fixtures.map(f=>f.input));
 const additions:SkillDefinition['fixtures']=[];
 let templateChangeNeeded=false;
 for(const trace of traces.sort((a,b)=>a.createdAt-b.createdAt)){
  if(additions.length>=IMPROVEMENT_LIMITS.maxNewFixtures||current.fixtures.length+additions.length>=IMPROVEMENT_LIMITS.maxFixtures)break;
  if(existingInputs.has(trace.input))continue;
  const expected=trace.outcome==='corrected'?trace.correction!:trace.output;
  if(!expected)continue;
  const reproduced=current.template.replaceAll('{{input}}',trace.input).slice(0,current.maxOutputChars)===expected;
  if(!reproduced)templateChangeNeeded=true;
  const id=fixtureId(trace);if(existingIds.has(id))continue;
  additions.push({id,input:trace.input,expectedOutput:expected,heldOut:true});existingInputs.add(trace.input);existingIds.add(id);
 }
 if(!additions.length)return {status:'no_traces'};
 const definition:SkillDefinition={...current,fixtures:[...current.fixtures,...additions]};
 const evaluationHash=await evaluationHashOf(definition,skill.version);
 const proposals=await list(owner,'skill-proposal',200);
 const rejected=proposals.find(p=>p.evaluationHash===evaluationHash&&(p.status==='rejected'||(p.status==='archived'&&p.archivedFrom==='rejected')));
 if(rejected)return {status:'suppressed',evaluationHash,rejectedProposalId:rejected.id};
 const open=proposals.find(p=>p.evaluationHash===evaluationHash&&!['promoted','archived','rejected'].includes(p.status));
 if(open)return {status:'existing',proposal:open};
 const traceIds=traces.filter(trace=>additions.some(f=>f.input===trace.input)).map(trace=>trace.id);
 const proposal=await put(owner,'skill-proposal',{definition,outcomeIds:[],sourceIds:[],memoryIds:[],wikiIds:[],baseSkillId:skill.id,baseVersion:skill.version,status:'proposed',version:1,failureTraceIds:failures.map(t=>t.id),failureExamples:failures.slice(0,IMPROVEMENT_LIMITS.maxNewFixtures).map(t=>({input:t.input.slice(0,220),output:t.output.slice(0,220)})),lesson:templateChangeNeeded?'Corrected traces do not match the current template; the owner must edit the template before this can pass replay.':'Adds held-out replay fixtures from reviewed traces.',evaluation:null,origin:'improvement',evaluationHash,traceIds,templateChangeNeeded,proposedAt:now});
 for(const id of traceIds)await db().prepare(`UPDATE records SET data=json_set(data,'$.consumedBy',?),updated_at=? WHERE owner=? AND kind='${SKILL_TRACE_KIND}' AND id=?`).bind(proposal.id,now,owner,id).run();
 await emitEvent(owner,{type:'skill.proposal.created',key:proposal.id,now});
 return {status:'proposed',proposal,evaluationHash,templateChangeNeeded};
}

/** Evaluation is only valid for the exact definition and base version the proposal was bound to. */
export async function verifyProposalBinding(owner:string,proposalId:string){
 const proposal=await get(owner,'skill-proposal',proposalId);
 if(!proposal)throw new TypeError('Proposal not found.');
 if(proposal.origin!=='improvement')return {proposal,bound:true as const};
 const definition=validateSkill(proposal.definition);
 const hash=await evaluationHashOf(definition,proposal.baseVersion);
 if(hash!==proposal.evaluationHash)throw new TypeError('The proposal no longer matches its evaluation hash.');
 const base=await get(owner,'skill',proposal.baseSkillId);
 if(!base||base.version!==proposal.baseVersion)throw new TypeError('The base skill changed. Review a fresh proposal.');
 return {proposal,bound:true as const,evaluation:evaluateSkill(definition)};
}

async function setStatus(owner:string,id:string,from:string[],to:string,patch:Data,now:number){
 const proposal=await get(owner,'skill-proposal',id);
 if(!proposal)throw new TypeError('Proposal not found.');
 if(!from.includes(proposal.status))throw new TypeError(`This proposal is ${proposal.status}.`);
 const keys=Object.keys(patch);
 const updated=await db().prepare(`UPDATE records SET data=json_set(data,'$.status',?${keys.map(key=>`,'$.${key}',json(?)`).join('')}),updated_at=? WHERE owner=? AND kind='skill-proposal' AND id=? AND json_extract(data,'$.status')=?`).bind(to,...keys.map(key=>JSON.stringify(patch[key]??null)),now,owner,id,proposal.status).run();
 if(!updated.meta.changes)throw new TypeError('The proposal changed; reload and try again.');
 return (await get(owner,'skill-proposal',id))!;
}

/** Rejecting suppresses the same evaluation hash for good and frees its traces for a different candidate. */
export async function rejectProposal(owner:string,id:string,reason:unknown,now=Date.now()){
 const proposal=await setStatus(owner,id,['proposed','evaluated','failed'],'rejected',{rejectedAt:now,rejectionReason:typeof reason==='string'?reason.slice(0,400):null},now);
 await db().prepare(`UPDATE records SET data=json_remove(data,'$.consumedBy'),updated_at=? WHERE owner=? AND kind='${SKILL_TRACE_KIND}' AND json_extract(data,'$.consumedBy')=?`).bind(now,owner,id).run();
 return proposal;
}
export async function archiveProposal(owner:string,id:string,now=Date.now()){
 const proposal=await get(owner,'skill-proposal',id);
 if(!proposal)throw new TypeError('Proposal not found.');
 return setStatus(owner,id,['proposed','evaluated','failed','rejected'],'archived',{archivedFrom:proposal.status,archivedAt:now},now);
}
/** Restore returns the proposal to its pre-archive state; a rejected hash stays rejected. */
export async function restoreProposal(owner:string,id:string,now=Date.now()){
 const proposal=await get(owner,'skill-proposal',id);
 if(!proposal)throw new TypeError('Proposal not found.');
 const to=proposal.archivedFrom==='rejected'?'rejected':'proposed';
 return setStatus(owner,id,['archived'],to,{archivedFrom:null,restoredAt:now,...(to==='proposed'?{evaluation:null}:{})},now);
}
