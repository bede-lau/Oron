import {readBounded} from './public-page-watch';

const ORIGIN='https://lemmy.world';
const COMMUNITY=/^[a-z0-9][a-z0-9_-]{0,39}$/u;
const REQUEST_TIMEOUT_MS=10_000;
const TOTAL_TIMEOUT_MS=18_000;
const BODY_LIMIT=750_000;

export type StudentLemmyBinding={id:number;title:string};
export type StudentLemmyPost={kind:'LemmyPost';id:string;url:string;title:string;published:number};

export function studentLemmyUrl(input:unknown):string|null{
 if(typeof input!=='string'||input.length>300)return null;
 const raw=input.trim();
 if(!/^https:\/\/lemmy\.world\//u.test(raw))return null;
 try{
  const url=new URL(raw),match=/^\/c\/([a-z0-9][a-z0-9_-]{0,39})\/?$/u.exec(url.pathname);
  if(url.protocol!=='https:'||url.origin!==ORIGIN||url.username||url.password||url.port||url.search||url.hash||!match||!COMMUNITY.test(match[1]))return null;
  return `${ORIGIN}/c/${match[1]}`;
 }catch{return null;}
}

function cleanTitle(value:unknown):string{
 if(typeof value!=='string')return '';
 return value.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,240);
}
function positiveId(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>0;}
function publicLocalCommunity(value:unknown,expectedName:string,expectedId?:number):StudentLemmyBinding{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Lemmy returned an invalid community.');
 const row=value as Record<string,unknown>;
 if(!positiveId(row.id)||row.name!==expectedName||expectedId!==undefined&&row.id!==expectedId
  ||row.actor_id!==`${ORIGIN}/c/${expectedName}`||row.local!==true||row.visibility!=='Public'
  ||row.deleted!==false||row.removed!==false||row.hidden!==false||row.nsfw!==false)
  throw new Error('The exact Lemmy.World public community could not be verified.');
 const title=cleanTitle(row.title).slice(0,140).trimEnd();
 if(!title)throw new Error('Lemmy returned an incomplete community title.');
 return {id:row.id,title};
}

async function readJson(fetcher:typeof fetch,url:URL,deadline:number):Promise<unknown>{
 if(url.origin!==ORIGIN||url.protocol!=='https:'||url.username||url.password||url.port||url.hash)throw new Error('The Lemmy request is outside the approved source.');
 const remaining=deadline-Date.now();
 if(remaining<=0)throw new Error('The Lemmy read exceeded its time limit.');
 const response=await fetcher(url.href,{method:'GET',redirect:'manual',credentials:'omit',headers:{Accept:'application/json'},signal:AbortSignal.timeout(Math.min(REQUEST_TIMEOUT_MS,remaining))});
 if(response.status>=300&&response.status<400){await response.body?.cancel().catch(()=>undefined);throw new Error('Lemmy.World returned a redirect.');}
 if(!response.ok||response.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json'){
  await response.body?.cancel().catch(()=>undefined);
  throw new Error(`Lemmy.World could not read this public community (HTTP ${response.status}).`);
 }
 let text:string;
 try{text=await readBounded(response,BODY_LIMIT);}catch{throw new Error('The Lemmy response exceeded its size limit.');}
 try{return JSON.parse(text) as unknown;}catch{throw new Error('Lemmy.World returned invalid JSON.');}
}

async function resolveCommunity(name:string,fetcher:typeof fetch,deadline:number,expectedId?:number):Promise<StudentLemmyBinding>{
 const url=new URL('/api/v3/community',ORIGIN);url.searchParams.set('name',name);
 const body=await readJson(fetcher,url,deadline) as Record<string,unknown>;
 const view=body&&typeof body==='object'&&!Array.isArray(body)?body.community_view:null;
 const community=view&&typeof view==='object'&&!Array.isArray(view)?(view as Record<string,unknown>).community:null;
 return publicLocalCommunity(community,name,expectedId);
}

/** Resolve one exact local public Lemmy.World community; no instance discovery or federation. */
export async function verifyStudentLemmy(input:unknown,fetcher:typeof fetch=fetch):Promise<StudentLemmyBinding>{
 const url=studentLemmyUrl(input);if(!url)throw new Error('Choose one exact Lemmy.World community page.');
 const name=new URL(url).pathname.slice('/c/'.length),deadline=Date.now()+TOTAL_TIMEOUT_MS;
 return resolveCommunity(name,fetcher,deadline);
}

