import {db,get,keyGet,runtime,seal,unseal} from './store';
import {isOverloadError} from './d1-errors';
import {studentWatchActors,studentWorkspaceScope} from './student-workspace';
import type {PublisherFeedItem,PublisherFeedSnapshot} from './publisher-feed';
import {isYouTubeFeedId,youtubeChannelUrl,type YouTubeFeedId} from './youtube-uploads';
import {parseYouTubeWebSub,verifyYouTubeWebSubSignature,youtubeWebSubTopic} from './youtube-websub-protocol';

export type YouTubePushReference={
 scope:string;
 watchId:string;
 kind:'watch'|'student-public-page-watch';
};
type Intent='subscribe'|'unsubscribe';
type PushEntry={receivedAt:number;item:PublisherFeedItem};
type Lease={
 callback:string;
 secret:string;
 references:YouTubePushReference[];
 activeSince:number|null;
 expiresAt:number;
 renewAt:number;
 nextMaintenanceAt:number;
 attempt?:{mode:Intent;until:number};
 receipt?:{mode:Intent;hash:string;until:number};
 lastFailure?:'hub_unavailable'|'hub_denied';
 inbox:PushEntry[];
};
type SavedLease={data:Lease;raw:string};

const scope='internal:youtube-websub';
const kind='youtube-websub-lease';
const hub='https://pubsubhubbub.appspot.com/';
const second=1000,minute=60*second,day=1440*minute;
const handshakeTime=minute,recheckTime=15*minute,maxLease=7*day,retention=8*day;
const maxEntries=100,maxReferences=32,maxChannels=60,maxBody=128*1024;
const retryText='YouTube has not verified this channel’s push subscription yet.';
export const youtubePushCoverage='Public videos received through YouTube push after this watch starts or resumes. YouTube can delay or miss updates.';

export class YouTubePushUnavailable extends Error {
 readonly retryAt:number;
 constructor(retryAt:number,message=retryText){
  super(message);this.name='YouTubePushUnavailable';this.retryAt=retryAt;
 }
}
function leaseId(feed:YouTubeFeedId){return 'youtube-websub:'+feed.slice(8);}
function token(){return Array.from(crypto.getRandomValues(new Uint8Array(24)),byte=>byte.toString(16).padStart(2,'0')).join('');}
function callbackOrigin(){
 const raw=runtime().SITE_ORIGIN;
 if(!raw)return null;
 try{
  const url=new URL(raw);
  return url.protocol==='https:'&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash?url.origin:null;
 }catch{return null;}
}
function callbackUrl(origin:string,feed:YouTubeFeedId,callback:string){
 return origin+'/api/youtube/websub/'+feed.slice(8)+'/'+callback;
}
async function load(feed:YouTubeFeedId):Promise<SavedLease|null>{
 const row=await db().prepare('SELECT data FROM records WHERE owner=? AND kind=? AND id=?')
 .bind(scope,kind,leaseId(feed)).first<{data:string}>();
 return row?{data:JSON.parse(row.data) as Lease,raw:row.data}:null;
}
async function save(feed:YouTubeFeedId,before:SavedLease|null,data:Lease,now:number){
 const serialized=JSON.stringify(data);
 const query=before?db().prepare('UPDATE records SET data=?,updated_at=? WHERE id=? AND owner=? AND kind=? AND data=?')
  .bind(serialized,now,leaseId(feed),scope,kind,before.raw)
 :db().prepare('INSERT OR IGNORE INTO records (id,owner,kind,data,created_at,updated_at) SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM records WHERE owner=? AND kind=?)<?')
  .bind(leaseId(feed),scope,kind,serialized,now,now,scope,kind,maxChannels);
 return Number((await query.run()).meta.changes)===1;
}
function sameReference(a:YouTubePushReference,b:YouTubePushReference){
 return a.scope===b.scope&&a.watchId===b.watchId&&a.kind===b.kind;
}
async function liveReference(ref:YouTubePushReference,owner:string,feed:YouTubeFeedId,now:number,studentScopes?:Set<string>){
 if(ref.kind==='watch'&&ref.scope!==owner || ref.kind==='student-public-page-watch'&&(!ref.scope.startsWith('student-journal:')||studentScopes&&!studentScopes.has(ref.scope)))return false;
 const row=await get(ref.scope,ref.kind,ref.watchId);
 if(!row||row.status!=='active'||typeof row.endAt==='number'&&row.endAt<=now)return false;
 if(ref.kind==='watch'){
  if(row.condition!=='publisher_feed'||row.feedId!==feed||typeof row.sourceId!=='string')return false;
  const source=await get(owner,'source',row.sourceId);
  return !!source&&source.feedId===feed&&source.provider==='publisher-feed'&&source.status!=='revoked'&&source.accessStatus!=='revoked'
   &&source.youtubeApiOnly!==true&&(source.youtubeMode==='push'||!runtime().YOUTUBE_DATA_API_KEY);
 }
 const access=await keyGet('student-workspace-access:'+ref.scope);
 return access===(row.generation??null)&&!access?.startsWith('revoked:');
}

