import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

/**
 * I-GMAIL/I-DRIVE/I-NOTION/I-GITHUB/I-VAULT activation evidence: a clear owner
 * personal-source request reaches the real adapter (provider request or saved
 * document index) through the real ask() path even when the router is
 * unavailable, returns no tool call, or labels the turn as a direct reply or a
 * contextless answer. Assertions are on provider requests and the evidence
 * handed to synthesis, never on a parser match alone.
 */
const environment:Data={OPENAI_API_KEY:'regression-key',TOKEN_ENCRYPTION_KEY:btoa('e'.repeat(32)),SITE_ORIGIN:'https://oron.example',MODEL_FIRST_ROUTER:'true'};
(globalThis as unknown as Data).__oronLanesEnv=environment;
registerHooks({
 resolve(specifier,context,next){
  if(specifier==='cloudflare:workers')return {url:'oron-lanes:env',shortCircuit:true};
  if(specifier==='@/app/chatgpt-auth')return {url:'oron-lanes:identity',shortCircuit:true};
  if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);
  return next(specifier,context);
 },
 load(url,context,next){
  if(url==='oron-lanes:env')return {format:'module',source:'export const env=globalThis.__oronLanesEnv;',shortCircuit:true};
  if(url==='oron-lanes:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};
  return next(url,context);
 }
});
const {ask}=await import('../lib/oron/agent.ts');
const {seal}=await import('../lib/oron/store.ts');
const {INTEGRATION_OPERATIONS,operationForModule}=await import('../lib/oron/integration-operations.ts');
const {WORKFLOW_MODULES}=await import('../lib/oron/workflow-contracts.ts');

type Statement={bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type Context={after:(fn:()=>void)=>void;mock:{timers:{enable:(options:{apis:('Date')[];now:number})=>void}}};
type RouterMode='reply_directly'|'answer_with_context'|'malformed'|'server_error'|'network'|'wrong_provider'|'prepare_external_action'|'check_action_status'|'cancel_action'|'prepare_calendar_booking'|'foreign_providers'|'personal_sources';
const NOW=Date.UTC(2026,9,20,11,27);
const reply={summary:'Evidence received.',sections:[],sources:[],followUp:null};
const model=(value:unknown)=>Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}],usage:{input_tokens:31,output_tokens:11}});
const gmailMessage=(id:string,subject:string,body:string)=>Response.json({id,threadId:'thread-'+id,internalDate:String(NOW-86_400_000),payload:{mimeType:'text/plain',headers:[{name:'Subject',value:subject},{name:'From',value:'billing@acme.example'},{name:'Date',value:'19 October 2026'}],body:{data:btoa(body)}}});

