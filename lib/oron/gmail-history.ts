import {HttpError} from './auth';
import {googleToken} from './google';
import {isSourceEligible,knowledgeQueryTerms} from './knowledge';
import {GoogleClient,ProviderApiError,type SourceDocument} from './providers';
import {get,runtime,settings,type Data,type RecordItem} from './store';
import type {GoogleConnectionGuard} from './conversations';

const MAX_QUERIES=2;
const MAX_MESSAGES=8;
const MAX_DOCUMENT_CHARS=12_000;
const MAX_TOTAL_CHARS=48_000;
const SEARCH_TIMEOUT_MS=25_000;

export type GmailHistoryDocument={
 id:string;
 title:string;
 url:string;
 content:string;
 sourceId:string;
 updatedAt?:string;
 capturedAt:string;
 partial:boolean;
};

type Anchor={sourceId:string;revision:string|number;connectionFingerprint:string};
export type GmailHistorySearch={
 status:'searched'|'unavailable'|'skipped';
 documents:GmailHistoryDocument[];
 query?:string;
 coverage:string;
 sourceId?:string;
 anchor?:Anchor;
};

export type GmailHistoryOptions={
 /** An explicit saved-source scope is intentionally capture-only. */
 sourceIds?:string[];
 /** Test and internal escape hatch for a previously validated Gmail query. */
 query?:string;
 planner?:(question:string)=>Promise<string[]>;
 getToken?:(owner:string)=>Promise<string>;
 createClient?:(token:string,timeoutMs:number)=>Pick<GoogleClient,'listGmail'>;
 now?:()=>number;
};
const connectionGuards=new WeakMap<GmailHistorySearch,GoogleConnectionGuard>();

function clean(value:string,limit:number){
 const normalized=value.replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g,'').trim();
 return normalized.length>limit?normalized.slice(0,limit):normalized;
}

function greetingOnly(question:string){
 return /^(?:hi|hello|hey|thanks|thank you|ok|okay|yo)[!,.\s]*$/i.test(question.trim());
}

function asksOnlyForAnotherSource(question:string){
 const lower=question.toLowerCase();
 const other=/\b(?:notion|google drive|drive|obsidian|calendar)\b/.test(lower);
 const email=/\b(?:gmail|e-?mail|inbox|mailbox|mail history|emails?)\b/.test(lower);
 return other&&!email;
}

/** Avoid a mailbox call for prompts that plainly do not need email evidence. */
export function shouldSearchGmailHistory(question:string){
 if(greetingOnly(question)||asksOnlyForAnotherSource(question))return false;
 const value=question.toLowerCase();
 if(/\b(?:gmail|e-?mail|inbox|mailbox|mail history|emails?)\b/.test(value))return true;
 if(!/\b(?:my|me|i)\b/.test(value))return false;
 return /\b(?:flight|boarding|itinerary|receipt|invoice|booking|reservation|confirmation|order|shipment|tracking)\b/.test(value);
}

function allowsSpamOrTrash(question:string){return /\b(?:spam|trash|bin|deleted mail|deleted email)\b/i.test(question);}

function validQuery(value:unknown,question:string){
 if(typeof value!=='string')return null;
 const query=value.trim().replace(/\s+/g,' ');
 if(!query||query.length>200||/[\r\n\0]/.test(query))return null;
 // Gmail otherwise searches All Mail. Do not widen into spam/trash unless asked.
 if(/\bin:anywhere\b/i.test(query)&&!allowsSpamOrTrash(question))return null;
 return query;
}

function fallbackQuery(question:string){
 const terms=knowledgeQueryTerms(question).filter(term=>!['full','history','search','older','old','message','messages','mail'].includes(term)).slice(0,10);
 if(!terms.length)return null;
 const scope=/\b(?:spam|trash|bin|deleted mail|deleted email)\b/i.test(question)?'in:anywhere ':'';
 return validQuery(scope+terms.join(' '),question);
}

function plannerText(data:Data){
 const output=Array.isArray(data.output)?data.output:[];
 return output.filter(item=>item?.type==='message').flatMap(item=>Array.isArray(item.content)?item.content:[]).filter(item=>item?.type==='output_text').map(item=>item.text).join('');
}

