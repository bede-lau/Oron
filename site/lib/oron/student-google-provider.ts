import {base64url,createRemoteJWKSet,customFetch,jwtVerify} from 'jose';
import {HttpError} from './auth';
import {runtime} from './store';
import {addLocalDays,localDateTime,validTimeZone,zonedTimeToUtc} from './schedule-time';

const calendarScope='https://www.googleapis.com/auth/calendar.events.owned.readonly';
const createScope='https://www.googleapis.com/auth/calendar.events.owned';
const gmailMetadataScope='https://www.googleapis.com/auth/gmail.metadata';
export const callbackPath='/api/student-workspace/google-calendar/callback';
const googleJwksUrl=new URL('https://www.googleapis.com/oauth2/v3/certs');
const googleKeys=createRemoteJWKSet(googleJwksUrl);
const providerFailure=()=>new HttpError(502,'Google is temporarily unavailable. Try again.');
const rejected=()=>new HttpError(409,'Google could not verify this connection. Connect again.');
export const clientProject=(id:string)=>/^(\d+)(?:-|\.apps\.googleusercontent\.com$)/.exec(id)?.[1];
type Configuration={client:string;secret:string;redirect:string;project:string;ownerProject:string;write?:boolean;scope:string};
export type ReadService='gmail'|'gmail-content'|'contacts'|'calendar';
const readServices={calendar:{prefix:'STUDENT_GOOGLE_',scope:calendarScope,path:callbackPath},gmail:{prefix:'STUDENT_GMAIL_',scope:gmailMetadataScope,path:'/api/student-workspace/gmail/callback'},'gmail-content':{prefix:'STUDENT_GMAIL_CONTENT_',scope:'https://www.googleapis.com/auth/gmail.readonly',path:'/api/student-workspace/gmail-content/callback'},contacts:{prefix:'STUDENT_CONTACTS_',scope:'https://www.googleapis.com/auth/contacts.readonly',path:'/api/student-workspace/contacts/callback'}} as const;
const draftWritePrefix='STUDENT_GMAIL_DRAFT_WRITE_';
const gmailLabelWritePrefix='STUDENT_GMAIL_LABEL_WRITE_';
const separateProjectPrefixes=['STUDENT_GOOGLE_','STUDENT_GMAIL_','STUDENT_GMAIL_CONTENT_','STUDENT_CONTACTS_','STUDENT_GOOGLE_WRITE_',draftWritePrefix,gmailLabelWritePrefix];
function configuredStudentClient(prefix:string,scope:string,path:string,write=false):Configuration{
 const env=runtime() as ReturnType<typeof runtime>&Record<string,string|undefined>;
 const client=env[prefix+'CLIENT_ID']??'',project=env[prefix+'PROJECT_NUMBER']??'',secret=env[prefix+'CLIENT_SECRET'],ownerProject=env.OWNER_GOOGLE_PROJECT_NUMBER??'';
 let origin:URL;try{origin=new URL(env.SITE_ORIGIN??'');}catch{throw new HttpError(503,'Student Google connection is not configured.');}
 const safeOrigin=origin.origin===env.SITE_ORIGIN&&(origin.protocol==='https:'||(origin.protocol==='http:'&&origin.hostname==='localhost'));
 const peers=separateProjectPrefixes.filter(peer=>peer!==prefix);
 if(!safeOrigin||!/^\d{3,30}$/.test(project)||!/^\d{3,30}$/.test(ownerProject)||project===ownerProject||clientProject(client)!==project||
  !/^\d+-[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(client)||(env.GOOGLE_CLIENT_ID&&clientProject(env.GOOGLE_CLIENT_ID)!==ownerProject)||!secret||
  peers.some(key=>env[key+'PROJECT_NUMBER']===project||clientProject(env[key+'CLIENT_ID']??'')===project))
  throw new HttpError(503,'A separate student Google project and client must be configured.');
 return {client,secret,project,ownerProject,scope,redirect:origin.origin+path,...(write?{write:true}:{})};
}
export function studentGoogleConfiguration(service:ReadService='calendar'):Configuration{
 const {prefix,scope,path}=readServices[service];
 return configuredStudentClient(prefix,scope,path);
}
export function studentGmailDraftWriteConfiguration():Configuration{
 return configuredStudentClient(draftWritePrefix,'https://www.googleapis.com/auth/gmail.compose','/api/student-workspace/gmail-provider-draft/callback',true);
}
export function studentGmailLabelWriteConfiguration():Configuration{
 return configuredStudentClient(gmailLabelWritePrefix,'https://www.googleapis.com/auth/gmail.modify','/api/student-workspace/gmail-label/callback',true);
}
export function studentGoogleWriteConfiguration():Configuration{
 const read=studentGoogleConfiguration();
 const env=runtime() as ReturnType<typeof runtime>&Partial<Record<'STUDENT_GOOGLE_WRITE_PROJECT_NUMBER'|'STUDENT_GOOGLE_WRITE_CLIENT_ID'|'STUDENT_GOOGLE_WRITE_CLIENT_SECRET'|'STUDENT_GMAIL_PROJECT_NUMBER'|'STUDENT_GMAIL_CLIENT_ID'|'STUDENT_CONTACTS_PROJECT_NUMBER'|'STUDENT_CONTACTS_CLIENT_ID',string>>;
 const project=env.STUDENT_GOOGLE_WRITE_PROJECT_NUMBER??'',client=env.STUDENT_GOOGLE_WRITE_CLIENT_ID??'',secret=env.STUDENT_GOOGLE_WRITE_CLIENT_SECRET;
 const draftEnv=runtime() as Record<string,string|undefined>;
 if(project&&(project===draftEnv[draftWritePrefix+'PROJECT_NUMBER']||project===clientProject(draftEnv[draftWritePrefix+'CLIENT_ID']??'')||project===draftEnv[gmailLabelWritePrefix+'PROJECT_NUMBER']||project===clientProject(draftEnv[gmailLabelWritePrefix+'CLIENT_ID']??'')))throw new HttpError(503,'Set up a separate student calendar write client and project.');
 if(!/^\d{3,30}$/.test(project)||project===read.project||project===read.ownerProject||project===env.STUDENT_CONTACTS_PROJECT_NUMBER||project===clientProject(env.STUDENT_CONTACTS_CLIENT_ID??'')||project===(runtime() as Record<string,string>).STUDENT_GMAIL_CONTENT_PROJECT_NUMBER||project===clientProject((runtime() as Record<string,string>).STUDENT_GMAIL_CONTENT_CLIENT_ID??'')||project===env.STUDENT_GMAIL_PROJECT_NUMBER||project===clientProject(env.STUDENT_GMAIL_CLIENT_ID??'')||clientProject(client)!==project||!/^\d+-[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(client)||!secret)throw new HttpError(503,'Set up a separate student calendar write client and project.');
 return {project,client,secret,ownerProject:read.ownerProject,scope:createScope,write:true,redirect:new URL('/api/student-workspace/google-event/callback',read.redirect).href};
}
export const randomSecret=()=>base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
export const hash=async(s:string)=>base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s))));
export async function authorizeUrl(c:Configuration,state:string,nonce:string,verifier:string){
 const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
 url.search=new URLSearchParams({client_id:c.client,redirect_uri:c.redirect,response_type:'code',access_type:c.write?'online':'offline',prompt:'select_account consent',
  include_granted_scopes:'false',scope:['openid',c.scope].join(' '),state,nonce,code_challenge:await hash(verifier),code_challenge_method:'S256'}).toString();
 return url.href;
}
function boundedSignal(signal?:AbortSignal){
 return signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000);
}
function googleKeysFor(signal?:AbortSignal){
 if(!signal)return googleKeys;
 return createRemoteJWKSet(googleJwksUrl,{[customFetch]:(url,init)=>fetch(url,{...init,signal:boundedSignal(signal)})});
}
async function providerJson(url:string|URL,init:RequestInit,signal?:AbortSignal){
 let response:Response;
 try{response=await fetch(url,{...init,cache:'no-store',redirect:'manual',signal:boundedSignal(signal)});}catch{throw providerFailure();}
 if(response.status>=300&&response.status<400){await response.body?.cancel();throw providerFailure();}
 if(!response.ok){
  if(response.status===401||response.status===403)throw rejected();
  if(response.status===400&&String(url)==='https://oauth2.googleapis.com/token')throw rejected();
  throw providerFailure();
 }
 try{return await response.json() as Record<string,unknown>;}catch{throw providerFailure();}
}
export type Credentials={sub:string;access:string;refresh:string;expires:number};
async function exchange(c:Configuration,params:Record<string,string>,previous?:Credentials,nonce?:string,signal?:AbortSignal):Promise<Credentials>{
 const body=new URLSearchParams({client_id:c.client,client_secret:c.secret,...params});
 const response=await providerJson('https://oauth2.googleapis.com/token',{method:'POST',body},signal);
 if(!previous||response.scope!==undefined){
  const scopes=['openid',c.scope];
  const grants=new Set(typeof response.scope==='string'?response.scope.trim().split(/\s+/):[]);
  if(grants.size!==scopes.length||scopes.some(s=>!grants.has(s)))throw rejected();
 }
 const {access_token:access,expires_in:lifetime,token_type:type}=response,refresh=c.write?'':response.refresh_token??previous?.refresh;
 if(typeof access!=='string'||!access||typeof refresh!=='string'||(!c.write&&!refresh)||typeof lifetime!=='number'||!Number.isFinite(lifetime)||lifetime<=0||typeof type!=='string'||type.toLowerCase()!=='bearer')throw rejected();
 let sub=previous?.sub;
 if(!previous||response.id_token!==undefined){
  try{
   if(typeof response.id_token!=='string')throw rejected();
   const {payload}=await jwtVerify(response.id_token,googleKeysFor(signal),{algorithms:['RS256'],issuer:['https://accounts.google.com','accounts.google.com'],audience:c.client,requiredClaims:['exp','iat','sub'],maxTokenAge:'10m'});
   if(payload.aud!==c.client||payload.azp!==undefined&&payload.azp!==c.client||nonce!==undefined&&payload.nonce!==nonce||typeof payload.sub!=='string'||!/^[-A-Za-z0-9._]{1,255}$/.test(payload.sub)||sub&&sub!==payload.sub)throw rejected();
   sub=payload.sub;
  }catch{throw rejected();}
 }
 const identity=await providerJson('https://openidconnect.googleapis.com/v1/userinfo',{headers:{Authorization:'Bearer '+access}},signal);
 if(!sub||identity.sub!==sub)throw rejected();
 return {sub,access,refresh,expires:Date.now()+Math.min(lifetime,3600)*1000};
}
export const authorizeCode=(c:Configuration,code:string,verifier:string,nonce:string)=>exchange(c,{code,code_verifier:verifier,redirect_uri:c.redirect,grant_type:'authorization_code'},undefined,nonce);
export const renewTokens=(c:Configuration,tokens:Credentials,signal?:AbortSignal)=>exchange(c,{refresh_token:tokens.refresh,grant_type:'refresh_token'},tokens,undefined,signal);