function fixture(t:Context,options:{router?:RouterMode;modelFirst?:boolean;apiKey?:boolean}={}){
 t.mock.timers.enable({apis:['Date'],now:NOW});
 const priorMode=environment.MODEL_FIRST_ROUTER,priorKey=environment.OPENAI_API_KEY;
 environment.MODEL_FIRST_ROUTER=options.modelFirst===false?'false':'true';
 if(options.apiKey===false)delete environment.OPENAI_API_KEY;
 t.after(()=>{environment.MODEL_FIRST_ROUTER=priorMode;environment.OPENAI_API_KEY=priorKey;});
 const sqlite=new DatabaseSync(':memory:');
 t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({bind:(...bound)=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:Statement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const objects=new Map<string,Uint8Array>();
 environment.BUCKET={put:async(key:string,bytes:Uint8Array)=>{objects.set(key,Uint8Array.from(bytes));},get:async(key:string)=>{const bytes=objects.get(key);return bytes?{arrayBuffer:async()=>Uint8Array.from(bytes).buffer}:null;},delete:async()=>undefined,list:async({prefix}:{prefix:string})=>({objects:[...objects.keys()].filter(key=>key.startsWith(prefix)).map(key=>({key})),truncated:false})};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 const requests:{url:URL;body:Data|null}[]=[];
 const synthesisInputs:string[]=[];
 const drive={files:[] as {id:string;name:string;mimeType:string;text:string}[]};
 const mail={messages:[] as {id:string;subject:string;body:string}[]};
 globalThis.fetch=async(input,init)=>{
  const url=new URL(String(input));const body=typeof init?.body==='string'?JSON.parse(init.body) as Data:null;requests.push({url,body});
  if(url.hostname==='api.openai.com'){
   assert.equal(environment.MODEL_FIRST_ROUTER==='true'||!(body?.tools),true,'the zero-router path never consults the router');
   if(body?.tool_choice==='required'&&Array.isArray(body.tools)){
    const mode=options.router??'answer_with_context';
    if(mode==='network')throw new TypeError('fetch failed');
    if(mode==='server_error')return new Response('{}',{status:500});
    if(mode==='malformed')return Response.json({output:[{type:'message',content:'?'}]});
    const call=mode==='prepare_external_action'?{name:'prepare_external_action',arguments:{kind:'email',request:'send the Acme invoice to Sam'}}:mode==='check_action_status'?{name:'check_action_status',arguments:{}}:mode==='cancel_action'?{name:'cancel_action',arguments:{}}:mode==='prepare_calendar_booking'?{name:'prepare_calendar_booking',arguments:{contextMode:'continue_event'}}:mode==='foreign_providers'?{name:'search_personal_sources',arguments:{query:'Atlas',providers:['gmail','drive','notion']}}:mode==='personal_sources'?{name:'search_personal_sources',arguments:{query:'Atlas scratch note'}}:mode==='reply_directly'?{name:'reply_directly',arguments:{reply:'sure, here you go'}}:mode==='wrong_provider'?{name:'search_personal_sources',arguments:{query:'Atlas',providers:['gmail']}}:{name:'answer_with_context',arguments:{request:'Summarise what you know'}};
    return Response.json({output:[{type:'function_call',name:call.name,arguments:JSON.stringify(call.arguments)}],usage:{input_tokens:9,output_tokens:3}});
   }
   if((body?.tool_choice as Data|undefined)?.name==='classify_action_turn')return Response.json({output:[{type:'function_call',name:'classify_action_turn',arguments:JSON.stringify({intent:'none',kind:null})}]});
   if((body?.text as Data|undefined)&&((body!.text as Data).format as Data|undefined)?.name==='gmail_queries')return model({queries:['Acme invoice']});
   synthesisInputs.push(typeof body?.input==='string'?body.input:JSON.stringify(body?.input??''));
   return model(reply);
  }
  if(url.hostname==='gmail.googleapis.com'){
   if(url.pathname.endsWith('/messages'))return Response.json({messages:mail.messages.map(item=>({id:item.id}))});
   const id=url.pathname.split('/').pop()!;const item=mail.messages.find(message=>message.id===id);
   return item?gmailMessage(item.id,item.subject,item.body):new Response('{}',{status:404});
  }
  if(url.hostname==='www.googleapis.com'&&url.pathname==='/drive/v3/files')return Response.json({files:drive.files.map(({id,name,mimeType})=>({id,name,mimeType,modifiedTime:'2026-10-19T10:00:00.000Z',webViewLink:`https://docs.google.com/document/d/${id}/edit`}))});
  if(url.hostname==='www.googleapis.com'&&/^\/drive\/v3\/files\/[^/]+$/.test(url.pathname)){const file=drive.files.find(item=>item.id===url.pathname.split('/').pop());return file?Response.json({id:file.id,name:file.name,mimeType:file.mimeType,modifiedTime:'2026-10-19T10:00:00.000Z',webViewLink:`https://docs.google.com/document/d/${file.id}/edit`}):new Response('{}',{status:404});}
  if(url.hostname==='www.googleapis.com'&&/^\/drive\/v3\/files\/[^/]+\/export$/.test(url.pathname)){const file=drive.files.find(item=>item.id===url.pathname.split('/')[4]);return new Response(file?.text??'',{headers:{'content-type':'text/plain'}});}
  throw new Error('Unexpected request '+url.href);
 };
 const insert=(id:string,kind:string,data:Data,at=NOW-60_000)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify({...data,createdAt:at,updatedAt:at}),at,at);
 const connect=async()=>{sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('google-token','owner'),googleExpires:NOW+3_600_000,googleScopes:['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/drive.readonly'],googleConnectionId:'google-connection',timeZone:'Europe/London'}));insert('conversation','conversation',{title:'Lanes',preview:'',messageCount:0});};
 const providerRequests=(host:RegExp)=>requests.filter(item=>host.test(item.url.href));
 const routerCalls=()=>requests.filter(item=>item.url.hostname==='api.openai.com'&&item.body?.tool_choice==='required').length;
 const actionCount=()=>(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='action'").get() as {n:number}).n;
 return {sqlite,insert,connect,requests,synthesisInputs,drive,mail,providerRequests,routerCalls,actionCount};
}
const ROUTER_MODES:[string,RouterMode|null,boolean][]=[['router labels answer_with_context','answer_with_context',true],['router labels reply_directly','reply_directly',true],['router returns no tool call','malformed',true],['router 5xx','server_error',true],['router network failure','network',true],['no router (MODEL_FIRST_ROUTER=false)',null,false]];

for(const [label,router,modelFirst] of ROUTER_MODES){
 test(`I-GMAIL-01 (${label}): "return my latest Acme invoice email" searches the owner mailbox for Acme invoices and cites the exact message`,async t=>{
  const f=fixture(t,{router:router??undefined,modelFirst});await f.connect();
  f.insert('gmail-source','source',{provider:'gmail',title:'Mailbox',content:'',status:'ready',accessStatus:'available',revision:1});
  f.mail.messages=[{id:'acme-inv-0042',subject:'Acme invoice #0042',body:'Invoice 0042 for October: £1,200 due 30 October 2026.'}];
  const result=await ask('owner','return my latest Acme invoice email',false,undefined,'conversation');
  const list=f.providerRequests(/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages\?/);
  assert.ok(list.length>=1,`${label}: Gmail history search was invoked`);
  assert.match(decodeURIComponent(list[0].url.searchParams.get('q')||''),/acme/i,'the Gmail query carries the owner’s Acme term');
  assert.ok(f.providerRequests(/\/messages\/acme-inv-0042/).length>=1,'the matching message body was read');
  assert.ok(f.synthesisInputs.some(input=>/Invoice 0042/.test(input)),'the mail body is the evidence handed to synthesis');
  // A transient router failure (5xx or network) gets one bounded retry before the deterministic fallback.
  assert.equal(f.actionCount(),0);assert.ok(f.routerCalls()<=(router==='server_error'||router==='network'?2:1));assert.equal(result.completion.checks.length>=0,true);
 });
}

