import {db,type Data} from './store';
import {assertOperation} from './integration-operations';
import {createResearchChild,runResearchChild,joinResearchChild,cancelResearchChild,getResearchChild,ResearchChildError,RESEARCH_CHILD_LIMITS,type ParentProbe,type PublicEvidence,type ResearchChildAdapter} from './research-subtask';
import {emitEvent} from './events';

/**
 * Scoped read-only specialist profiles (B4). A profile is a fixed, named budget around the
 * existing research child contract: how many public queries it may fan out, how deep nested
 * fan-outs may go, how long and how many citations. Every child is created through
 * createResearchChild, so the public-only query check, parent fence, privacy revision,
 * deadline and cancellation rules are inherited unchanged. Profiles never carry write authority.
 */
export const SPECIALIST_FANOUT_KIND='specialist-fanout';
export type SpecialistProfile={id:string;label:string;purpose:string;operation:'research.subtask';maxChildren:number;maxDepth:number;budgetMs:number;maxTotalBudgetMs:number;maxCitations:number;privacySlice:'public_only'};
export const SPECIALIST_PROFILES:Readonly<Record<string,SpecialistProfile>>=Object.freeze({
 'public-researcher':{id:'public-researcher',label:'Public researcher',purpose:'Parallel public web reads for a research step.',operation:'research.subtask',maxChildren:4,maxDepth:1,budgetMs:20_000,maxTotalBudgetMs:60_000,maxCitations:8,privacySlice:'public_only'},
 'fact-checker':{id:'fact-checker',label:'Fact checker',purpose:'Independent public confirmation of one or two claims.',operation:'research.subtask',maxChildren:2,maxDepth:0,budgetMs:10_000,maxTotalBudgetMs:20_000,maxCitations:4,privacySlice:'public_only'},
 'venue-scout':{id:'venue-scout',label:'Venue scout',purpose:'Public venue, opening hours and address lookups.',operation:'research.subtask',maxChildren:3,maxDepth:0,budgetMs:15_000,maxTotalBudgetMs:30_000,maxCitations:6,privacySlice:'public_only'},
});

export function validateProfile(profile:SpecialistProfile){
 // Admission through the shared typed registry: the operation must be a read with no approval class and the child executor.
 assertOperation(profile.operation,{kind:'read',approval:'none',executor:'research.child'});
 if(!Number.isInteger(profile.maxChildren)||profile.maxChildren<1||profile.maxChildren>8)throw new ResearchChildError('Specialist fan-out must allow 1–8 children.',400);
 if(!Number.isInteger(profile.maxDepth)||profile.maxDepth<0||profile.maxDepth>2)throw new ResearchChildError('Specialist depth must be 0–2.',400);
 if(profile.budgetMs*profile.maxChildren>profile.maxTotalBudgetMs*2)throw new ResearchChildError('Specialist budgets are inconsistent.',400);
 if(profile.privacySlice!=='public_only')throw new ResearchChildError('Specialists read public data only.',403);
 return profile;
}
for(const profile of Object.values(SPECIALIST_PROFILES))validateProfile(profile);

export type FanoutStatus='queued'|'running'|'complete'|'partial'|'failed'|'cancelled';
export type SpecialistFanout={id:string;owner:string;profileId:string;parentRunId:string;parentFence:number;parentPrivacyRevision:number;stepId:string;depth:number;parentFanoutId?:string;childIds:string[];queries:string[];status:FanoutStatus;budget:{perChildMs:number;totalMs:number;maxCitations:number};createdAt:number;updatedAt:number};
type Row={id:string;data:string;created_at:number;updated_at:number};
const decode=(row:Row):SpecialistFanout=>({...JSON.parse(row.data),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at});
async function load(owner:string,id:string){const row=await db().prepare(`SELECT * FROM records WHERE owner=? AND kind='${SPECIALIST_FANOUT_KIND}' AND id=?`).bind(owner,id).first<Row>();return row?decode(row):null;}
async function save(fanout:SpecialistFanout,expectedUpdatedAt:number|null){
 const {id,owner,createdAt,updatedAt,...body}=fanout;void updatedAt;const now=Date.now();
 const result=expectedUpdatedAt===null
  ?await db().prepare(`INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) VALUES (?,?,'${SPECIALIST_FANOUT_KIND}',?,?,?)`).bind(id,owner,JSON.stringify({...body,owner}),createdAt,now).run()
  :await db().prepare(`UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind='${SPECIALIST_FANOUT_KIND}' AND id=? AND updated_at=?`).bind(JSON.stringify({...body,owner}),now,owner,id,expectedUpdatedAt).run();
 if(!result.meta.changes)throw new ResearchChildError('The specialist fan-out changed concurrently.',409);
 return {...fanout,updatedAt:now};
}