async function modelQueries(question:string):Promise<string[]>{
 const key=runtime().OPENAI_API_KEY;
 if(!key)return [];
 let response:Response;
 try{
  response=await fetch('https://api.openai.com/v1/responses',{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json'},body:JSON.stringify({
   model:runtime().OPENAI_MODEL_FAST||'gpt-6-luna',store:false,max_output_tokens:320,
   instructions:'Turn this private user question into one or two narrow Gmail search queries. Return JSON only: {"queries":["..."]}. Use only the question, never invent names, senders, dates, or mailbox facts. Prefer subject/sender/topic/date terms actually stated. Do not use in:inbox or a date range unless the user explicitly asks. Gmail already excludes spam and trash; use in:anywhere only if the user explicitly asks to include spam, trash, bin, or deleted mail. If the question lacks a searchable topic, return an empty array.',
   input:question,text:{format:{type:'json_schema',name:'gmail_queries',strict:true,schema:{type:'object',additionalProperties:false,required:['queries'],properties:{queries:{type:'array',maxItems:MAX_QUERIES,items:{type:'string',maxLength:200}}}}}}
  }),signal:AbortSignal.timeout(5_000)});
  if(!response.ok)return [];
  const parsed=JSON.parse(plannerText(await response.json() as Data));
  return Array.isArray(parsed.queries)?parsed.queries.filter((query:unknown)=>validQuery(query,question)).slice(0,MAX_QUERIES):[];
 }catch{return [];}
}

async function connectionState(owner:string){
 const current=await settings(owner);
 const guard:GoogleConnectionGuard=current.googleRefreshToken
  ?{field:'googleRefreshToken',value:String(current.googleRefreshToken)}
  :{field:'googleAccessToken',value:String(current.googleAccessToken||'')};
 const stable=JSON.stringify({
  clientId:runtime().GOOGLE_CLIENT_ID||current.googleClientId||'',
  clientSecret:runtime().GOOGLE_CLIENT_SECRET||current.googleClientSecret||'',
  refreshToken:current.googleRefreshToken||'',
  hasAccessToken:Boolean(current.googleAccessToken),
 });
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(stable));
 return {fingerprint:Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join(''),guard};
}

async function liveAnchor(owner:string,sources:RecordItem[]){
 const candidate=sources.find(source=>source.provider==='gmail'&&isSourceEligible(source));
 if(!candidate)return null;
 const current=await get(owner,'source',candidate.id);
 if(!current||current.provider!=='gmail'||!isSourceEligible(current))return null;
 return current;
}

function unavailable(sourceId:string|undefined,detail='Gmail search is temporarily unavailable. Try again shortly.'):GmailHistorySearch{
 return {status:'unavailable',documents:[],sourceId,coverage:detail};
}

function deadline<T>(work:Promise<T>,remaining:number,abort?:AbortController){
 if(remaining<=0)return Promise.reject(new Error('deadline'));
 let timer:ReturnType<typeof setTimeout>|undefined;
 const timeout=new Promise<T>((_resolve,reject)=>{timer=setTimeout(()=>{abort?.abort();reject(new Error('deadline'));},remaining);});
 return Promise.race([work,timeout]).finally(()=>{if(timer!==undefined)clearTimeout(timer);});
}

function documentFrom(sourceId:string,document:SourceDocument,remaining:number):GmailHistoryDocument|null{
 if(remaining<=0)return null;
 const metadata=document.metadata as Data;
 const header=[
  `Subject: ${clean(document.title||'(no subject)',500)}`,
  typeof metadata.from==='string'&&metadata.from?`From: ${clean(metadata.from,500)}`:'',
  typeof metadata.date==='string'&&metadata.date?`Date: ${clean(metadata.date,500)}`:'',
  document.content||'',
 ].filter(Boolean).join('\n');
 const limit=Math.min(MAX_DOCUMENT_CHARS,remaining);
 const content=clean(header,limit);
 if(!content)return null;
 const id=typeof metadata.messageId==='string'?metadata.messageId:document.id.replace(/^gmail:/,'');
 return {id:document.id,title:clean(document.title||'(no subject)',500),url:`https://mail.google.com/mail/u/0/#all/${encodeURIComponent(id)}`,content,sourceId,updatedAt:document.updatedAt||undefined,capturedAt:new Date().toISOString(),partial:content.length<header.length||Boolean(metadata.partial)||Boolean(metadata.truncated)};
}

/**
 * Retrieves a small, transient set of matching messages from the connected
 * mailbox. It does not write message content, queries, or credentials to D1/R2.
 */
