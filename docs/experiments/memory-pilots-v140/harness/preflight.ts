/**
 * Approved paid preflight: exactly two synthetic connectivity calls (configured fast and standard models) through
 * the app's own provider machinery (generateWithFailover, OpenAI only, no fallback provider configured, no retries).
 * The key is read from the process environment (bound from the Devin secret store by reference) into the Workers env
 * shim and is never printed; errors are reported as sanitized codes/status only. Usage and estimated cost are written
 * to RESULTS/preflight-ledger.json and count against the 4,500-call / $15 campaign budget.
 */
import {DatabaseSync} from 'node:sqlite';
import {registerHooks} from 'node:module';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

type Data=Record<string,any>;
const here=path.dirname(fileURLToPath(import.meta.url));
const results=path.resolve(here,'../RESULTS');
const ledgerPath=path.join(results,'preflight-ledger.json');
const ratesPath=path.join(results,'model-rates.json');
const rates:Record<string,{inputUsdPerMillion:number;outputUsdPerMillion:number}>=existsSync(ratesPath)?JSON.parse(readFileSync(ratesPath,'utf8')):{};
const key=process.env.OPENAI_API_KEY;
if(!key){console.log(JSON.stringify({ok:false,reason:'OPENAI_API_KEY not bound'}));process.exit(2);}

const sqlite=new DatabaseSync(':memory:');
sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
type Statement={bind:(...v:any[])=>Statement;first:()=>Promise<any>;all:()=>Promise<{results:any[]}>;run:()=>Promise<{meta:{changes:number}}>};
const prepare=(sql:string,values:any[]=[]):Statement=>({bind:(...b)=>prepare(sql,b),first:async()=>(sqlite.prepare(sql).get(...values) as any)??null,all:async()=>({results:sqlite.prepare(sql).all(...values) as any[]}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
const env:Data={DB:{prepare,batch:async(s:Statement[])=>{const out=[];for(const x of s)out.push(await x.run());return out;}},OPENAI_API_KEY:key};
(globalThis as any).__oronPreflightEnv=env;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-preflight:env',shortCircuit:true};return next(specifier,context);},load(url,context,next){if(url==='oron-preflight:env')return {format:'module',source:'export const env=globalThis.__oronPreflightEnv;',shortCircuit:true};return next(url,context);}});

const failover=await import('../../../../site/lib/oron/generation-failover.ts');
const ledger:Data=existsSync(ledgerPath)?JSON.parse(readFileSync(ledgerPath,'utf8')):{budget:{callCap:4500,usdCap:15,concurrency:2},entries:[]};
const already=(ledger.entries as Data[]).filter(e=>e.stage==='preflight').length; // reserved-but-unfinished entries count too: never silently repeat
if(already>=2){console.log(JSON.stringify({ok:false,reason:'preflight already recorded twice; no further calls'}));process.exit(3);}

const models=[{tier:'fast',model:process.env.OPENAI_MODEL_FAST||'gpt-6-luna'},{tier:'standard',model:process.env.OPENAI_MODEL_DEFAULT||'gpt-6-sol'}].slice(already);
for(const {tier,model} of models){
 const started=Date.now();
 const rate=rates[model];const reserve=rates.conservativeReservation as unknown as {inputTokens:number;outputTokens:number}|undefined;
 const reservedUsd=rate&&reserve?Number(((reserve.inputTokens*rate.inputUsdPerMillion+reserve.outputTokens*rate.outputUsdPerMillion)/1_000_000).toFixed(9)):0.05;
 const entry:Data={stage:'preflight',tier,model,at:new Date(started).toISOString(),status:'reserved',httpStatus:null,usage:null,estimatedUsd:reservedUsd,reservedUsd,reservationReleased:false,durationMs:0,failure:null,ratesSource:rate?'model-rates.json (estimates)':'no rate: conservative default reservation'};
 // The numeric reservation is persisted BEFORE the network call so a crash cannot silently repeat an unaccounted call.
 (ledger.entries as Data[]).push(entry);writeFileSync(ledgerPath,JSON.stringify(ledger,null,1));
 try{
  const result=await failover.generateWithFailover({owner:'preflight',body:{model,input:'Return exactly ORON_MEMORY_PREFLIGHT. This is a synthetic connectivity check with no private data.',store:false,max_output_tokens:128,reasoning:{effort:'none'}},dataRoute:'public',deadlineMs:30_000,costBudgetUsd:null,maxOutputTokens:128,idempotencyKey:'memory-pilot-preflight:'+crypto.randomUUID(),diagnostic:true});
  entry.httpStatus=result.response.status;entry.model=result.model;entry.provider=result.provider.id;entry.failedOver=result.failedOver;
  if(result.response.ok){
   const body=await result.response.json() as Data;
   const text=(body.output||[]).filter((v:Data)=>v.type==='message').flatMap((v:Data)=>v.content||[]).filter((v:Data)=>v.type==='output_text').map((v:Data)=>v.text).join('');
   entry.status=text.trim()==='ORON_MEMORY_PREFLIGHT'?'ok':'ok-unexpected-text';entry.responseModel=body.model??null;entry.serviceTier=body.service_tier??null;
   const u=body.usage||{};entry.usage={input:u.input_tokens??null,output:u.output_tokens??null,total:u.total_tokens??null};
   const actualRate=rates[String(body.model||model)]||rate;
   if(actualRate&&u.input_tokens!=null&&u.output_tokens!=null){entry.estimatedUsd=Number(((u.input_tokens*actualRate.inputUsdPerMillion+u.output_tokens*actualRate.outputUsdPerMillion)/1_000_000).toFixed(9));entry.reservationReleased=true;}
  }else{
   entry.status='failed';
   let code='unknown';try{const body=await result.response.json() as Data;code=String(body?.error?.code||body?.error?.type||'unknown').slice(0,60);}catch{}
   entry.failure={classified:failover.classifyFailure({status:result.response.status}),code};
  }
  entry.receipts=result.receipts.map(r=>({status:r.status,failure:r.failure,httpStatus:r.httpStatus,durationMs:r.durationMs,attempt:r.attempt}));
 }catch(error){
  entry.status='failed';
  const receipts=(error as any)?.receipts as Data[]|undefined;
  entry.failure={classified:receipts?.at(-1)?.failure??'unknown',code:(error instanceof Error?error.name:'error').slice(0,60)};
 }
 entry.durationMs=Date.now()-started;
 writeFileSync(ledgerPath,JSON.stringify(ledger,null,1));
 console.log(JSON.stringify(entry));
}
const spent=(ledger.entries as Data[]).reduce((s,e)=>s+(e.estimatedUsd||0),0);
ledger.totals={calls:(ledger.entries as Data[]).length,estimatedUsd:Number(spent.toFixed(6)),callsRemaining:4500-(ledger.entries as Data[]).length};
writeFileSync(ledgerPath,JSON.stringify(ledger,null,1));
console.log(JSON.stringify(ledger.totals));