/** Observe public local posts within the 20 newest results for the verified community. */
export async function observeStudentLemmy(binding:StudentLemmyBinding,sourceUrl:string,raw:string|null,fetcher:typeof fetch=fetch,now=Date.now()):Promise<{baseline:string;changes:StudentLemmyPost[];latest:StudentLemmyPost[];checkedAt:number}>{
 if(!binding||!positiveId(binding.id)||typeof binding.title!=='string'||!cleanTitle(binding.title)||cleanTitle(binding.title).length>140)throw new Error('The saved Lemmy community identity is invalid.');
 const canonical=studentLemmyUrl(sourceUrl);
 if(!canonical||canonical!==sourceUrl)throw new Error('The saved Lemmy community address is invalid.');
 const name=new URL(canonical).pathname.slice('/c/'.length);
 const deadline=Date.now()+TOTAL_TIMEOUT_MS;
 const fresh=await resolveCommunity(name,fetcher,deadline,binding.id);
 if(fresh.title!==cleanTitle(binding.title))throw new Error('The Lemmy community title changed. Review the source again.');
 const postsUrl=new URL('/api/v3/post/list',ORIGIN);
 postsUrl.searchParams.set('community_id',String(binding.id));postsUrl.searchParams.set('type_','Local');postsUrl.searchParams.set('sort','New');postsUrl.searchParams.set('limit','20');
 const body=await readJson(fetcher,postsUrl,deadline) as Record<string,unknown>;
 if(!body||typeof body!=='object'||!Array.isArray(body.posts)||body.posts.length>20)throw new Error('Lemmy returned an incomplete post list.');
 const checkedAt=now,postSeen=new Set<number>(),posts:StudentLemmyPost[]=[];
 for(const entry of body.posts){
  if(!entry||typeof entry!=='object'||Array.isArray(entry))throw new Error('Lemmy returned an invalid post row.');
  const row=entry as Record<string,unknown>,post=row.post,community=row.community;
  if(!post||typeof post!=='object'||Array.isArray(post)||!community||typeof community!=='object'||Array.isArray(community))throw new Error('Lemmy returned an incomplete post row.');
  const value=post as Record<string,unknown>,postCommunity=community as Record<string,unknown>;
  if(postCommunity.id!==binding.id||postCommunity.name!==name
   ||postCommunity.actor_id!==`${ORIGIN}/c/${postCommunity.name}`||postCommunity.local!==true||postCommunity.visibility!=='Public'
   ||postCommunity.deleted!==false||postCommunity.removed!==false||postCommunity.hidden!==false||postCommunity.nsfw!==false)
   throw new Error('Lemmy returned a post from a different or non-public community.');
  if(value.community_id!==binding.id)throw new Error('Lemmy returned a post outside the selected community.');
  if(value.local!==true&&value.local!==false)throw new Error('Lemmy returned an unverified post locality state.');
  if(value.local===false)continue;
  if(value.deleted===true||value.removed===true||value.nsfw===true)continue;
  if(value.deleted!==false||value.removed!==false||value.nsfw!==false)throw new Error('Lemmy returned an unverified post visibility state.');
  if(!positiveId(value.id)||postSeen.has(value.id))throw new Error('Lemmy returned a duplicate or invalid post identity.');
  const title=cleanTitle(value.name),published=typeof value.published==='string'?Date.parse(value.published):NaN;
  if(!title||!Number.isFinite(published)||published>checkedAt)throw new Error('Lemmy returned an incomplete post title or publication date.');
  postSeen.add(value.id);
  posts.push({kind:'LemmyPost',id:String(value.id),url:`${ORIGIN}/post/${value.id}`,title,published});
 }
 const previous:{asOf:number;seen:string[]}=raw?JSON.parse(raw):{asOf:checkedAt,seen:[]};
 if(!Number.isFinite(previous.asOf)||!Array.isArray(previous.seen)||previous.seen.length>200||previous.seen.some(id=>typeof id!=='string'||!/^\d{1,16}$/u.test(id)))throw new Error('The saved Lemmy baseline is invalid.');
 const seen=new Set(previous.seen),changes:StudentLemmyPost[]=[];
 for(const post of posts)if(raw&&!seen.has(post.id)&&post.published>previous.asOf)changes.push(post);
 for(const post of posts){seen.delete(post.id);seen.add(post.id);}
 return {baseline:JSON.stringify({asOf:Math.max(checkedAt,previous.asOf),seen:[...seen].slice(-200)}),changes,latest:posts,checkedAt};
}