async function subscribedStudentScopes(owner:string){
 const actors=await studentWatchActors(owner);
 return new Set(await Promise.all(actors.map(actor=>studentWorkspaceScope(owner,actor))));
}
async function anyActiveReference(references:YouTubePushReference[],feed:YouTubeFeedId,now:number){
 const owner=await keyGet('owner');
 if(!owner)return false;
 const students=references.some(ref=>ref.kind==='student-public-page-watch')?await subscribedStudentScopes(owner):undefined;
 for(const ref of references)if(await liveReference(ref,owner,feed,now,students))return true;
 return false;
}

async function register(feed:YouTubeFeedId,ref:YouTubePushReference,now:number){
 const owner=await keyGet('owner');
 if(!owner||!await liveReference(ref,owner,feed,now))throw new YouTubePushUnavailable(now+recheckTime,'This YouTube watch is no longer active.');
 for(let attempt=0;attempt<3;attempt++){
  const current=await load(feed);
  if(current?.data.references.some(item=>sameReference(item,ref)))return current;
  if(current&&current.data.references.length>=maxReferences)break;
  const next:Lease=current?{...current.data,references:[...current.data.references,ref],nextMaintenanceAt:Math.min(now,current.data.nextMaintenanceAt)}:
   {callback:token(),secret:await seal(token(),leaseId(feed)),references:[ref],activeSince:null,expiresAt:0,renewAt:0,nextMaintenanceAt:now,inbox:[]};
  if(await save(feed,current,next,now))return {data:next,raw:JSON.stringify(next)};
 }
 throw new YouTubePushUnavailable(now+recheckTime,'YouTube push is at its current subscription capacity. Oron will retry.');
}

function verified(data:Lease,now:number){
 return data.activeSince!==null&&data.expiresAt>now&&data.attempt?.mode!=='unsubscribe';
}

async function sendIntent(feed:YouTubeFeedId,current:SavedLease,mode:Intent,now:number,origin:string,fetcher:typeof fetch){
 const data=current.data;
 if(data.attempt&&data.attempt.until>now)return;
 const next:Lease={...data,attempt:{mode,until:now+handshakeTime},nextMaintenanceAt:now+handshakeTime};
 if(!await save(feed,current,next,now))return;
 try{
  const payload=new URLSearchParams({'hub.mode':mode,'hub.topic':youtubeWebSubTopic(feed),'hub.callback':callbackUrl(origin,feed,data.callback)});
  if(mode==='subscribe'){
   payload.set('hub.lease_seconds',String(maxLease/second));
   payload.set('hub.secret',await unseal(data.secret,leaseId(feed)));
  }
  const response=await fetcher(hub,{method:'POST',body:payload,redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(3500)});
  await response.body?.cancel();
  if(response.status===202||response.status===204)return;
 }catch(error){
  if(isOverloadError(error))throw error;
  // A failed submission is retried from the durable lease.
 }
 const latest=await load(feed);
 if(latest?.data.attempt?.mode===mode&&latest.data.attempt.until===next.attempt?.until){
  await save(feed,latest,{...latest.data,attempt:undefined,lastFailure:'hub_unavailable',nextMaintenanceAt:now+recheckTime},now);
 }
}

