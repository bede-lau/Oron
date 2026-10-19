import type {Data} from './store';
import {isSourceEligible} from './knowledge.ts';
import {forgottenContextGuard} from './private-context-guard.ts';
import {sourceContextGuard} from './source-context-guard.ts';
type Row={id:string;data:string;created_at:number;updated_at:number};
export type SkillDefinition={title:string;template:string;maxOutputChars:number;capabilities:['draft_reply'];fixtures:{id:string;input:string;expectedOutput:string;heldOut:boolean}[]};
/** The initial skill engine is deliberately deterministic and has no tools or external side effects. */
export function validateSkill(input:unknown):SkillDefinition{
 const value=input as SkillDefinition;
 if(!value||typeof value.title!=='string'||!value.title.trim()||value.title.length>160||typeof value.template!=='string'||value.template.length>4000||!value.template.includes('{{input}}')||!Number.isInteger(value.maxOutputChars)||value.maxOutputChars<1||value.maxOutputChars>12000)throw new TypeError('Provide a bounded reply template with an {{input}} placeholder.');
 if(!Array.isArray(value.capabilities)||value.capabilities.length!==1||value.capabilities[0]!=='draft_reply')throw new TypeError('Skills cannot gain tools, source access, spending, connector scopes or approval privileges.');
 if(!Array.isArray(value.fixtures)||value.fixtures.length<3||value.fixtures.length>20||!value.fixtures.some(f=>f.heldOut))throw new TypeError('Provide at least three replay fixtures including a held-out case.');
 const ids=new Set<string>();for(const f of value.fixtures){if(!f||typeof f.id!=='string'||!f.id||ids.has(f.id)||typeof f.input!=='string'||f.input.length>4000||typeof f.expectedOutput!=='string'||f.expectedOutput.length>12000||typeof f.heldOut!=='boolean')throw new TypeError('Invalid replay fixture.');ids.add(f.id);}
 return {title:value.title,template:value.template,maxOutputChars:value.maxOutputChars,capabilities:['draft_reply'],fixtures:value.fixtures};
}
export function runSkill(skill:SkillDefinition,input:string){if(typeof input!=='string'||input.length>4000)throw new TypeError('Input exceeds the skill budget.');return skill.template.replaceAll('{{input}}',input).slice(0,skill.maxOutputChars);}
export function evaluateSkill(input:unknown){const skill=validateSkill(input);const runs=skill.fixtures.flatMap(f=>Array.from({length:5},(_,i)=>({fixtureId:f.id,heldOut:f.heldOut,run:i+1,passed:runSkill(skill,f.input)===f.expectedOutput})));return {passed:runs.every(r=>r.passed),runs,pass5:skill.fixtures.filter(f=>runs.filter(r=>r.fixtureId===f.id).every(r=>r.passed)).length/skill.fixtures.length,engine:'deterministic-reply-template-v1'};}
export function learningStore(database:D1Database){
 async function get(owner:string,kind:string,id:string){const row=await database.prepare('SELECT * FROM records WHERE owner=? AND kind=? AND id=?').bind(owner,kind,id).first<Row>();return row?{...JSON.parse(row.data),id:row.id}:null;}
 async function guardedSave(owner:string,kind:string,value:Data,id:string,dependencies:{kind:string;record:Data}[]){
  const snapshot=(record:Data)=>{const data={...record};delete data.id;return JSON.stringify(data);};
  const refs=dependencies.map(dep=>({id:dep.record.id,kind:dep.kind,data:snapshot(dep.record)}));
  const forgetGuard=forgottenContextGuard(owner,refs);
  const now=Date.now(),data={...value};delete data.id;
  const sourceGuard=sourceContextGuard(owner,dependencies.map(dep=>({id:dep.record.id,kind:dep.kind})),now);
  const result=await database.prepare(`INSERT INTO records (id,owner,kind,data,created_at,updated_at)
    SELECT ?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM json_each(?) ref WHERE NOT EXISTS
      (SELECT 1 FROM records r WHERE r.owner=? AND r.kind=json_extract(ref.value,'$.kind') AND r.id=json_extract(ref.value,'$.id') AND r.data=json_extract(ref.value,'$.data')
        AND (r.kind<>'source' OR (json_extract(r.data,'$.status') IN ('ready','stale')
          AND COALESCE(json_extract(r.data,'$.accessStatus'),'') NOT IN ('revoked','denied','disconnected','forgotten')
          AND (json_extract(r.data,'$.expiresAt') IS NULL OR json_extract(r.data,'$.expiresAt')>?)))
        AND (r.kind<>'task-capture' OR json_extract(r.data,'$.expiresAt')>?)))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) ref LEFT JOIN records s
      ON s.owner=? AND s.kind='source' AND s.id=json_extract(ref.value,'$.id')
      WHERE s.id IS NULL OR COALESCE(json_extract(s.data,'$.revision'),json_extract(s.data,'$.syncedAt'),s.updated_at)<>json_extract(ref.value,'$.revision'))
    ${forgetGuard.sql} ${sourceGuard.sql}
    ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind`)
   .bind(id,owner,kind,JSON.stringify(data),now,now,JSON.stringify(refs),owner,now,now,JSON.stringify(value.sourceRevisions||[]),owner,...forgetGuard.bindings,...sourceGuard.bindings).run();
  if(!result.meta.changes)throw new TypeError('Provenance changed or was forgotten during the operation.');return {...data,id} as Data&{id:string};
 }
 async function dependencies(owner:string,record:Data){
  const refs:{kind:string;record:Data}[]=[];
  const targets:{kind:string;id:string}[]=[];
  for(const [field,kind] of [['sourceIds','source'],['memoryIds','memory'],['wikiIds','wiki-page'],['outcomeIds','task-outcome']] as const){for(const id of field==='sourceIds'?[...new Set([...(record.sourceIds||[]),...(record.sourceRevisions||[]).map((ref:Data)=>ref.id)])]:record[field]||[])targets.push({kind,id});}
  for(let offset=0;offset<targets.length;offset+=4){
   const batch=targets.slice(offset,offset+4);
   const records=await Promise.all(batch.map(target=>get(owner,target.kind,target.id)));
   for(let index=0;index<batch.length;index++){
    const {kind}=batch[index],item=records[index];
    if(!item||(kind==='source'&&!isSourceEligible(item)))throw new TypeError('A referenced '+kind+' was removed, changed or revoked.');
    refs.push({kind,record:item});
   }
  }
  return refs;
 }
 async function list(owner:string,kind:string){return ((await database.prepare('SELECT * FROM records WHERE owner=? AND kind=? ORDER BY updated_at DESC LIMIT 100').bind(owner,kind).all<Row>()).results||[]).map(r=>({...JSON.parse(r.data),id:r.id}));}
 async function recordOutcome(owner:string,input:Data){
  if(typeof input.objective!=='string'||input.objective.length>500||!['success','failure','corrected','rejected'].includes(input.result)||typeof input.observableResult!=='string'||input.observableResult.length>2000)throw new TypeError('Record a bounded task objective and observable result.');
  // Never copy private source bodies or credentials into a lesson ledger.
  const sourceRevisions=Array.isArray(input.sourceRevisions)?input.sourceRevisions.filter((ref:Data)=>ref&&typeof ref.id==='string'&&(typeof ref.revision==='number'||typeof ref.revision==='string')).slice(0,50):[];
  const candidate={objective:input.objective,result:input.result,observableResult:input.observableResult,correction:typeof input.correction==='string'?input.correction.slice(0,2000):null,sourceIds:Array.isArray(input.sourceIds)?input.sourceIds.filter((x:unknown)=>typeof x==='string').slice(0,50):[],memoryIds:Array.isArray(input.memoryIds)?input.memoryIds.filter((x:unknown)=>typeof x==='string').slice(0,50):[],wikiIds:Array.isArray(input.wikiIds)?input.wikiIds.filter((x:unknown)=>typeof x==='string').slice(0,50):[],model:input.model||null,skillVersion:input.skillVersion||null,sourceRevisions,lesson:null};
  candidate.sourceIds=[...new Set([...candidate.sourceIds,...sourceRevisions.map((ref:Data)=>ref.id)])];
  if(input.taskCaptureId)return recordSystemOutcome(owner,{...candidate,taskCaptureId:input.taskCaptureId});
  return guardedSave(owner,'task-outcome',candidate,crypto.randomUUID(),await dependencies(owner,candidate));
 }
 /** Internal observations retain their capture and exact context until the atomic insert. */
 async function recordSystemOutcome(owner:string,input:Data){
  if(typeof input.taskCaptureId!=='string')throw new TypeError('A task capture is required for model outcomes.');
  const capture=await get(owner,'task-capture',input.taskCaptureId);
  if(!capture||capture.expiresAt<=Date.now())throw new TypeError('Task context expired or was forgotten.');
  const candidate={...input,sourceIds:[...new Set([...(capture.sourceIds||[]),...(input.sourceIds||[])])],sourceRevisions:[...(capture.sourceRevisions||[]),...(input.sourceRevisions||[])],memoryIds:[...new Set([...(capture.memoryIds||[]),...(input.memoryIds||[])])],wikiIds:[...new Set([...(capture.wikiIds||[]),...(input.wikiIds||[])])],attachmentIds:capture.attachmentIds||[]};
  const refs=[{kind:'task-capture',record:capture},...await dependencies(owner,candidate)];
  if(input.observableResult?.messageId){const message=await get(owner,'message',input.observableResult.messageId);if(!message)throw new TypeError('The answer was forgotten.');refs.push({kind:'message',record:message});}
  return guardedSave(owner,'task-outcome',candidate,crypto.randomUUID(),refs);
 }
 async function propose(owner:string,input:Data){const definition=validateSkill(input.definition);const outcomeIds=Array.isArray(input.outcomeIds)?input.outcomeIds:[];if(!outcomeIds.length||outcomeIds.length>20)throw new TypeError('Link a skill proposal to observed task outcomes.');const baseSkill=input.baseSkillId?await get(owner,'skill',input.baseSkillId):null;if(input.baseSkillId&&!baseSkill)throw new TypeError('Base skill not found.');const outcomes=[];for(const id of outcomeIds){const outcome=await get(owner,'task-outcome',id);if(!outcome)throw new TypeError('Outcome not found for this owner.');outcomes.push(outcome);}const candidate={definition,outcomeIds,sourceIds:[...new Set(outcomes.flatMap(o=>o.sourceIds||[]))],memoryIds:[...new Set(outcomes.flatMap(o=>o.memoryIds||[]))],wikiIds:[...new Set(outcomes.flatMap(o=>o.wikiIds||[]))],baseSkillId:baseSkill?.id||null,baseVersion:baseSkill?.version||null,status:'proposed',version:1,lesson:typeof input.lesson==='string'?input.lesson.slice(0,2000):'',evaluation:null};const refs=await dependencies(owner,candidate);return guardedSave(owner,'skill-proposal',candidate,crypto.randomUUID(),refs);}
 async function evaluate(owner:string,id:string){const proposal=await get(owner,'skill-proposal',id);if(!proposal)throw new TypeError('Proposal not found.');if(proposal.status==='promoted')throw new TypeError('Promoted proposals are immutable.');const evaluation=evaluateSkill(proposal.definition);return guardedSave(owner,'skill-proposal',{...proposal,evaluation,status:evaluation.passed?'evaluated':'failed'},id,[{kind:'skill-proposal',record:proposal},...await dependencies(owner,proposal)]);}
 async function promote(owner:string,id:string){
  const proposal=await get(owner,'skill-proposal',id);if(!proposal)throw new TypeError('Proposal not found.');const definition=validateSkill(proposal.definition);const evaluation=evaluateSkill(definition);
  for(const sourceId of proposal.sourceIds||[]){const source=await get(owner,'source',sourceId);if(!source||!isSourceEligible(source))throw new TypeError('A proposal source is missing, expired or revoked.');}
  for(const memoryId of proposal.memoryIds||[])if(!await get(owner,'memory',memoryId))throw new TypeError('A proposal memory was forgotten.');
  for(const wikiId of proposal.wikiIds||[])if(!await get(owner,'wiki-page',wikiId))throw new TypeError('A proposal wiki note was removed.');
  if(proposal.status!=='evaluated'||!proposal.evaluation?.passed||!evaluation.passed)throw new TypeError('Replay evaluation must pass before explicit promotion.');
  const base=proposal.baseSkillId?await get(owner,'skill',proposal.baseSkillId):null;if(proposal.baseSkillId&&(!base||base.version!==proposal.baseVersion))throw new TypeError('The base skill changed. Review a fresh proposal.');
  const claim=await database.prepare("UPDATE records SET data=json_set(data,'$.status','promoting') WHERE owner=? AND kind='skill-proposal' AND id=? AND json_extract(data,'$.status')='evaluated'").bind(owner,id).run();if(!claim.meta.changes)throw new TypeError('Proposal promotion already consumed.');
  try{
  const claimed=await get(owner,'skill-proposal',id);if(!claimed)throw new TypeError('Proposal was forgotten.');const refs=[{kind:'skill-proposal',record:claimed},...await dependencies(owner,claimed),...(base?[{kind:'skill',record:base}]:[])];
  const version=base?base.version+1:1;
  const skill=await guardedSave(owner,'skill',{definition,version,proposalId:id,sourceIds:proposal.sourceIds||[],memoryIds:proposal.memoryIds||[],wikiIds:proposal.wikiIds||[],status:'active',reviewedAt:Date.now(),privileges:['draft_reply']},base?.id||crypto.randomUUID(),refs);
  await guardedSave(owner,'skill-version',{skillId:skill.id,version,definition,sourceIds:proposal.sourceIds||[],memoryIds:proposal.memoryIds||[],wikiIds:proposal.wikiIds||[],privileges:['draft_reply']},crypto.randomUUID(),[{kind:'skill',record:skill},...await dependencies(owner,skill)]);await guardedSave(owner,'skill-proposal',{...proposal,status:'promoted',skillId:skill.id},id,[{kind:'skill-proposal',record:claimed},{kind:'skill',record:skill},...await dependencies(owner,skill)]);return skill;
  }catch(error){await database.prepare("UPDATE records SET data=json_set(data,'$.status','evaluated') WHERE owner=? AND kind='skill-proposal' AND id=? AND json_extract(data,'$.status')='promoting'").bind(owner,id).run();throw error;}
 }
 async function rollback(owner:string,skillId:string,version:number){
  const skill=await get(owner,'skill',skillId);if(!skill)throw new TypeError('Skill not found.');const previous=(await list(owner,'skill-version')).find(v=>v.skillId===skillId&&v.version===version);if(!previous)throw new TypeError('Skill version not found.');const definition=validateSkill(previous.definition);
  const next=await guardedSave(owner,'skill',{...skill,definition,version:skill.version+1,sourceIds:previous.sourceIds||[],memoryIds:previous.memoryIds||[],wikiIds:previous.wikiIds||[],privileges:['draft_reply'],rollbackFrom:skill.version},skillId,[{kind:'skill',record:skill},{kind:'skill-version',record:previous},...await dependencies(owner,previous)]);
  await guardedSave(owner,'skill-version',{skillId,version:next.version,definition,sourceIds:next.sourceIds,memoryIds:next.memoryIds,wikiIds:next.wikiIds,privileges:['draft_reply'],rollbackFrom:skill.version},crypto.randomUUID(),[{kind:'skill',record:next},...await dependencies(owner,next)]);return next;
 }
 async function execute(owner:string,skillId:string,input:string){const skill=await get(owner,'skill',skillId);if(!skill||skill.status!=='active')throw new TypeError('Active reviewed skill not found.');await dependencies(owner,skill);return {output:runSkill(validateSkill(skill.definition),input),skillId,version:skill.version,capability:'draft_reply'};}
 async function state(owner:string){const [outcomes,proposals,skills,versions]=await Promise.all([list(owner,'task-outcome'),list(owner,'skill-proposal'),list(owner,'skill'),list(owner,'skill-version')]);return {outcomes,proposals,skills,versions,engine:'deterministic-reply-template-v1'};}
 return {recordOutcome,recordSystemOutcome,propose,evaluate,promote,rollback,execute,state};
}