for(const [label,router,modelFirst] of ROUTER_MODES){
 test(`I-DRIVE-01 (${label}): "from my Drive file Q3 Plan what is the launch date" resolves the named file live in Drive`,async t=>{
  const f=fixture(t,{router:router??undefined,modelFirst});await f.connect();
  f.insert('drive-source','source',{provider:'drive',title:'Selected Drive files',content:'',status:'ready',accessStatus:'available',revision:1,docSyncToken:'drive-sync',indexTruncated:false,selection:{mimeTypes:['application/vnd.google-apps.document']}});
  f.drive.files=[{id:'1Q3PlanFileId_abcdefghijklmnopqrstuv',name:'Q3 Plan',mimeType:'application/vnd.google-apps.document',text:'Q3 Plan\nLaunch date: 12 November 2026.'}];
  await ask('owner','from my Drive file Q3 Plan what is the launch date',false,undefined,'conversation');
  const list=f.providerRequests(/\/drive\/v3\/files\?/);
  assert.ok(list.length>=1,`${label}: Drive lookup was invoked`);
  assert.match(decodeURIComponent(list[0].url.searchParams.get('q')||''),/Q3 Plan/,'the Drive query names the exact file');
  assert.ok(f.providerRequests(/\/drive\/v3\/files\/1Q3PlanFileId_abcdefghijklmnopqrstuv\/export/).length>=1,'the named file body was exported');
  assert.ok(f.synthesisInputs.some(input=>/12 November 2026/.test(input)),'the file text is the evidence handed to synthesis');
  assert.equal(f.actionCount(),0);
 });
}

for(const [label,router,modelFirst] of ROUTER_MODES){
 test(`I-NOTION-01 (${label}): "from my Notion Roadmap what does Risks say" reads the saved Roadmap page section`,async t=>{
  const f=fixture(t,{router:router??undefined,modelFirst});await f.connect();
  f.insert('notion-source','source',{provider:'notion',title:'Roadmap',status:'ready',accessStatus:'available',revision:1,docSyncToken:'nonce',indexTruncated:false,url:'https://www.notion.so/roadmap'});
  f.insert('roadmap-document','source-document',{sourceId:'notion-source',parentRevision:1,syncToken:'nonce',provider:'notion',title:'Roadmap',url:'https://www.notion.so/roadmap',content:'Roadmap\n\nRisks\nVendor delay on the Atlas sensor could slip the launch by two weeks.\n\nMilestones\nBeta in November.'});
  await ask('owner','from my Notion Roadmap what does Risks say',false,undefined,'conversation');
  assert.ok(f.synthesisInputs.some(input=>/Vendor delay on the Atlas sensor/.test(input)),`${label}: the saved Roadmap text is the evidence handed to synthesis`);
  assert.ok(f.synthesisInputs.some(input=>/notion\.so\/roadmap/.test(input)),'the exact Notion page is the cited source');
  assert.equal(f.providerRequests(/api\.notion\.com/).length,0,'no live Notion write or unscoped read');
  assert.equal(f.actionCount(),0);
 });
}

for(const [label,router,modelFirst] of ROUTER_MODES){
 test(`I-GITHUB-01 (${label}): "auth issues in the selected repo" searches the selected repository's saved documents`,async t=>{
  const f=fixture(t,{router:router??undefined,modelFirst});await f.connect();
  f.insert('github-source','source',{provider:'github',repo:'acme/platform',title:'acme/platform',url:'https://github.com/acme/platform',status:'ready',accessStatus:'available',revision:1,docSyncToken:'gh',indexTruncated:false});
  f.insert('gh-issue-41','source-document',{sourceId:'github-source',parentRevision:1,syncToken:'gh',provider:'github',title:'Issue #41: auth middleware rejects refreshed tokens',url:'https://github.com/acme/platform/issues/41',content:'Issue #41 auth: the auth middleware rejects refreshed tokens after rotation (open).'});
  f.insert('gh-readme','source-document',{sourceId:'github-source',parentRevision:1,syncToken:'gh',provider:'github',title:'README',url:'https://github.com/acme/platform/blob/main/README.md',content:'Platform README. Build with pnpm.'});
  await ask('owner','auth issues in the selected repo',false,undefined,'conversation');
  assert.ok(f.synthesisInputs.some(input=>/auth middleware rejects refreshed tokens/.test(input)),`${label}: the repository issue document is the evidence handed to synthesis`);
  assert.ok(f.synthesisInputs.some(input=>/github\.com\/acme\/platform\/issues\/41/.test(input)),'the exact issue URL is cited');
  assert.equal(f.providerRequests(/api\.github\.com/).length,0,'no unscoped live GitHub call');
  assert.equal(f.actionCount(),0);
 });
}

