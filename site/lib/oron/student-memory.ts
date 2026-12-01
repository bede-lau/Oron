import {HttpError} from './auth';
import {containsCredential} from './credential-guard';
import {db,get,list,seal,unseal,type RecordItem} from './store';
import {studentGrantCurrent,studentMutationGuard,type StudentGrant} from './student-workspace';

const KIND='student-text-memory',REVIEW='student-text-memory-review',LIMIT=64;
type Destination=ReturnType<typeof studentMutationGuard>;
type Audit={action:'save'|'forget';title:string;text:string;target:string;version:string|null;expires:number;generation:string|null;channel:string;observed:number};
type ReviewView=Pick<Audit,'title'|'text'|'action'|'expires'>&{id:string;nonce:string};
export type StudentMemory={id:string;version:string;title:string;text:string;updatedAt:number;source:'You'};
const aad=(g:StudentGrant,purpose:string,id:string)=>JSON.stringify([g.scope,'student-memory',purpose,id]);
const reviewId=(g:StudentGrant,channel:string)=>g.scope+':memory-review:'+channel;
const stateConflict=()=>new HttpError(409,'This memory or review changed. Open the current version in your workspace.');
const clean=(v:unknown,max:number,label:string)=>{
 if(typeof v!=='string'||!v.trim()||v.trim().length>max)throw new HttpError(400,'Enter '+label+' of at most '+max+' characters.');
 const s=v.trim();if(containsCredential(s))throw new HttpError(400,'Remove credentials before saving a memory.');
 return s;
};
function fold(t:string){return t.normalize('NFKD').replace(/\p{M}/gu,'').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();}
async function unpack(g:StudentGrant,row:RecordItem):Promise<StudentMemory>{
 const v=JSON.parse(await unseal(String(row.sealed),aad(g,'memory',row.id))) as {title:string;text:string};
 return {...v,id:row.id,version:String(row.version),updatedAt:row.updatedAt,source:'You'};
}
export async function studentMemoryRecall(g:StudentGrant,query='',limit=LIMIT){
 if(!await studentGrantCurrent(g))throw new HttpError(404,'Student memory is unavailable.');
 if(typeof query!=='string'||query.length>240)throw new HttpError(400,'Use at most 240 characters to recall a memory.');
 const terms=fold(query).split(' ').filter(Boolean);
 const memories=await Promise.all((await list(g.scope,KIND,LIMIT)).map(row=>unpack(g,row)));
 const result=memories.map(m=>{const title=' '+fold(m.title)+' ',body=' '+fold(m.text)+' ';return {m,score:terms.reduce((n,w)=>n+(title.includes(' '+w+' ')?3:0)+(body.includes(' '+w+' ')?1:0),0),complete:terms.every(w=>title.includes(' '+w+' ')||body.includes(' '+w+' '))};})
  .filter(x=>x.complete).sort((a,b)=>b.score-a.score||b.m.updatedAt-a.m.updatedAt||a.m.id.localeCompare(b.m.id)).slice(0,Math.min(limit,LIMIT)).map(x=>x.m);
 if(!await studentGrantCurrent(g))throw new HttpError(404,'Student memory is unavailable.');
 return result;
}
type MemoryPin={id:string;version:string};
function memoryPins(input:unknown):MemoryPin[]{
 if(!Array.isArray(input)||input.length<1||input.length>10)throw new HttpError(400,'Choose between 1 and 10 memories.');
 const pins:MemoryPin[]=[];
 for(const value of input){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='id,version'||typeof value.id!=='string'||typeof value.version!=='string'||!value.id||!value.version||value.id.length>128||value.version.length>128||pins.some(p=>p.id===value.id))throw new HttpError(400,'Choose distinct memory versions.');
  pins.push({id:value.id,version:value.version});
 }
 return pins;
}
async function assertCurrentMemoryPins(g:StudentGrant,pins:MemoryPin[]){
 const guard=studentMutationGuard(g);
 const clauses=pins.map(()=>" AND EXISTS(SELECT 1 FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=?)").join('');
 const valid=await db().prepare('SELECT 1 AS current WHERE 1=1'+clauses+guard.sql).bind(...pins.flatMap(p=>[g.scope,KIND,p.id,p.version]),...guard.bindings).first<{current:number}>();
 if(!valid)throw stateConflict();
}
export async function studentMemoryCheckRecap(g:StudentGrant,input:unknown){
 const pins=memoryPins(input);
 await assertCurrentMemoryPins(g,pins);
 return {current:true as const};
}
// A recap is an ephemeral rendering of explicitly selected, exact user observations.
export async function studentMemoryRecap(g:StudentGrant,input:unknown){
 const pins=memoryPins(input);
 if(!await studentGrantCurrent(g))throw stateConflict();
 const rows=await Promise.all(pins.map(p=>get(g.scope,KIND,p.id)));
 if(rows.some((row,i)=>!row||row.version!==pins[i].version))throw stateConflict();
 const memories=await Promise.all(rows.map(row=>unpack(g,row!)));
 // One database statement establishes a common final validation point for all
 // selected revisions and the access generation after decryption completes.
 await assertCurrentMemoryPins(g,pins);
 return {draft:memories.map(m=>m.title+'\n'+m.text).join('\n\n'),sources:memories.map(({id,version,title,updatedAt,source})=>({id,version,title,updatedAt,source}))};
}
export async function reviewStudentMemory(g:StudentGrant,input:{action:'save'|'forget';title?:unknown;text?:unknown;id?:unknown;version?:unknown},channel='web',extra?:Destination,now=Date.now()):Promise<ReviewView>{
 const guard=studentMutationGuard(g),id=reviewId(g,channel),nonce=crypto.randomUUID();
 const existing=typeof input.id==='string'?await get(g.scope,KIND,input.id):null;
 if(input.id!==undefined&&(!existing||existing.version!==input.version))throw stateConflict();
 if(input.action==='forget'&&!existing)throw stateConflict();
 const old=existing?await unpack(g,existing):null;
 const title=input.action==='forget'?old!.title:clean(input.title,120,'a title');
 const text=input.action==='forget'?old!.text:clean(input.text,1000,'a note');
 const target=existing?.id??crypto.randomUUID();
 const review:Audit={action:input.action,title,text,target,version:old?.version??null,expires:now+10*60_000,generation:g.generation,channel,observed:now};
 const sealed=await seal(JSON.stringify(review),aad(g,'review',id));
 const current=existing?" AND EXISTS(SELECT 1 FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=?)":"";
 const record=JSON.stringify({nonce,sealed,target,expires:review.expires});
 const wrote=await db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE 1=1${current}${guard.sql}${extra?.sql??''} ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at WHERE records.owner=excluded.owner AND records.kind=excluded.kind`)
  .bind(id,g.scope,REVIEW,record,now,now,...(existing?[g.scope,KIND,target,existing.version]:[]),...guard.bindings,...(extra?.bindings??[])).run();
 if(!wrote.meta.changes)throw stateConflict();
 return {id,nonce,title,text,action:review.action,expires:review.expires};
}
export async function resolveStudentMemory(g:StudentGrant,nonce:unknown,confirm:boolean,channel='web',extra?:Destination,now=Date.now()){
 const id=reviewId(g,channel),row=await get(g.scope,REVIEW,id),guard=studentMutationGuard(g);
 if(!row||typeof nonce!=='string'||row.nonce!==nonce)throw stateConflict();
 const exact=" AND EXISTS(SELECT 1 FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.nonce')=?)"+guard.sql+(extra?.sql??'');
 const pins=[g.scope,REVIEW,id,nonce,...guard.bindings,...(extra?.bindings??[])];
 const clear=db().prepare('DELETE FROM records WHERE owner=? AND kind=? AND id=?'+exact).bind(g.scope,REVIEW,id,...pins);
 if(!confirm){const r=await clear.run();if(!r.meta.changes)throw stateConflict();return {status:'cancelled' as const};}
 const v=JSON.parse(await unseal(row.sealed,aad(g,'review',id))) as Audit;
 if(v.expires<=now||v.channel!==channel||v.generation!==g.generation)throw stateConflict();
 const pk=v.target,version=crypto.randomUUID();
 if(v.action==='forget'){
  // Keep only the content-free primary-key marker; a late create/review cannot resurrect it.
  const erase=db().prepare("UPDATE records SET kind='student-text-memory-forgotten',data='{}',updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=?"+exact).bind(now,g.scope,KIND,pk,v.version,...pins);
  const derived=db().prepare("DELETE FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.target')=? AND EXISTS(SELECT 1 FROM records WHERE id=? AND owner=? AND kind='student-text-memory-forgotten')").bind(g.scope,REVIEW,pk,pk,g.scope);
  const written=await db().batch([erase,derived]);if(!written[0].meta.changes)throw stateConflict();
  return {status:'forgotten' as const};
 }
 const data=JSON.stringify({version,sealed:await seal(JSON.stringify({title:v.title,text:v.text}),aad(g,'memory',pk))});
 const write=v.version===null?
  db().prepare('INSERT OR IGNORE INTO records(id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM records WHERE owner=? AND kind=?)<?'+exact).bind(pk,g.scope,KIND,data,now,now,g.scope,KIND,LIMIT,...pins):
  db().prepare("UPDATE records SET data=?,updated_at=? WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=?"+exact).bind(data,now,g.scope,KIND,pk,v.version,...pins);
 const discardOldReviews=db().prepare("DELETE FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.target')=? AND EXISTS(SELECT 1 FROM records WHERE owner=? AND kind=? AND id=? AND json_extract(data,'$.version')=?)").bind(g.scope,REVIEW,pk,g.scope,KIND,pk,version);
 const result=await db().batch([write,clear,discardOldReviews]);if(!result[0].meta.changes)throw stateConflict();
 return {status:'saved' as const,id:pk};
}
export async function studentMemoryReviewNonce(g:StudentGrant,channel:string){
 return (await get(g.scope,REVIEW,reviewId(g,channel)))?.nonce as string|undefined;
}
export async function purgeStudentMemoryReviews(now=Date.now()){
 return db().prepare("DELETE FROM records WHERE kind=? AND json_extract(data,'$.expires')<=?").bind(REVIEW,now).run();
}
