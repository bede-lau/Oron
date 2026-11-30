import assert from 'node:assert/strict';
import {env} from 'cloudflare:workers';
import type {studentTelegramFixture} from './student-telegram-fixture';

export function setupAgendaCalendar(f:Awaited<ReturnType<typeof studentTelegramFixture>>){
 Object.assign(env,{STUDENT_GOOGLE_CALENDAR_PARTICIPANTS:'["student-a","student-b"]',STUDENT_GOOGLE_CLIENT_ID:'771122-agenda.apps.googleusercontent.com',STUDENT_GOOGLE_PROJECT_NUMBER:'771122',OWNER_GOOGLE_PROJECT_NUMBER:'991133',STUDENT_GOOGLE_CLIENT_SECRET:'fixture-calendar-secret',SITE_ORIGIN:'http://localhost'});
 const previous=globalThis.fetch;
 const calls:{token:string;url:URL;signal?:AbortSignal|null}[]=[];
 let respond:((url:URL,token:string,signal?:AbortSignal|null)=>Response|Promise<Response>)|undefined;
 globalThis.fetch=(async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:input.toString());
  if(url.origin!=='https://www.googleapis.com'||url.pathname!=='/calendar/v3/calendars/primary/events')return previous(input,init);
  const token=new Headers(init?.headers).get('Authorization')??'';calls.push({token,url,signal:init?.signal});
  if(respond)return respond(url,token,init?.signal);
  const start=Date.parse(url.searchParams.get('timeMin')!)+3_600_000;
  return Response.json({items:[{summary:'Private fixture event',status:'confirmed',start:{dateTime:new Date(start).toISOString()},end:{dateTime:new Date(start+1_800_000).toISOString()}}]});
 }) as typeof fetch;
 async function connect(actor:string,sub:string){
  const {hash,studentGoogleConfiguration}=await import('../lib/oron/student-google-provider');
  const {seal}=await import('../lib/oron/store');
  const {studentWorkspace}=await import('../lib/oron/student-workspace');
  const access=await studentWorkspace(actor);assert.equal(access.mode,'student');
  const {scope,generation}=access.grant,key='student-google-calendar:'+scope;
  const config=studentGoogleConfiguration(),witness=await hash(JSON.stringify([config.client,config.redirect,config.secret]));
  const version=crypto.randomUUID(),token='access-'+sub;
  const sealed=await seal(JSON.stringify({sub,access:token,refresh:'refresh-'+sub,expires:Date.now()+14*86_400_000}),key);
  f.sqlite.prepare('INSERT OR REPLACE INTO keys(key,value,updated_at) VALUES(?,?,?)').run(key,JSON.stringify({phase:'connected',version,generation,config:witness,until:null,subject:await hash(sub),sealed}),Date.now());
  return {version,key,token:'Bearer '+token};
 }
 return {calls,connect,respond:(handler:typeof respond)=>{respond=handler;}};
}