function primaryCalendarWindow(day:unknown,zone:unknown,expectedDate?:unknown){
 if((day!=='today'&&day!=='tomorrow')||typeof zone!=='string'||!validTimeZone(zone))throw new HttpError(400,'Choose today or tomorrow and a valid time zone.');
 const selectedDate=(now:number)=>{const today=localDateTime(now,zone).date;return day==='today'?today:addLocalDays(today,1);};
 const date=selectedDate(Date.now());
 const staleDate=()=>new HttpError(409,'The selected day changed. Refresh your day brief and try again.');
 if(expectedDate!==undefined&&date!==expectedDate)throw staleDate();
 const start=zonedTimeToUtc(date,'00:00',zone),end=zonedTimeToUtc(addLocalDays(date,1),'00:00',zone);
 return {date,start,end,zone,selectedDate,staleDate};
}
function primaryCalendarUrl(window:ReturnType<typeof primaryCalendarWindow>,fields:string){
 const url=new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
 url.search=new URLSearchParams({timeMin:new Date(window.start).toISOString(),timeMax:new Date(window.end).toISOString(),timeZone:window.zone,singleEvents:'true',orderBy:'startTime',showDeleted:'false',maxResults:'50',fields}).toString();
 return url;
}
function calendarItems(result:Record<string,unknown>,window:ReturnType<typeof primaryCalendarWindow>){
 if(!Array.isArray(result.items))throw providerFailure();
 const items=result.items.slice(0,50).flatMap(item=>{
  if(!item||typeof item!=='object'||(item as {status?:unknown}).status==='cancelled')return [];
  const event=item as {start?:{date?:unknown;dateTime?:unknown};end?:{date?:unknown;dateTime?:unknown}};
  const starts=Date.parse(event.start?.dateTime as string),ends=Date.parse(event.end?.dateTime as string);
  const allDay=typeof event.start?.date==='string'&&event.start.date<=window.date&&typeof event.end?.date==='string'&&event.end.date>window.date;
  if(allDay)return [{item,allDay:true}];
  return Number.isFinite(starts)&&Number.isFinite(ends)&&starts<window.end&&ends>window.start?[{item,allDay:false}]:[];
 });
 return {items,partial:!!result.nextPageToken||result.items.length>50};
}
export async function readPrimaryCalendar(access:string,day:unknown,zone:unknown,expectedDate?:unknown,signal?:AbortSignal){
 const window=primaryCalendarWindow(day,zone,expectedDate);
 const result=await providerJson(primaryCalendarUrl(window,'nextPageToken,items(summary,status,start(date,dateTime),end(date,dateTime))'),{headers:{Authorization:'Bearer '+access}},signal);
 const parsed=calendarItems(result,window);
 const events:{title:string;time:string}[]=[];
 for(const {item,allDay} of parsed.items){
  const event=item as {summary?:unknown;start?:{dateTime?:unknown}};
  const title=typeof event.summary==='string'&&event.summary.trim()?event.summary.trim().slice(0,200):'Busy';
  const starts=Date.parse(event.start?.dateTime as string);
  if(allDay)events.push({title,time:'All day'});
  else if(Number.isFinite(starts))events.push({title,time:starts<window.start?'Ongoing':localDateTime(starts,window.zone).time});
 }
 const checkedAt=Date.now();
 if(expectedDate!==undefined&&window.selectedDate(checkedAt)!==window.date)throw window.staleDate();
 return {date:window.date,zone:window.zone,checkedAt,events,partial:parsed.partial};
}
export async function countPrimaryCalendar(access:string,day:unknown,zone:unknown,expectedDate:unknown,signal:AbortSignal){
 const window=primaryCalendarWindow(day,zone,expectedDate);
 const result=await providerJson(primaryCalendarUrl(window,'nextPageToken,items(status,start(date,dateTime),end(date,dateTime))'),{headers:{Authorization:'Bearer '+access}},signal);
 const parsed=calendarItems(result,window),count=parsed.items.length,checkedAt=Date.now();
 if(window.selectedDate(checkedAt)!==window.date)throw window.staleDate();
 return {date:window.date,checkedAt,count,partial:parsed.partial};
}