/** Read the common publisher snapshot from a verified local push mailbox. */
export async function readYouTubePushUploads(feed:YouTubeFeedId,now=Date.now(),notBefore=0,reference?:YouTubePushReference,fetcher:typeof fetch=fetch):Promise<PublisherFeedSnapshot>{
 if(!isYouTubeFeedId(feed))throw new TypeError('Choose one exact public YouTube channel.');
 const origin=callbackOrigin();
 if(!origin||!runtime().TOKEN_ENCRYPTION_KEY)throw new YouTubePushUnavailable(now+recheckTime,'The Site callback must be configured for YouTube push.');
 let saved=reference?await register(feed,reference,now):await load(feed);
 if(reference&&saved&&!verified(saved.data,now)&&saved.data.nextMaintenanceAt<=now){
  await sendIntent(feed,saved,'subscribe',now,origin,fetcher);
  saved=await load(feed);
 }
 if(!saved||!verified(saved.data,now)){
  const reason=saved?.data.lastFailure==='hub_denied'?'YouTube’s hub could not verify this channel subscription.':
   saved?.data.lastFailure==='hub_unavailable'?'YouTube’s subscription hub is unavailable. Oron will retry.':retryText;
  throw new YouTubePushUnavailable(Math.max(now+handshakeTime,saved?.data.nextMaintenanceAt??0),reason);
 }
 const floor=Math.max(notBefore,saved.data.activeSince??now,now-retention);
 const items=saved.data.inbox.filter(entry=>entry.receivedAt>floor&&entry.receivedAt<=now&&Date.parse(entry.item.publishedAt??'')>floor).map(entry=>entry.item);
 return {feedId:feed,feedTitle:'YouTube uploads · '+feed.slice(8),feedUrl:youtubeChannelUrl(feed),checkedAt:now,items,coverage:youtubePushCoverage};
}

export async function maintainYouTubePush(owner:string,now=Date.now(),fetcher:typeof fetch=fetch){
 const origin=callbackOrigin();
 if(!origin||!runtime().TOKEN_ENCRYPTION_KEY)return {processed:0};
 const due=await db().prepare("SELECT id FROM records WHERE owner=? AND kind=? AND json_extract(data,'$.nextMaintenanceAt')<=? ORDER BY json_extract(data,'$.nextMaintenanceAt'),id LIMIT 1")
 .bind(scope,kind,now).first<{id:string}>();
 if(!due)return {processed:0};
 const feed='youtube:'+due.id.slice('youtube-websub:'.length);
 if(!isYouTubeFeedId(feed))return {processed:0};
 const current=await load(feed);
 if(!current||current.data.nextMaintenanceAt>now)return {processed:0};
 const data=current.data;
 const students=await subscribedStudentScopes(owner);
 const stillLive=await Promise.all(data.references.map(ref=>liveReference(ref,owner,feed,now,students)));
 const references=data.references.filter((_ref,index)=>stillLive[index]);
 if(!references.length&&data.expiresAt<=now&&(!data.attempt||data.attempt.until<=now)){
  await db().prepare('DELETE FROM records WHERE id=? AND owner=? AND kind=? AND data=?').bind(leaseId(feed),scope,kind,current.raw).run();
  return {processed:1};
 }
 let saved=current;
 const inbox=data.inbox.filter(entry=>entry.receivedAt>now-retention);
 if(references.length!==data.references.length||inbox.length!==data.inbox.length){
  const next={...data,references,inbox};
  if(!await save(feed,current,next,now))return {processed:0};
  saved={data:next,raw:JSON.stringify(next)};
 }
 if(!references.length||!verified(saved.data,now)||saved.data.renewAt<=now){
  await sendIntent(feed,saved,references.length?'subscribe':'unsubscribe',now,origin,fetcher);
 }else{
  await save(feed,saved,{...saved.data,nextMaintenanceAt:Math.min(saved.data.renewAt,now+recheckTime)},now);
 }
 return {processed:1};
}