export async function searchGmailHistory(owner:string,question:string,sources:RecordItem[],options:GmailHistoryOptions={}):Promise<GmailHistorySearch>{
 if(Array.isArray(options.sourceIds))return {status:'skipped',documents:[],coverage:'A saved-source selection was supplied, so Oron kept this answer within that selected capture.'};
 if(!shouldSearchGmailHistory(question))return {status:'skipped',documents:[],coverage:'This question did not request Gmail evidence.'};
 const anchor=await liveAnchor(owner,sources);
 if(!anchor)return {status:'unavailable',documents:[],coverage:'Gmail is not connected through an eligible source.'};
 const sourceId=anchor.id;
 const now=options.now??Date.now;
 const started=now();
 let token:string;
 try{token=await deadline((options.getToken??googleToken)(owner),SEARCH_TIMEOUT_MS-(now()-started));}catch(error){
  if(error instanceof HttpError&&(error.status===401||error.status===409))throw new HttpError(409,'Gmail access changed or was revoked. Reconnect Google and try again.');
  return unavailable(sourceId,error instanceof Error&&error.message==='deadline'?'Gmail search timed out. Try again shortly.':undefined);
 }
 const afterToken=await get(owner,'source',sourceId);
 if(!afterToken||afterToken.provider!=='gmail'||!isSourceEligible(afterToken)||Number(afterToken.revision||0)!==Number(anchor.revision||0))throw new HttpError(409,'Gmail source changed or access was revoked. Ask again using the current sources.');
 const connection=await connectionState(owner);
 if(!connection.guard.value)return unavailable(sourceId,'Gmail is not connected. Reconnect Google and try again.');
 const planned=options.query?[options.query]:await (options.planner??modelQueries)(question);
 if(now()-started>=SEARCH_TIMEOUT_MS)return unavailable(sourceId,'Gmail search timed out. Try again shortly.');
 const queries=[...new Set(planned.map(query=>validQuery(query,question)).filter((query):query is string=>Boolean(query)))].slice(0,MAX_QUERIES);
 if(!queries.length){const fallback=fallbackQuery(question);if(fallback)queries.push(fallback);}
 if(!queries.length)return {status:'skipped',documents:[],sourceId,coverage:'Tell Oron a sender, subject, date, or topic to search your full Gmail history.'};
 const abort=new AbortController();
 const providerFetcher:typeof fetch=(async(input:RequestInfo|URL,init:RequestInit={})=>{
  const upstream=init.signal;
  const signal=upstream?AbortSignal.any([abort.signal,upstream]):abort.signal;
  return fetch(input,{...init,signal});
 }) as typeof fetch;
 const client=(options.createClient??((accessToken:string,timeoutMs:number)=>new GoogleClient(accessToken,{maxContentChars:MAX_DOCUMENT_CHARS,timeoutMs,fetcher:providerFetcher})))(token,Math.max(100,Math.min(10_000,SEARCH_TIMEOUT_MS-(now()-started))));
 const documents:GmailHistoryDocument[]=[];
 const seen=new Set<string>();
 let total=0;
 let usedQuery:string|undefined;
 for(const query of queries){
  const remaining=SEARCH_TIMEOUT_MS-(now()-started);
  if(remaining<=0)return unavailable(sourceId,'Gmail search timed out. Try again shortly.');
  let matches:SourceDocument[];
  try{matches=await deadline(client.listGmail(query,MAX_MESSAGES,{}),remaining,abort);}catch(error){
   if(error instanceof ProviderApiError&&(error.status===401||error.status===403))throw new HttpError(409,'Gmail access changed or was revoked. Reconnect Google and try again.');
   return unavailable(sourceId,error instanceof Error&&error.message==='deadline'?'Gmail search timed out. Try again shortly.':'Gmail search is temporarily unavailable. Try again shortly.');
  }
  usedQuery=query;
  for(const document of matches){
   if(documents.length>=MAX_MESSAGES||total>=MAX_TOTAL_CHARS)break;
   if(seen.has(document.id))continue;
   seen.add(document.id);
   const prepared=documentFrom(sourceId,document,MAX_TOTAL_CHARS-total);
   if(!prepared)continue;
   documents.push(prepared);total+=prepared.content.length;
  }
  // A second query is a fallback only; do not broaden a successful search.
  if(documents.length)break;
 }
 abort.abort();
 const latest=await get(owner,'source',sourceId);
 if(!latest||latest.provider!=='gmail'||!isSourceEligible(latest)||Number(latest.revision||0)!==Number(anchor.revision||0))throw new HttpError(409,'Gmail source changed or access was revoked. Ask again using the current sources.');
 const result:GmailHistorySearch={status:'searched',documents,query:usedQuery,sourceId,anchor:{sourceId,revision:anchor.revision||anchor.syncedAt||anchor.updatedAt,connectionFingerprint:connection.fingerprint},coverage:documents.length?'Up to 8 matching messages from the connected Gmail history; searched live and held only for this answer.':'No matching Gmail messages were found in the connected mailbox.'};
 connectionGuards.set(result,connection.guard);
 return result;
}

/** Internal-only guard for the final atomic conversation write; never serialize this. */
export function gmailHistoryConnectionGuard(result:GmailHistorySearch){return connectionGuards.get(result);}

/** Recheck the parent source and connection before a model answer is persisted. */
export async function assertGmailHistoryConnection(owner:string,result:GmailHistorySearch){
 if(!result.anchor)return;
 const source=await get(owner,'source',result.anchor.sourceId);
 if(!source||source.provider!=='gmail'||!isSourceEligible(source)||String(source.revision||source.syncedAt||source.updatedAt)!==String(result.anchor.revision))throw new HttpError(409,'Gmail source changed or access was revoked. Ask again using the current sources.');
 if((await connectionState(owner)).fingerprint!==result.anchor.connectionFingerprint)throw new HttpError(409,'Gmail connection changed while answering. Reconnect Google and try again.');
}