for(const [label,router,modelFirst] of [...ROUTER_MODES,['router picks the wrong provider (gmail only)','wrong_provider',true] as [string,RouterMode,boolean]]){
 test(`I-VAULT-01 (${label}): "search my Second Brain vault for Atlas" reads the vault note although vault is a manual note source`,async t=>{
  const f=fixture(t,{router:router??undefined,modelFirst});await f.connect();
  f.insert('vault-atlas','source',{provider:'note',origin:'vault',reference:'vault:Atlas.md',title:'Atlas',content:'Atlas: the sensor vendor evaluation. Decision pending on calibration drift.',status:'ready',accessStatus:'available',revision:1,syncMode:'manual'});
  f.insert('vault-other','source',{provider:'note',origin:'vault',reference:'vault:Groceries.md',title:'Groceries',content:'Milk, eggs.',status:'ready',accessStatus:'available',revision:1,syncMode:'manual'});
  await ask('owner','search my Second Brain vault for Atlas',false,undefined,'conversation');
  assert.ok(f.synthesisInputs.some(input=>/sensor vendor evaluation/.test(input)),`${label}: the Atlas vault note is the evidence handed to synthesis`);
  assert.equal(f.providerRequests(/googleapis|notion|github/).length,0,'a vault read touches no external provider');
  assert.equal(f.actionCount(),0);
 });
}

