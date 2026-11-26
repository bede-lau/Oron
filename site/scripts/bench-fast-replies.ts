/**
 * Simulated latency benchmark for the fast-reply paths. No network: the model API and Gmail are stubbed in-process
 * with fixed delays, so the numbers show how many calls a turn waits on, not real network or model speed.
 *
 * Run the same file against two checkouts and compare:
 *   node --experimental-loader ./tests/node-loader.mjs scripts/bench-fast-replies.ts
 * Options (env): BENCH_RUNS (default 20), BENCH_ROUTER_MS (300), BENCH_SYNTHESIS_MS (800), BENCH_PROVIDER_MS (40).
 */
import type {Data} from '../lib/oron/store';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const environment:Data={OPENAI_API_KEY:'bench-key',TOKEN_ENCRYPTION_KEY:btoa('b'.repeat(32)),SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'true'};
(globalThis as unknown as Data).__oronBenchEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-bench:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-bench:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-bench:env')return {format:'module',source:'export const env=globalThis.__oronBenchEnv;',shortCircuit:true};
  if(url==='oron-bench:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {ask}=await import('../lib/oron/agent.ts');
const {seal}=await import('../lib/oron/store.ts');

const RUNS=Number(process.env.BENCH_RUNS)||20;
const DELAY={router:Number(process.env.BENCH_ROUTER_MS??300),synthesis:Number(process.env.BENCH_SYNTHESIS_MS??800),provider:Number(process.env.BENCH_PROVIDER_MS??40)};
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const reply={summary:'Evidence received.',sections:[],sources:[],followUp:null};
type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Scenario={name:string;message:string;router:{name:string;arguments:Data};mailbox:boolean};
const SCENARIOS:Scenario[]=[
 {name:'simple chat: greeting',message:'hi',router:{name:'reply_directly',arguments:{reply:'hey'}},mailbox:false},
 {name:'simple chat: thanks',message:'thanks',router:{name:'reply_directly',arguments:{reply:'anytime'}},mailbox:false},
 {name:'personal read: latest invoice email',message:'return my latest Acme invoice email',router:{name:'search_personal_sources',arguments:{query:'Acme invoice',providers:['gmail']}},mailbox:true},
 {name:'complex: arithmetic over Gmail (router kept)',message:'From my Gmail, subtract the deposit from the invoice amount',router:{name:'search_personal_sources',arguments:{query:'invoice deposit',providers:['gmail'],needsCalculation:true}},mailbox:true},
 {name:'fallback: open question (router kept)',message:'what should I focus on this week given my notes',router:{name:'answer_with_context',arguments:{request:'focus this week'}},mailbox:false},
];

async function once(scenario:Scenario){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const counts={router:0,otherModel:0,provider:0,settingsReads:0};
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>{if(/FROM keys/i.test(sql)&&values[0]==='settings:owner')counts.settingsReads++;return (sqlite.prepare(sql).get(...values)??null) as Data|null;},all:async()=>({results:sqlite.prepare(sql).all(...values) as Data[]}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 environment.BUCKET={put:async()=>undefined,get:async()=>null,delete:async()=>undefined,list:async()=>({objects:[],truncated:false})};
 const now=Date.now();
 const insert=(id:string,kind:string,data:Data)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify({...data,createdAt:now-60_000,updatedAt:now-60_000}),now-60_000,now-60_000);
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('google-token','owner'),googleExpires:now+3_600_000,googleScopes:['https://www.googleapis.com/auth/gmail.readonly'],googleConnectionId:'google-connection',timeZone:'Europe/London'}));
 insert('conversation','conversation',{title:'Bench',preview:'',messageCount:0});
 if(scenario.mailbox)insert('gmail-source','source',{provider:'gmail',title:'Mailbox',content:'',status:'ready',accessStatus:'available',revision:1});
 const original=globalThis.fetch;
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(String(input));const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;
  if(url.hostname==='api.openai.com'){
   if(body?.tool_choice==='required'&&Array.isArray(body.tools)){counts.router++;await sleep(DELAY.router);return Response.json({output:[{type:'function_call',name:scenario.router.name,arguments:JSON.stringify(scenario.router.arguments)}],usage:{input_tokens:9,output_tokens:3}});}
   counts.otherModel++;
   if((body?.tool_choice as Data|undefined)?.name==='classify_action_turn'){await sleep(DELAY.router);return Response.json({output:[{type:'function_call',name:'classify_action_turn',arguments:JSON.stringify({intent:'none',kind:null})}]});}
   if(((body?.text as Data|undefined)?.format as Data|undefined)?.name==='gmail_queries'){await sleep(DELAY.router);return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({queries:['Acme invoice']})}]}],usage:{input_tokens:5,output_tokens:5}});}
   await sleep(DELAY.synthesis);
   return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(reply)}]}],usage:{input_tokens:31,output_tokens:11}});
  }
  if(url.hostname==='gmail.googleapis.com'){
   counts.provider++;await sleep(DELAY.provider);
   if(url.pathname.endsWith('/messages'))return Response.json({messages:[{id:'acme-inv-0042'}]});
   return Response.json({id:'acme-inv-0042',threadId:'thread-1',internalDate:String(now-86_400_000),payload:{mimeType:'text/plain',headers:[{name:'Subject',value:'Acme invoice #0042'},{name:'From',value:'billing@acme.example'},{name:'Date',value:'24 November 2026'}],body:{data:btoa('Invoice 0042: 1,200 GBP due, 200 GBP deposit paid.')}}});
  }
  throw new Error('Unexpected request '+url.href);
 }) as typeof fetch;
 const log=console.info,warn=console.warn,error=console.error;console.info=console.warn=console.error=()=>undefined;
 const started=performance.now();
 try{const result=await ask('owner',scenario.message,false,undefined,'conversation');return {ms:performance.now()-started,counts,model:String((result as Data).model??''),reason:String(((result as Data).route as Data|undefined)?.reason??'')};}
 finally{globalThis.fetch=original;console.info=log;console.warn=warn;console.error=error;sqlite.close();}
}
const quantile=(sorted:number[],q:number)=>sorted[Math.min(sorted.length-1,Math.max(0,Math.ceil(q*sorted.length)-1))];
const rows=[];
for(const scenario of SCENARIOS){
 await once(scenario);// warm-up, not counted
 const samples=[];for(let run=0;run<RUNS;run++)samples.push(await once(scenario));
 const times=samples.map(sample=>sample.ms).sort((a,b)=>a-b),last=samples.at(-1)!;
 rows.push({scenario:scenario.name,runs:RUNS,p50_ms:Math.round(quantile(times,0.5)),p95_ms:Math.round(quantile(times,0.95)),router_calls:last.counts.router,other_model_calls:last.counts.otherModel,provider_requests:last.counts.provider,settings_reads:last.counts.settingsReads,answer_model:last.model,route:last.reason.slice(0,40)});
}
console.log(JSON.stringify({kind:'simulated',note:'in-process stubs with fixed delays; not network or model speed',delays_ms:DELAY,node:process.version,rows},null,1));