function response(status:number,body?:string){
 return new Response(body??null,{status,headers:{'Cache-Control':'no-store','Content-Type':'text/plain; charset=utf-8','X-Content-Type-Options':'nosniff'}});
}
async function digest(text:string){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
 return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
}
async function verifyIntent(request:Request,feed:YouTubeFeedId,current:SavedLease,now:number){
 const params=new URL(request.url).searchParams;
 const single=(key:string)=>params.getAll(key).length===1?params.get(key):null;
 const mode=single('hub.mode'),topic=single('hub.topic'),challenge=single('hub.challenge');
 const data=current.data;
 if(topic!==youtubeWebSubTopic(feed))return response(404);
 if(mode==='denied'&&data.attempt?.mode==='subscribe'&&data.attempt.until>now){
  return await save(feed,current,{...data,attempt:undefined,lastFailure:'hub_denied',nextMaintenanceAt:now+recheckTime},now)?response(204):response(503);
 }
 if(!challenge||challenge.length>256||!/^[\x21-\x7e]+$/.test(challenge)||(mode!=='subscribe'&&mode!=='unsubscribe'))return response(404);
 const hash=await digest(challenge);
 if(data.receipt?.mode===mode&&data.receipt.hash===hash&&data.receipt.until>now)return response(200,challenge);
 if(data.attempt?.mode!==mode||data.attempt.until<=now||mode==='subscribe'&&!await anyActiveReference(data.references,feed,now))return response(404);
 const lease=single('hub.lease_seconds');
 if(mode==='subscribe'&&(!lease||!/^\d{1,8}$/.test(lease)||Number(lease)<2))return response(404);
 const duration=mode==='subscribe'?Math.min(Number(lease)*second,maxLease):0;
 const nextExpiry=now+duration,renewAt=nextExpiry-Math.min(60*minute,Math.floor(duration/2));
 const continuity=mode==='subscribe'&&data.expiresAt>now&&data.activeSince!==null;
 const next:Lease={...data,activeSince:mode==='subscribe'?(continuity?data.activeSince:now):null,
  inbox:continuity?data.inbox:[],attempt:undefined,lastFailure:undefined,receipt:{mode,hash,until:now+handshakeTime},
  expiresAt:mode==='subscribe'?nextExpiry:0,renewAt:mode==='subscribe'?renewAt:0,
  nextMaintenanceAt:mode==='subscribe'?Math.min(renewAt,now+recheckTime):now+handshakeTime};
 if(!await save(feed,current,next,now))return response(503);
 return response(200,challenge);
}
async function readBody(request:Request):Promise<Uint8Array|null>{
 if(!request.body||Number(request.headers.get('content-length'))>maxBody)return null;
 const reader=request.body.getReader();
 const parts:Uint8Array[]=[];
 let length=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   length+=value.byteLength;
   if(length>maxBody){await reader.cancel();return null;}
   parts.push(value);
  }
 }finally{reader.releaseLock();}
 const bytes=new Uint8Array(length);
 let offset=0;
 for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
 return bytes;
}

export async function youtubeWebSubCallback(request:Request,channel:string,callback:string,now=Date.now()){
 const feed='youtube:'+channel;
 if(!callbackOrigin()||!isYouTubeFeedId(feed)||!/^[a-f0-9]{48}$/.test(callback))return response(404);
 const current=await load(feed);
 if(!current||current.data.callback!==callback)return response(404);
 if(request.method==='GET')return verifyIntent(request,feed,current,now);
 if(request.method!=='POST'||!verified(current.data,now)||!current.data.references.length)return response(404);
 const signature=request.headers.get('x-hub-signature');
 if(!signature||!/^sha1=[a-f0-9]{40}$/i.test(signature))return response(404);
 if(!/^(?:application\/(?:atom\+xml|xml)|text\/xml)(?:\s*;|$)/i.test(request.headers.get('content-type')??''))return response(415);
 const body=await readBody(request);
 if(!body?.length)return response(413);
 let items:PublisherFeedItem[];
 try{
  // The hub acknowledges invalid signatures without queueing or retrying the body.
  if(!await verifyYouTubeWebSubSignature(body,signature,await unseal(current.data.secret,leaseId(feed))))return response(204);
  items=await parseYouTubeWebSub(body,feed,now);
 }catch{return response(400);}
 for(let attempt=0;attempt<3;attempt++){
  const latest=attempt===0?current:await load(feed);
  if(!latest||latest.data.callback!==callback||latest.data.secret!==current.data.secret||!verified(latest.data,now))return response(404);
  if(!await anyActiveReference(latest.data.references,feed,now))return response(204);
  const activeSince=latest.data.activeSince??now;
  const existing=latest.data.inbox.filter(entry=>entry.receivedAt>now-retention);
  const seen=new Set(existing.map(entry=>entry.item.id));
  const added=items.filter(item=>Date.parse(item.publishedAt??'')>activeSince&&!seen.has(item.id)).map(item=>({item,receivedAt:now}));
  if(!added.length)return response(204);
  const inbox=[...existing,...added].slice(-maxEntries);
  if(await save(feed,latest,{...latest.data,inbox},now))return response(204);
 }
 return response(503);
}
