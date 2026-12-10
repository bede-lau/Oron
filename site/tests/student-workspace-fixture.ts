import { AsyncLocalStorage } from 'node:async_hooks';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import ts from 'typescript';
import { env } from 'cloudflare:workers';

const sessions=new AsyncLocalStorage<Headers>();
Object.assign(globalThis,{__studentHeaders:()=>sessions.getStore()??new Headers()});
const mainFile=new URL('../app/page.tsx',import.meta.url).href;
registerHooks({
 resolve(name,context,next){
  if(name==='next/headers')return {url:'data:text/javascript,export const headers=async()=>globalThis.__studentHeaders()',shortCircuit:true};
  // Render markers identify the page selected by the actual server entry point. The Chromium test mounts the real student panel.
  if(context.parentURL===mainFile){
   if(name==='./oron-app')return {url:'data:text/javascript,export default function OwnerShell(){}',shortCircuit:true};
   if(name==='./student-journal')return {url:'data:text/javascript,export default function StudentShell(){}',shortCircuit:true};
   if(name==='@/lib/oron/workspace')return {url:'data:text/javascript,export const loadWorkspaceState=async()=>({state:{marker:"private-owner-state"}})',shortCircuit:true};
  }
  return next(name,context);
 },
 load(url,context,next){
  if(url===mainFile)return {format:'module',shortCircuit:true,source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText};
  return next(url,context);
 },
});
const {default:Page}=await import(mainFile);
const {GET,POST,PATCH,DELETE}=await import('../app/api/[...path]/route.ts');

export function studentFixture(siteOrigin='http://localhost'){
 const sqlite=new DatabaseSync(':memory:');
 // Keep the database clock aligned with tests that advance Date.now.
 sqlite.function('unixepoch',value=>value==='subsec'?Date.now()/1000:null);
 sqlite.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER); CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER)');
 let intercept:{match:string;action:()=>void}|undefined;
 function before(sql:string){if(intercept && sql.includes(intercept.match)){const {action}=intercept;intercept=undefined;action();}}
 const statement=(sql:string,args:SQLInputValue[]=[])=>({
  bind:(...values:SQLInputValue[])=>statement(sql,values),first:async()=>{before(sql);return sqlite.prepare(sql).get(...args)??null;},
  all:async()=>{before(sql);return {results:sqlite.prepare(sql).all(...args)};},run:async()=>{before(sql);return {meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}};},
 });
 async function batch(statements:{run:()=>Promise<unknown>}[]){
  sqlite.exec('BEGIN');
  try{const results=[];for(const item of statements)results.push(await item.run());sqlite.exec('COMMIT');return results;}
  catch(e){sqlite.exec('ROLLBACK');throw e;}
 }
 const cfg=env as unknown as Record<string,unknown>;
 const previous={...cfg};
 Object.assign(cfg,{SITE_OWNER_PRIVATE:'true',STUDENT_JOURNAL_PARTICIPANTS:JSON.stringify(['student-a','student-b']),TOKEN_ENCRYPTION_KEY:Buffer.alloc(32,7).toString('base64'),DB:{prepare:statement,batch}});
 sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('owner','private-owner',Date.now());
 function as<T>(actor:string|null,work:()=>T){
  const headers=new Headers();
  if(actor){headers.set('oai-authenticated-user-id',actor);headers.set('oai-authenticated-user-email',actor+'@example.test');}
  return sessions.run(headers,work);
 }
 const landing=(actor:string|null)=>as(actor,async()=>{
  const element=await Page();
  return {branch:typeof element.type==='string'?element.type:element.type.name,props:element.props};
 });
 const request=(actor:string|null,path:string,method='GET',body?:object,origin=siteOrigin)=>as(actor,()=>{
  const handler=({GET,POST,PATCH,DELETE} as Record<string,typeof GET>)[method];
  const multipart=body instanceof FormData;
  return handler!(new Request(siteOrigin+path,{method,headers:multipart?{origin}:{origin,'content-type':'application/json'},...(body?{body:multipart?body:JSON.stringify(body)}:{})}));
 });
 return {request,landing,sqlite,allowGoals:(ids:string[])=>{cfg.STUDENT_STUDY_GOAL_PARTICIPANTS=JSON.stringify(ids);},onNext:(match:string,action:()=>void)=>{intercept={match,action};},allow:(ids:string[])=>{cfg.STUDENT_JOURNAL_PARTICIPANTS=JSON.stringify(ids);},close:()=>{sqlite.close();for(const k of Object.keys(cfg))if(!(k in previous))delete cfg[k];Object.assign(cfg,previous);}};
}
