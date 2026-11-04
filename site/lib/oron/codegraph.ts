import {HttpError, jsonBody} from './auth';
import {db} from './store';

const TTL=25_000;
const MAX_RESULT=24_000;
const slot=(owner:string)=>`codegraph:pending:${owner}`;
type Row={value:string};

/** Code access is explicit and never inferred from ordinary conversation. */
export function codegraphQuestion(message:string):string|null {
 const match=/^\s*\/codegraph(?:\s+([\s\S]*))?\s*$/i.exec(message);
 if(!match)return null;
 const question=(match[1]||'').trim();
 if(!question||question.length>500)throw new HttpError(400,'Use /codegraph followed by a code question of up to 500 characters.');
 return question;
}

/** One owner-scoped indexed slot; deletion fences late companion replies. */
export async function requestCodegraph(owner:string,question:string):Promise<string>{
 const id=crypto.randomUUID(),now=Date.now(),database=db(),key=slot(owner);
 const inserted=await database.prepare("INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE json_extract(keys.value,'$.expiresAt')<=?").bind(key,JSON.stringify({id,question,state:'queued',expiresAt:now+TTL}),now,now).run();
 if(!inserted.meta.changes)throw new HttpError(429,'A CodeGraph request is already pending. Try again shortly.');
 try{
  while(Date.now()<now+TTL){
   const row=await database.prepare('SELECT value FROM keys WHERE key=?').bind(key).first<Row>();
   if(!row)throw new HttpError(409,'The CodeGraph request was cancelled.');
   const data=JSON.parse(row.value);
   if(data.id!==id)throw new HttpError(409,'The CodeGraph request was superseded.');
   if(data.state==='done'){
    if(typeof data.result!=='string'||!data.result.trim()||data.result.length>MAX_RESULT)throw new HttpError(502,'CodeGraph returned an invalid result.');
    return data.result;
   }
   if(data.state==='failed')throw new HttpError(502,'The local CodeGraph query failed. Check the companion process.');
   await new Promise(resolve=>setTimeout(resolve,1000));
  }
  throw new HttpError(503,'The local CodeGraph companion did not respond. Start it and try again.');
 }finally{await database.prepare("DELETE FROM keys WHERE key=? AND json_extract(value,'$.id')=?").bind(key,id).run();}
}

/** Called only behind the existing private Site service-access boundary. */
export async function codegraphService(owner:string,request:Request,operation:string){
 const body=await jsonBody(request),database=db(),now=Date.now(),key=slot(owner);
 if(!body||typeof body!=='object'||Array.isArray(body))throw new HttpError(400,'Provide a valid CodeGraph request.');
 if(operation==='claim'){
  // A read of one indexed key keeps idle polling cheap; the update below is
  // still conditional so two companions cannot claim the same request.
  const current=await database.prepare('SELECT value FROM keys WHERE key=?').bind(key).first<Row>();
  if(!current)return {job:null};
  const pending=JSON.parse(current.value);
  if(pending.state!=='queued'||pending.expiresAt<=now)return {job:null};
  const lease=crypto.randomUUID();
  const row=await database.prepare("UPDATE keys SET value=json_set(value,'$.state','claimed','$.lease',?),updated_at=? WHERE key=? AND json_extract(value,'$.state')='queued' AND json_extract(value,'$.expiresAt')>? RETURNING value").bind(lease,now,key,now).first<Row>();
  if(!row)return {job:null};
  const data=JSON.parse(row.value);
  return {job:{id:data.id,lease,question:data.question}};
 }
 if(operation==='complete'){
  if(typeof body.id!=='string'||typeof body.lease!=='string'||typeof body.ok!=='boolean'||body.ok&&(typeof body.result!=='string'||!body.result.trim()||body.result.length>MAX_RESULT))throw new HttpError(400,'Invalid CodeGraph result.');
  const result=await database.prepare("UPDATE keys SET value=json_set(value,'$.state',?,'$.result',?),updated_at=? WHERE key=? AND json_extract(value,'$.id')=? AND json_extract(value,'$.state')='claimed' AND json_extract(value,'$.lease')=? AND json_extract(value,'$.expiresAt')>?").bind(body.ok?'done':'failed',body.ok?body.result:'',now,key,body.id,body.lease,now).run();
  if(!result.meta.changes)throw new HttpError(409,'CodeGraph request expired or was already completed.');
  return {ok:true};
 }
 throw new HttpError(404,'CodeGraph operation not found.');
}