export async function createSpecialistFanout(owner:string,input:{profileId:string;parentRunId:string;parentFence:number;parentPrivacyRevision?:number;stepId:string;queries:unknown;requestText:string;parentFanoutId?:string;now?:number}):Promise<SpecialistFanout>{
 const profile=SPECIALIST_PROFILES[input.profileId];
 if(!profile)throw new ResearchChildError('Unknown specialist profile.',404);
 validateProfile(profile);
 const now=input.now??Date.now();
 let depth=0;
 if(input.parentFanoutId){
  const parent=await load(owner,input.parentFanoutId);
  if(!parent)throw new ResearchChildError('Unknown parent fan-out.',404);
  if(parent.parentRunId!==input.parentRunId)throw new ResearchChildError('A nested fan-out must stay inside its parent run.',403);
  depth=parent.depth+1;
 }
 if(depth>profile.maxDepth)throw new ResearchChildError(`The ${profile.label} profile allows fan-out depth ${profile.maxDepth}.`,429);
 const queries=[...new Set((Array.isArray(input.queries)?input.queries:[]).map(q=>String(q??'').replace(/\s+/g,' ').trim()).filter(Boolean))];
 if(!queries.length)throw new ResearchChildError('Give the specialist at least one public query.',400);
 if(queries.length>profile.maxChildren)throw new ResearchChildError(`The ${profile.label} profile allows at most ${profile.maxChildren} parallel queries.`,429);
 const perChildMs=Math.min(profile.budgetMs,Math.floor(profile.maxTotalBudgetMs/queries.length));
 const id=`fanout-${input.parentRunId}-${input.stepId}-${profile.id}`.replace(/[^A-Za-z0-9._:-]/g,'_').slice(0,200);
 const existing=await load(owner,id);
 if(existing){if(existing.queries.join('\u0000')!==queries.join('\u0000'))throw new ResearchChildError('This step is already bound to a different specialist fan-out.',409);return existing;}
 // Children first: each one re-applies the public-only, fence and budget rules of the research child contract.
 const children=[];
 for(const [index,query] of queries.entries())children.push(await createResearchChild(owner,{parentRunId:input.parentRunId,parentFence:input.parentFence,parentPrivacyRevision:input.parentPrivacyRevision,stepId:`${input.stepId}:${profile.id}:${index}`,publicQuery:query,requestText:input.requestText,budgetMs:perChildMs,now}));
 const fanout:SpecialistFanout={id,owner,profileId:profile.id,parentRunId:input.parentRunId,parentFence:input.parentFence,parentPrivacyRevision:Number(input.parentPrivacyRevision)||0,stepId:input.stepId,depth,...(input.parentFanoutId?{parentFanoutId:input.parentFanoutId}:{}),childIds:children.map(c=>c.id),queries,status:'queued',budget:{perChildMs,totalMs:perChildMs*queries.length,maxCitations:Math.min(profile.maxCitations,RESEARCH_CHILD_LIMITS.maxCitations*queries.length)},createdAt:now,updatedAt:now};
 try{return await save(fanout,null);}catch{const raced=await load(owner,id);if(raced)return raced;throw new ResearchChildError('The specialist fan-out could not be created.');}
}

export type SpecialistJoin={status:FanoutStatus;evidence:PublicEvidence[];children:Array<{id:string;query:string;status:string;reason?:string}>;partialFailure:boolean;limitations:string[]};

/** Run every child in parallel under the parent probe and join what completed; failures are labelled, never hidden. */
export async function runSpecialistFanout(owner:string,id:string,adapter:ResearchChildAdapter,probe:ParentProbe,options:{signal?:AbortSignal;now?:number;watchMs?:number}={}):Promise<SpecialistJoin>{
 const fanout=await load(owner,id);
 if(!fanout||fanout.owner!==owner)throw new ResearchChildError('Unknown specialist fan-out.',404);
 if(fanout.status==='cancelled')return joinSpecialistFanout(owner,id,probe);
 try{await save({...fanout,status:'running'},fanout.updatedAt);}catch{/* another worker is running it; join below */}
 await Promise.all(fanout.childIds.map(childId=>runResearchChild(owner,childId,adapter,probe,{signal:options.signal,now:options.now,watchMs:options.watchMs}).catch(()=>null)));
 const joined=await joinSpecialistFanout(owner,id,probe);
 const current=await load(owner,id);
 if(current&&current.status!=='cancelled'){try{await save({...current,status:joined.status},current.updatedAt);}catch{/* a concurrent cancel wins */}}
 await emitEvent(owner,{type:'specialist.completed',key:`${id}:${fanout.parentFence}`,note:joined.status});
 return joined;
}