test('I-GMAIL-02 an expired Google token during the Acme search is reported, never fabricated, and no action is created',async t=>{
 const f=fixture(t,{router:'answer_with_context'});await f.connect();
 f.insert('gmail-source','source',{provider:'gmail',title:'Mailbox',content:'',status:'ready',accessStatus:'available',revision:1});
 const original=globalThis.fetch;
 globalThis.fetch=async(input,init)=>{const url=new URL(String(input));if(url.hostname==='gmail.googleapis.com'){f.requests.push({url,body:null});return new Response('{"error":{"code":401}}',{status:401});}return original(input,init);};
 // Current contract: a revoked/expired Gmail connection fails the turn closed with a reconnect error (no saved answer, no fabricated mail).
 await assert.rejects(ask('owner','return my latest Acme invoice email',false,undefined,'conversation'),/revoked|reconnect/i);
 assert.ok(f.providerRequests(/gmail\.googleapis\.com/).length>=1,'Gmail was attempted');
 assert.ok(!f.synthesisInputs.some(input=>/Invoice 0042/.test(input)),'nothing was synthesised from a failed read');
 assert.equal(f.actionCount(),0);assert.equal((f.sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='message'").get() as {n:number}).n,0,'no answer turn is saved');
});

test('thanks and capability questions never touch a provider',async t=>{
 const f=fixture(t,{router:'reply_directly'});await f.connect();
 f.insert('gmail-source','source',{provider:'gmail',title:'Mailbox',content:'',status:'ready',accessStatus:'available',revision:1});
 f.mail.messages=[{id:'m1',subject:'Hello',body:'Hi'}];
 const thanks=await ask('owner','thanks!',false,undefined,'conversation');
 assert.equal(thanks.route.reason,'deterministic_social_reply');
 assert.equal(f.providerRequests(/googleapis\.com/).length,0);
 assert.equal(f.providerRequests(/api\.openai\.com/).length,0,'a bare thanks needs no model call');
 const chat=await ask('owner','haha that was a long day',false,undefined,'conversation');
 assert.equal(chat.route.reason,'model_selected_direct_reply','other social chat still goes through the router');
});

test('a capabilities question never touches a provider',async t=>{
 const g=fixture(t,{router:'answer_with_context'});await g.connect();
 g.insert('gmail-source','source',{provider:'gmail',title:'Mailbox',content:'',status:'ready',accessStatus:'available',revision:1});
 await ask('owner','what can you do?',false,undefined,'conversation');
 assert.equal(g.providerRequests(/googleapis\.com/).length,0,'a capabilities question performs no provider read');
});

test('every provider workflow module and every action kind resolves to one registered integration operation with a matching side-effect kind',()=>{
 for(const [id,contract] of Object.entries(WORKFLOW_MODULES)){
  const operation=operationForModule(id);
  if(contract.capability.startsWith('reasoning.')){assert.equal(operation,null,id);continue;}
  assert.ok(operation,`${id} is registered`);
  assert.equal(operation!.kind==='write',contract.sideEffect==='external',id);
  if(contract.sideEffect==='external')assert.equal(operation!.approval,'owner_review',id);
 }
 assert.equal(INTEGRATION_OPERATIONS['browser.form.submit_owned'].approval,'owner_review_owned_fixture');
 assert.equal(INTEGRATION_OPERATIONS['browser.form.fill'].approval,'owner_review');
 assert.ok(Object.values(INTEGRATION_OPERATIONS).every(operation=>operation.kind==='read'?operation.approval==='none':operation.approval!=='none'||operation.id==='telegram.reply'));
});

// ---- Review findings on e5a1515 (R-1 admission before control labels, R-2 pending-event detour, R-3 narrowing) ----
const {conversationStore}=await import('../lib/oron/conversations.ts');
async function pendingLanesCreate(){
 const chats=conversationStore((globalThis as unknown as Data).__oronLanesEnv.DB as never);
 const conversation=await chats.defaultConversation('owner');
 const request='Add Team lunch to my calendar';
 await chats.append('owner',conversation.id,request,{summary:'What should I call the event?',sections:[],sources:[],followUp:null},{actionIntent:{request,status:'needs_input'},completion:{status:'needs_input',checks:[],limitations:[]},sourceIds:[],sourceRevisions:[]});
 const pendingTurn=async()=>(await chats.messages('owner',conversation.id,null,50))!.messages.find((turn:Data)=>(turn.actionIntent as Data|undefined)?.request===request) as Data|undefined;
 return {conversation,request,pendingTurn,chats};
}
function seedAll(f:ReturnType<typeof fixture>){
 f.insert('gmail-source','source',{provider:'gmail',title:'Mailbox',content:'',status:'ready',accessStatus:'available',revision:1});
 f.insert('drive-source','source',{provider:'drive',title:'Selected Drive files',content:'',status:'ready',accessStatus:'available',revision:1,docSyncToken:'drive-sync',indexTruncated:false,selection:{mimeTypes:['application/vnd.google-apps.document']}});
 f.insert('notion-source','source',{provider:'notion',title:'Roadmap',status:'ready',accessStatus:'available',revision:1,docSyncToken:'nonce',indexTruncated:false,url:'https://www.notion.so/roadmap'});
 f.insert('roadmap-document','source-document',{sourceId:'notion-source',parentRevision:1,syncToken:'nonce',provider:'notion',title:'Roadmap',url:'https://www.notion.so/roadmap',content:'Roadmap\n\nRisks\nNOTION_RISKS vendor delay on the Atlas sensor could slip the launch.'});
 f.insert('github-source','source',{provider:'github',repo:'acme/platform',title:'acme/platform',url:'https://github.com/acme/platform',status:'ready',accessStatus:'available',revision:1,docSyncToken:'gh',indexTruncated:false});
 f.insert('gh-issue-41','source-document',{sourceId:'github-source',parentRevision:1,syncToken:'gh',provider:'github',title:'Issue #41: auth middleware rejects refreshed tokens',url:'https://github.com/acme/platform/issues/41',content:'Issue #41 auth: GITHUB_AUTH the auth middleware rejects refreshed tokens after rotation (open).'});
 f.insert('vault-atlas','source',{provider:'note',origin:'vault',reference:'vault:Atlas.md',title:'Atlas',content:'Atlas: VAULT_ATLAS the sensor vendor evaluation.',status:'ready',accessStatus:'available',revision:1,syncMode:'manual'});
 f.insert('plain-note','source',{provider:'note',origin:'note',title:'Atlas scratch',content:'Atlas scratch: PLAIN_ATLAS not in the vault.',status:'ready',accessStatus:'available',revision:1});
 f.mail.messages=[{id:'acme-inv-0042',subject:'Acme invoice #0042',body:'Invoice 0042: MAIL_ACME £1,200 due 30 October 2026.'}];
 f.drive.files=[{id:'1Q3PlanFileId_abcdefghijklmnopqrstuv',name:'Q3 Plan',mimeType:'application/vnd.google-apps.document',text:'Q3 Plan\nLaunch date: DRIVE_Q3 12 November 2026.'}];
}
const PROBES:[string,string,RegExp,RegExp,RegExp|null][]=[
 ['gmail','return my latest Acme invoice email',/MAIL_ACME/,/DRIVE_Q3|NOTION_RISKS|GITHUB_AUTH|VAULT_ATLAS|PLAIN_ATLAS/,/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/messages/],
 ['drive','from my Drive file Q3 Plan what is the launch date',/DRIVE_Q3/,/MAIL_ACME|NOTION_RISKS|GITHUB_AUTH|VAULT_ATLAS|PLAIN_ATLAS/,/drive\/v3\/files\/1Q3PlanFileId_abcdefghijklmnopqrstuv\/export/],
 ['notion','from my Notion Roadmap what does Risks say',/NOTION_RISKS/,/MAIL_ACME|DRIVE_Q3|GITHUB_AUTH|VAULT_ATLAS|PLAIN_ATLAS/,null],
 ['github','auth issues in the selected repo',/GITHUB_AUTH/,/MAIL_ACME|DRIVE_Q3|NOTION_RISKS|VAULT_ATLAS|PLAIN_ATLAS/,null],
 ['vault','search my Second Brain vault for Atlas',/VAULT_ATLAS/,/MAIL_ACME|DRIVE_Q3|NOTION_RISKS|GITHUB_AUTH|PLAIN_ATLAS/,null],
];
const CONTROL_LABELS:[string,RouterMode|null,boolean][]=[['prepare_external_action','prepare_external_action',true],['check_action_status','check_action_status',true],['cancel_action','cancel_action',true],['prepare_calendar_booking','prepare_calendar_booking',true],['malformed','malformed',true],['server_error','server_error',true],['no router',null,false]];
for(const [provider,probe,own,foreign,request] of PROBES)for(const [label,router,modelFirst] of CONTROL_LABELS){
 test(`R-1 ${provider} × ${label} with a pending create: exactly the typed ${provider} read, zero actions/control mutation, the create prompt stays paused and intact`,async t=>{
  const f=fixture(t,{router:router??undefined,modelFirst});await f.connect();seedAll(f);
  const {conversation,pendingTurn,chats}=await pendingLanesCreate();
  const before=await pendingTurn();
  const result=await ask('owner',probe,false,undefined,conversation.id);
  assert.ok(f.synthesisInputs.some(input=>own.test(input)),`${provider} evidence handed to synthesis`);
  assert.ok(!f.synthesisInputs.some(input=>foreign.test(input)),'no foreign provider evidence');
  if(request)assert.equal(f.providerRequests(request).length>=1,true,'the provider adapter actually ran');
  if(provider!=='gmail')assert.equal(f.providerRequests(/gmail\.googleapis\.com/).length,0,'Gmail is not read');
  if(provider!=='drive')assert.equal(f.providerRequests(/drive\/v3/).length,0,'Drive is not read');
  assert.equal(f.actionCount(),0,'no action/draft row');
  const readTurn=(await chats.messages('owner',conversation.id,null,50))!.messages.filter((turn:Data)=>turn.role==='assistant').pop() as Data;
  assert.equal(readTurn.id,result.id,'the read answer is the newest assistant turn');
  assert.equal(readTurn.actionIntent,undefined,'the read never becomes the event');
  assert.deepEqual(readTurn.pausedEvent,{v:1,eventTurnId:before?.id},'the read is a paused detour of the pending create');
  assert.notEqual((readTurn.completion as Data|undefined)?.status,'needs_input','the read is not an action clarification');
  const after=await pendingTurn();
  assert.deepEqual(after?.actionIntent,before?.actionIntent,'the pending create prompt is unchanged');
  assert.equal(f.providerRequests(/api\.openai\.com/).filter(item=>(item.body?.tool_choice as Data|undefined)?.name==='classify_action_turn').length,0,'no classifier/control call');
 });
}
test('R-2 resume: after the paused Drive read the next plain answer continues the pending create (no new read, no second event)',async t=>{
 const f=fixture(t,{modelFirst:false});await f.connect();seedAll(f);
 const {conversation,pendingTurn,chats}=await pendingLanesCreate();
 await ask('owner','from my Drive file Q3 Plan what is the launch date',false,undefined,conversation.id);
 const exportsBefore=f.providerRequests(/drive\/v3\/files\/1Q3PlanFileId_abcdefghijklmnopqrstuv\/export/).length;
 assert.equal(exportsBefore,1,'the Drive read ran once');
 const resumed=await ask('owner','Team lunch, Friday at noon for an hour',false,undefined,conversation.id);
 assert.equal(f.providerRequests(/drive\/v3\/files\/1Q3PlanFileId_abcdefghijklmnopqrstuv\/export/).length,exportsBefore,'no second Drive read on resumption');
 assert.match(String(resumed.route.reason),/calendar/,'the next answer continues the calendar event, not the read');
 const latest=(await chats.messages('owner',conversation.id,null,50))!.messages.filter((turn:Data)=>turn.role==='assistant').pop() as Data;
 assert.ok(/Team lunch/.test(JSON.stringify(latest.actionIntent??latest.booking??latest.content)),'the resumed event keeps the original request');
 assert.ok(!/Q3 Plan|launch date/i.test(JSON.stringify(latest.actionIntent??'')),'the read question never enters the event');
 assert.ok(await pendingTurn(),'the original prompt turn is retained');
});
test('R-3 narrow never union: model names gmail/drive/notion for a vault request — only vault-origin notes, zero foreign calls, plain notes excluded',async t=>{
 const f=fixture(t,{router:'foreign_providers'});await f.connect();seedAll(f);
 await ask('owner','search my Second Brain vault for Atlas',false,undefined,'conversation');
 assert.equal(f.providerRequests(/googleapis|notion|github/).length,0);
 assert.ok(f.synthesisInputs.some(input=>/VAULT_ATLAS/.test(input)));
 assert.ok(!f.synthesisInputs.some(input=>/MAIL_ACME|DRIVE_Q3|NOTION_RISKS|GITHUB_AUTH|PLAIN_ATLAS/.test(input)));
});
test('R-3 narrow never union: model names gmail/drive/notion for a GitHub request — selected repo evidence only, no Gmail/Drive request',async t=>{
 const f=fixture(t,{router:'foreign_providers'});await f.connect();seedAll(f);
 await ask('owner','auth issues in the selected repo',false,undefined,'conversation');
 assert.equal(f.providerRequests(/googleapis/).length,0);
 assert.ok(f.synthesisInputs.some(input=>/GITHUB_AUTH/.test(input)));
 assert.ok(!f.synthesisInputs.some(input=>/MAIL_ACME|DRIVE_Q3|NOTION_RISKS|VAULT_ATLAS|PLAIN_ATLAS/.test(input)));
});

// ---- B2(4): ordinary notes stay available to normal search; a typed provider with zero/revoked evidence never falls back to foreign evidence ----
test('B2-4 an ordinary origin:note remains available to a normal (non-vault) saved-sources search, with the model router and with no router',async t=>{
 const f=fixture(t,{router:'personal_sources'});await f.connect();seedAll(f);
 await ask('owner','what did I write in my Atlas scratch note?',false,undefined,'conversation');
 assert.ok(f.synthesisInputs.some(input=>/PLAIN_ATLAS/.test(input)),'the plain note is normal saved evidence (router)');
});
test('B2-4 an ordinary origin:note remains available to a normal question with no router',async t=>{
 const f=fixture(t,{modelFirst:false});await f.connect();seedAll(f);
 await ask('owner','what did I write in my Atlas scratch note?',false,undefined,'conversation').catch(()=>null);
 assert.ok(f.synthesisInputs.some(input=>/PLAIN_ATLAS/.test(input)),'the plain note is normal saved evidence (no router)');
});
test('B2-4 typed vault request with no vault-origin notes: zero evidence, no fallback to plain notes or foreign providers, no provider calls',async t=>{
 const f=fixture(t,{router:'foreign_providers'});await f.connect();seedAll(f);
 f.sqlite.prepare('DELETE FROM records WHERE id=?').run('vault-atlas');
 await ask('owner','search my Second Brain vault for Atlas',false,undefined,'conversation');
 assert.ok(!f.synthesisInputs.some(input=>/PLAIN_ATLAS|MAIL_ACME|DRIVE_Q3|NOTION_RISKS|GITHUB_AUTH/.test(input)),'no fabricated or foreign evidence');
 assert.equal(f.providerRequests(/googleapis|notion|github/).length,0);assert.equal(f.actionCount(),0);
});
test('B2-4 typed Gmail request with a revoked mailbox and populated foreign evidence fails closed: no Drive/Notion/GitHub/vault fallback',async t=>{
 const f=fixture(t,{router:'foreign_providers'});await f.connect();seedAll(f);
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='gmail-source'").run();
 const outcome=await ask('owner','return my latest Acme invoice email',false,undefined,'conversation').then(result=>result.reply.summary).catch(error=>'error:'+String((error as Error).message));
 assert.ok(!f.synthesisInputs.some(input=>/DRIVE_Q3|NOTION_RISKS|GITHUB_AUTH|VAULT_ATLAS|PLAIN_ATLAS/.test(input)),'foreign evidence never substitutes for the typed provider');
 assert.ok(!/MAIL_ACME/.test(outcome),'no fabricated mail');assert.equal(f.providerRequests(/drive\/v3/).length,0);assert.equal(f.actionCount(),0);
});
test('B2-5 an ambiguous named Drive file asks which Q3 Plan is intended, despite tempting foreign evidence',async t=>{
 const f=fixture(t,{router:'foreign_providers'});await f.connect();seedAll(f);
 f.drive.files=[
  {id:'1Q3PlanProduct_abcdefghijklmnop',name:'Q3 Plan',mimeType:'application/vnd.google-apps.document',text:'Q3 Plan\nDRIVE_Q3_PRODUCT launch date: 12 November 2026.'},
  {id:'1Q3PlanFinance_abcdefghijklmnop',name:'Q3 Plan',mimeType:'application/vnd.google-apps.document',text:'Q3 Plan\nDRIVE_Q3_FINANCE launch date: 19 November 2026.'},
 ];
 const result=await ask('owner','from my Drive file Q3 Plan what is the launch date',false,undefined,'conversation');
 assert.match(result.reply.summary,/couple Drive files called “Q3 Plan”/i,'the reply states the target ambiguity');
 assert.match(result.reply.followUp??'',/which one.*title or link/i,'the reply asks for a bounded disambiguator');
 assert.deepEqual(result.reply.sources,[],'no unselected file is cited');
 assert.deepEqual(result.actionIds,[]);assert.equal(f.actionCount(),0,'a read ambiguity never prepares an action');
 assert.ok(!f.synthesisInputs.some(input=>/DRIVE_Q3_PRODUCT|DRIVE_Q3_FINANCE|MAIL_ACME|NOTION_RISKS|GITHUB_AUTH|VAULT_ATLAS|PLAIN_ATLAS/.test(input)),'no ambiguous or foreign content reaches synthesis');
 assert.equal(f.providerRequests(/gmail\.googleapis\.com|api\.notion\.com|api\.github\.com/).length,0,'foreign providers are never substituted');
 assert.equal(f.providerRequests(/\/drive\/v3\/files\/[^/]+\/export/).length,0,'neither ambiguous Drive file is read');
});

/* ---------- Router-free fast paths ---------- */
const persistedTurn=(f:ReturnType<typeof fixture>,content:Data,extra:Data={})=>{
 f.insert('prior-user','message',{conversationId:'conversation',role:'user',content:'earlier message',...extra.user as Data},NOW-120_000);
 f.insert('prior-assistant','message',{conversationId:'conversation',role:'assistant',content,...extra.assistant as Data},NOW-110_000);
};
const mailbox=(f:ReturnType<typeof fixture>)=>{
 f.insert('gmail-source','source',{provider:'gmail',title:'Mailbox',content:'',status:'ready',accessStatus:'available',revision:1});
 f.mail.messages=[{id:'acme-inv-0042',subject:'Acme invoice #0042',body:'Invoice 0042 for October: £1,200 due 30 October 2026.'}];
};

test('admission grammar: only a bounded literal retrieval skips the router',async()=>{
 const {isHighConfidenceSourceRead,routerFreeSourceRead}=await import('../lib/oron/source-read-intent');
 const free=(message:string)=>routerFreeSourceRead(message,isHighConfidenceSourceRead(message));
 for(const message of ['return my latest Acme invoice email','show me my latest emails','check my inbox','Can you please find my unread emails from Dana Lee?','get my latest email about the lease','open the Q3 Plan file in my Drive','find Roadmap in my Notion','look up tax notes in my vault','open my Drive file Q3 Plan','show my emails'])assert.equal(free(message),true,message);
 for(const message of [
  'From my Gmail, subtract the deposit from the invoice amount','multiply the unit quantities from my Gmail','From my Gmail, what is the invoice total minus the deposit','find my emails about the lease and add them up',
  'show me my latest emails then summarize the second one','find the cheapest quote in my inbox','find the longest layover in my Gmail','find the biggest invoice in my Drive','show me my latest highest email','find the earlier draft in my Notion','find total cost in my Drive','get my email about how much rent went up','check my inbox for 3 x 40 invoices',
  'find it in my Drive','open that file in my Drive','actually find Roadmap in my Notion','find Roadmap in my Notion, no the other one','find Roadmap in my Notion and email it to Sam',
  'busca en mi Gmail y suma los importes de las facturas','从我的 Gmail 里把订金从发票金额中减去','trouve la facture dans mon Drive et calcule la TVA','find Fähre tickets in my inbox',
  'what did Dana say in my inbox about the deposit','which of my emails mention Acme','find my latest emails from Dana about the invoice amount due after the deposit',
 ])assert.equal(free(message),false,message);
});

test('an admitted personal read makes zero router calls and records zero router attempts',async t=>{
 const f=fixture(t,{router:'reply_directly'});await f.connect();mailbox(f);
 const result=await ask('owner','return my latest Acme invoice email',false,undefined,'conversation');
 assert.equal(f.routerCalls(),0,'no router call');
 assert.ok(f.providerRequests(/\/messages\/acme-inv-0042/).length>=1,'the mailbox was still read');
 assert.ok(f.synthesisInputs.some(input=>/Invoice 0042/.test(input)),'synthesis still runs on the mail evidence');
 const router=(result.performance as Data).router as Data;
 assert.equal(router.tool,'search_personal_sources');assert.equal(router.attempts,0);assert.deepEqual(router.providers,['gmail']);assert.equal(router.needsCalculation,false);
 assert.equal(f.actionCount(),0);
});

for(const message of ['From my Gmail, subtract the deposit from the invoice amount','multiply the unit quantities from my Gmail','busca en mi Gmail y suma los importes de las facturas']){
 test(`arithmetic over a personal source keeps the router and its needsCalculation: ${message}`,async t=>{
  const f=fixture(t,{router:'personal_sources'});await f.connect();mailbox(f);
  await ask('owner',message,false,undefined,'conversation');
  assert.equal(f.routerCalls(),1,'the ordinary router path ran');
 });
}

test('an admitted read still goes through the router while the assistant is waiting on the owner',async t=>{
 const f=fixture(t,{router:'personal_sources'});await f.connect();mailbox(f);
 persistedTurn(f,{summary:'I found two Acme threads.',sections:[],sources:[],followUp:'Which one did you mean?'});
 await ask('owner','return my latest Acme invoice email',false,undefined,'conversation');
 assert.equal(f.routerCalls(),1);
});

test('a bare greeting or thanks is answered with no model call and a short natural reply',async t=>{
 const f=fixture(t,{router:'reply_directly'});await f.connect();
 const hi=await ask('owner','hi',false,undefined,'conversation');
 assert.equal(hi.reply.summary,'hey');assert.equal(hi.route.reason,'deterministic_social_reply');
 // The reply to a greeting is not a question, so a second greeting is still deterministic and never nags.
 const again=await ask('owner','Hello!',false,undefined,'conversation');
 assert.equal(again.reply.summary,'hey');
 const morning=await ask('owner','good morning',false,undefined,'conversation');
 assert.equal(morning.reply.summary,'morning');
 const thanks=await ask('owner','thanks',false,undefined,'conversation');
 assert.equal(thanks.reply.summary,'anytime');
 for(const reply of [hi,again,morning,thanks]){assert.doesNotMatch(reply.reply.summary,/[.?]$|what do you need/);assert.equal(reply.reply.followUp,null);}
 assert.equal(f.providerRequests(/api\.openai\.com/).length,0);assert.equal(f.actionCount(),0);
});

test('a bare greeting after a persisted question (no needs_input, no actions) keeps the router',async t=>{
 const {awaitingOwnerInput}=await import('../lib/oron/agent');
 // Real persisted shapes: structured content, with the question in the summary or in followUp, and as a JSON string.
 assert.equal(awaitingOwnerInput([{role:'assistant',content:{summary:'Which Dana did you mean?',sections:[],sources:[],followUp:null}}]),true);
 assert.equal(awaitingOwnerInput([{role:'assistant',content:{summary:'I found two.',sections:[],sources:[],followUp:'Which one'}}]),true);
 assert.equal(awaitingOwnerInput([{role:'assistant',content:JSON.stringify({summary:'Send it today?',sections:[],sources:[],followUp:null})}]),true);
 assert.equal(awaitingOwnerInput([{role:'assistant',content:{summary:'Booked',sections:[],sources:[],followUp:null}}]),false);
 assert.equal(awaitingOwnerInput([{role:'assistant',content:{summary:'Draft’s ready',sections:[],sources:[],followUp:null},actionIds:['a1']}]),true);
 const f=fixture(t,{router:'reply_directly'});await f.connect();
 persistedTurn(f,{summary:'I found two Acme threads. Which one did you mean?',sections:[],sources:[],followUp:null});
 const result=await ask('owner','hi',false,undefined,'conversation');
 assert.equal(f.routerCalls(),1,'the router sees the greeting together with the open question');
 assert.equal(result.route.reason,'model_selected_direct_reply');
});