export async function joinSpecialistFanout(owner:string,id:string,probe:ParentProbe):Promise<SpecialistJoin>{
 const fanout=await load(owner,id);
 if(!fanout||fanout.owner!==owner)throw new ResearchChildError('Unknown specialist fan-out.',404);
 const children:SpecialistJoin['children']=[];const evidence:PublicEvidence[]=[];const seen=new Set<string>();let ok=0;
 for(const [index,childId] of fanout.childIds.entries()){
  const child=await getResearchChild(owner,childId);
  const query=fanout.queries[index]??'';
  if(!child){children.push({id:childId,query,status:'missing',reason:'The research child record is gone.'});continue;}
  const joined=await joinResearchChild(owner,childId,probe,{parentRunId:fanout.parentRunId,stepId:`${fanout.stepId}:${fanout.profileId}:${index}`,parentFence:fanout.parentFence});
  if(joined.status==='ok'){ok++;children.push({id:childId,query,status:'done'});for(const item of joined.evidence){if(seen.has(item.url)||evidence.length>=fanout.budget.maxCitations)continue;seen.add(item.url);evidence.push(item);}}
  else children.push({id:childId,query,status:child.status,reason:joined.reason});
 }
 const cancelled=fanout.status==='cancelled'||children.every(c=>c.status==='cancelled');
 const status:FanoutStatus=cancelled?'cancelled':ok===children.length?'complete':ok>0?'partial':'failed';
 const limitations:string[]=[];
 if(status==='partial')limitations.push(`${children.length-ok} of ${children.length} specialist queries did not complete; the evidence below is partial.`);
 if(status==='failed')limitations.push('No specialist query completed; no public evidence was gathered.');
 if(status==='cancelled')limitations.push('The specialist work was cancelled before it could be used.');
 limitations.push('Specialists read public sources only and cannot act, write or submit anything.');
 return {status,evidence,children,partialFailure:status==='partial'||status==='failed',limitations};
}

export async function cancelSpecialistFanout(owner:string,id:string,reason='Cancelled by the parent run.'){
 const fanout=await load(owner,id);
 if(!fanout)return null;
 await Promise.all(fanout.childIds.map(childId=>cancelResearchChild(owner,childId,reason)));
 if(fanout.status==='cancelled')return fanout;
 try{return await save({...fanout,status:'cancelled'},fanout.updatedAt);}catch{return load(owner,id);}
}

export function specialistProfilesData():Data[]{return Object.values(SPECIALIST_PROFILES).map(p=>({id:p.id,label:p.label,purpose:p.purpose,operation:p.operation,maxChildren:p.maxChildren,maxDepth:p.maxDepth,budgetMs:p.budgetMs,maxCitations:p.maxCitations,privacySlice:p.privacySlice,writes:false}));}

/** Specialist children whose private slice names this source; a changed or revoked source cancels them (event consumer). */
export async function cancelChildrenForSource(owner:string,sourceId:string,reason:string){
 const rows=(await db().prepare(`SELECT id FROM records WHERE owner=? AND kind='specialist-child' AND json_extract(data,'$.status') IN ('queued','running') AND EXISTS (SELECT 1 FROM json_each(json_extract(records.data,'$.slice.sourceIds')) WHERE json_each.value=?)`).bind(owner,sourceId).all<{id:string}>()).results||[];
 let n=0;for(const row of rows){const result=await db().prepare(`UPDATE records SET data=json_set(data,'$.status','cancelled','$.detail',?),updated_at=? WHERE owner=? AND kind='specialist-child' AND id=? AND json_extract(data,'$.status') IN ('queued','running')`).bind(reason,Date.now(),owner,row.id).run();n+=result.meta.changes;}
 return n;
}
/** Specialist children bound to an MCP connection that was invalidated or revoked. */
export async function cancelChildrenForConnection(owner:string,connectionId:string,reason:string){
 const result=await db().prepare(`UPDATE records SET data=json_set(data,'$.status','cancelled','$.detail',?),updated_at=? WHERE owner=? AND kind='specialist-child' AND json_extract(data,'$.status') IN ('queued','running') AND json_extract(data,'$.slice.connectionId')=?`).bind(reason,Date.now(),owner,connectionId).run();
 return result.meta.changes;
}
