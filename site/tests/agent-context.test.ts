import type {Data} from '../lib/oron/store';
import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';
const environment:Data={OPENAI_API_KEY:'fixture-key',MODEL_FIRST_ROUTER:'false'};(globalThis as unknown as Data).__oronAgentTestEnv=environment;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-agent-test:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-agent-test:identity',shortCircuit:true};if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);return next(specifier,context);},load(url,context,next){if(url==='oron-agent-test:env')return {format:'module',source:'export const env=globalThis.__oronAgentTestEnv;',shortCircuit:true};if(url==='oron-agent-test:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};return next(url,context);}});
const {ask,compileWiki,draftForm}=await import('../lib/oron/agent.ts');
const {ORON_PERSONA}=await import('../lib/oron/persona.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const {saveChatAttachments,drainChatAttachmentCleanups}=await import('../lib/oron/attachments.ts');
const {formsStore}=await import('../lib/oron/forms.ts');
const {seal}=await import('../lib/oron/store.ts');
const {renderAssistantReply}=await import('../lib/oron/format.ts');
type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 environment.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
 const insert=(id:string,kind:string,data:unknown)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,'owner',kind,JSON.stringify(data));
 const objects=new Map<string,Uint8Array>();environment.BUCKET={put:async(key:string,bytes:Uint8Array)=>{objects.set(key,Uint8Array.from(bytes));},get:async(key:string)=>{const bytes=objects.get(key);return bytes?{arrayBuffer:async()=>Uint8Array.from(bytes).buffer}:null;},delete:async(keys:string|string[])=>{for(const key of Array.isArray(keys)?keys:[keys])objects.delete(key);},list:async({prefix}:{prefix:string})=>({objects:[...objects.keys()].filter(key=>key.startsWith(prefix)).map(key=>({key})),truncated:false})};
 const original=globalThis.fetch;t.after(()=>{globalThis.fetch=original;});
 return {sqlite,insert,objects};
}
const reply={summary:'Fixture answer',sections:[],sources:[],followUp:null};
const modelResponse=(value:unknown)=>Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}],usage:{input_tokens:200,output_tokens:40}});
const isActionClassifier=(body:Data)=>Array.isArray(body.tools)&&(body.tools as Data[]).some(tool=>tool.name==='classify_action_turn');
const actionClassifierResponse=()=>Response.json({output:[{type:'function_call',name:'classify_action_turn',call_id:'fixture-classifier',arguments:JSON.stringify({intent:'none',kind:null})}]});
test('a Notion ambiguity follow-up reads only the exact authorized page and preserves the submitted URL',async t=>{
 const {insert,sqlite}=fixture(t);environment.TOKEN_ENCRYPTION_KEY=btoa('0'.repeat(32));
 const page='3feee538-94e2-81dc-a83b-d9c339ce9fbe',compact=page.replaceAll('-',''),url=`https://app.notion.com/p/${compact}`;
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({notionToken:await seal('notion-test-token','owner')}));
 for(const [id,pageId] of [['selected',compact],['different','a'.repeat(32)]])insert(id,'source',{provider:'notion',pageId,title:'Verification notes',status:'ready',accessStatus:'available',revision:2,indexTruncated:true,partial:true,docSyncToken:id});
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 const notionRequests:URL[]=[];
 globalThis.fetch=(async(input,init)=>{
  const target=new URL(String(input));
  if(target.hostname==='api.notion.com'){
   notionRequests.push(target);assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer notion-test-token');
   assert.ok(target.pathname.includes(page),'only the URL-selected page is fetched');
   if(target.pathname.includes('/pages/'))return Response.json({id:page,object:'page',properties:{title:{type:'title',title:[{plain_text:'Verification notes'}]}},last_edited_time:'2026-10-26T10:00:00Z'});
   return Response.json({results:[{object:'block',id:'paragraph',type:'paragraph',has_children:false,paragraph:{rich_text:[{plain_text:'The test note says verified.'}]}}],has_more:false});
  }
  assert.equal(target.hostname,'api.openai.com');const body=JSON.parse(String(init?.body));
  if(isActionClassifier(body))return actionClassifierResponse();
  if(body.text.format.name==='oron_direct_source_reply'){
   const reference=JSON.parse(body.input[0].content);assert.equal(reference.sources[0].freshness,'retrieved live from Notion');assert.match(reference.sources[0].content,/test note says verified/);
   return modelResponse({summary:'The test note says verified.',sections:[],sourceRefs:['S1'],followUp:null});
  }
  return modelResponse(reply);
 }) as typeof fetch;
 const initial=await ask('owner','From my Notion page Verification notes, what is the test note?',false,undefined,'current');
 assert.match(initial.reply.summary,/couple Notion pages/);assert.equal(notionRequests.length,0);
 const next=await ask('owner',url,false,undefined,'current');
 assert.equal(notionRequests.length,2);assert.match(next.reply.summary,/test note says verified/);assert.equal(next.reply.sources[0].url,`https://www.notion.so/${compact}`);
 const turns=sqlite.prepare("SELECT data FROM records WHERE kind='message'").all().map(row=>JSON.parse(String(row.data)));
 assert.ok(turns.some(turn=>turn.role==='user'&&turn.content===url),'the displayed user turn remains the exact URL');
});
test('actual named Drive question reads a unique older live file beyond its saved import and binds its exact citation',async t=>{
 const {insert,sqlite}=fixture(t);environment.TOKEN_ENCRYPTION_KEY=btoa('0'.repeat(32));
 const access=await seal('fixture-drive-access','owner'),refresh=await seal('fixture-drive-refresh','owner');
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:access,googleRefreshToken:refresh,googleExpires:Date.now()+3600000,googleScopes:['https://www.googleapis.com/auth/drive.readonly']}));
 insert('drive','source',{provider:'drive',title:'Drive documents',content:'Latest saved import',status:'ready',revision:2,docSyncToken:'drive-sync',indexTruncated:false,selection:{limit:100,mimeTypes:['application/vnd.google-apps.document']}});
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 const question='In Polaris-Atlas’s daisy-chain pipeline, which engine handles Spatial Warping, and what inputs does it take? Under 35 words; cite the exact Drive document.';
 let modelCalls=0,driveCalls=0,revokeAtModel=false;
 globalThis.fetch=(async(url,init)=>{
  const target=new URL(String(url));
  if(target.hostname==='api.openai.com'){
   modelCalls++;const body=JSON.parse(String(init?.body)),reference=JSON.parse(body.input[0].content);
   assert.equal(body.text.format.name,'oron_direct_source_reply');assert.equal(body.input.at(-1).content,question);
   assert.equal(reference.provider,'drive');assert.equal(reference.sources.length,1);assert.equal(reference.sources[0].freshness,'retrieved live from Google Drive');
   assert.match(reference.sources[0].content,/Entanglement Shader/);assert.equal(reference.sources[0].title,'PRD - Polaris-Atlas (Build 2026)');
   if(revokeAtModel)sqlite.prepare("DELETE FROM keys WHERE key='settings:owner'").run();
   return modelResponse({summary:'Entanglement Shader; inputs are the Mutated Diffusion Map and 3D Mesh Geometry.',sections:[],sourceRefs:['S1'],followUp:null});
  }
  driveCalls++;assert.equal(target.hostname,'www.googleapis.com');assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer fixture-drive-access');
  if(target.pathname==='/drive/v3/files'){
   assert.match(target.searchParams.get('q')!,/fullText contains '"Polaris-Atlas"'/);assert.match(target.searchParams.get('q')!,/mimeType = 'application\/vnd.google-apps.document'/);
   return Response.json({files:[{id:'fixture-polaris',name:'PRD - Polaris-Atlas (Build 2026)',mimeType:'application/vnd.google-apps.document',modifiedTime:'2026-09-01T10:00:00Z',webViewLink:'https://docs.google.com/document/d/fixture-polaris/edit'}]});
  }
  if(target.pathname.endsWith('/export'))return new Response('Spatial Warping: Entanglement Shader. Inputs: Mutated Diffusion Map + 3D Mesh Geometry.');
  return Response.json({id:'fixture-polaris',name:'PRD - Polaris-Atlas (Build 2026)',mimeType:'application/vnd.google-apps.document',modifiedTime:'2026-09-01T10:00:00Z',webViewLink:'https://docs.google.com/document/d/fixture-polaris/edit'});
 }) as typeof fetch;
 const result=await ask('owner',question,false,undefined,'current');
 assert.equal(modelCalls,1);assert.equal(driveCalls,3);assert.equal(result.reply.sources[0].url,'https://docs.google.com/document/d/fixture-polaris/edit');
 const saved=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get(result.id)?.data));assert.deepEqual(saved.sourceIds,['drive']);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source-document'").get()?.count,0,'Live read never silently imports files');
 revokeAtModel=true;await assert.rejects(ask('owner',question,false,undefined,'current'),/Google|Drive|changed|access/);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='message'").get()?.count,2,'Revocation during synthesis prevents a second persisted answer');
});

test('explicit Drive source selection never widens into a live lookup beyond its capture',async t=>{
 const {insert}=fixture(t);insert('drive','source',{provider:'drive',title:'Polaris notes',content:'Saved fact only.',status:'ready',revision:1});insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 let calls=0;globalThis.fetch=(async(url)=>{calls++;assert.equal(String(url),'https://api.openai.com/v1/responses');return modelResponse(reply);}) as typeof fetch;
 await ask('owner','From my Drive file Polaris, what is the engine?',false,['drive'],'current');assert.equal(calls,1);
});
test('actual ask searches older archived Gmail beyond saved import bounds and cites the exact live message',async t=>{
 const {insert,sqlite}=fixture(t);environment.TOKEN_ENCRYPTION_KEY=btoa('0'.repeat(32));
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('fixture-google-only','owner'),googleRefreshToken:await seal('fixture-refresh','owner'),googleExpires:Date.now()+3600000}));
 insert('mail','source',{provider:'gmail',title:'Saved inbox',content:'SAVED_CAPTURE_MUST_NOT_REPLACE_LIVE_EVIDENCE',status:'ready',revision:1,selection:{query:'in:inbox',after:'2026-09-15',limit:100}});insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 let gmailCalls=0,modelCalls=0;
 globalThis.fetch=(async(url,init)=>{
  const target=new URL(String(url));
  if(target.hostname==='api.openai.com'){
   const body=JSON.parse(String(init?.body));modelCalls++;
   if(body.text?.format?.name==='gmail_queries')return modelResponse({queries:['Home Expo after:2024/02/01 before:2024/03/01']});
   const reference=JSON.parse(body.input[0].content);assert.equal(body.text.format.name,'oron_direct_source_reply');assert.equal(reference.provider,'gmail');assert.equal(reference.sources[0].freshness,'retrieved live from Gmail');assert.match(JSON.stringify(reference.sources),/11am–9pm/);assert.ok(!JSON.stringify(reference.sources).includes('SAVED_CAPTURE_MUST_NOT_REPLACE_LIVE_EVIDENCE'));assert.equal(reference.sources[0].ref,'S1');assert.equal(body.tools,undefined);assert.ok(body.instructions.includes(ORON_PERSONA),'Private synthesis receives the current configured voice');assert.match(body.instructions,/Personal shorthand, used lightly/);
   return modelResponse({summary:'11am–9pm.',sections:[],sourceRefs:['S1'],followUp:null});
  }
  assert.equal(target.hostname,'gmail.googleapis.com');gmailCalls++;assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer fixture-google-only');
  if(target.pathname.endsWith('/messages')){assert.match(target.searchParams.get('q')!,/2024/);assert.ok(!target.searchParams.get('q')!.includes('2026'));assert.ok(!target.searchParams.has('labelIds'));return Response.json({messages:[{id:'18deadbeef'}]});}
  return Response.json({id:'18deadbeef',threadId:'thread',internalDate:'1708430400000',payload:{mimeType:'text/plain',headers:[{name:'Subject',value:'Home Expo invitation'},{name:'From',value:'events@example.test'},{name:'Date',value:'20 February 2024'}],body:{data:Buffer.from('Home Expo runs 11am–9pm at Example Centre.').toString('base64url')}}});
 }) as typeof fetch;
 const result=await ask('owner','From my Gmail, what time did the Home Expo invitation in February 2024 list?',true,undefined,'current');assert.equal(result.route.web,false);assert.equal(gmailCalls,2);assert.equal(modelCalls,2);assert.equal(result.reply.sources[0].url,'https://mail.google.com/mail/u/0/#all/18deadbeef');assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='source'").get()?.count,1);assert.ok(!String(sqlite.prepare("SELECT data FROM records WHERE id='mail'").get()?.data).includes('11am'));
});
test('explicit Gmail source selection keeps chat inside the saved capture without any live query',async t=>{
 const {insert}=fixture(t);insert('mail','source',{provider:'gmail',title:'Budget mail',content:'Captured budget is GBP 40.',status:'ready',revision:1});insert('current','conversation',{title:'New chat',preview:'',messageCount:0});let calls=0;
 globalThis.fetch=(async(url,init)=>{const body=JSON.parse(String(init?.body));if(isActionClassifier(body))return actionClassifierResponse();calls++;assert.equal(String(url),'https://api.openai.com/v1/responses');assert.equal(body.text.format.name,'oron_reply');assert.match(body.input[0].content,/Captured budget/);return modelResponse(reply);}) as typeof fetch;
 await ask('owner','From my Gmail capture, what budget is saved?',false,['mail'],'current');assert.equal(calls,1);
});
test('answers retrieve late indexed documents with exact citations and parent provenance',async t=>{
 const {insert,sqlite}=fixture(t);
 insert('mail','source',{title:'Selected messages',content:'Preview ends before the event',status:'ready',revision:4,docSyncToken:'sync',url:'https://mail.google.com/',links:[{title:'Other mail',url:'https://mail.google.com/other'}]});
 insert('event','source-document',{sourceId:'mail',sourceIds:['mail'],parentRevision:4,syncToken:'sync',title:'Buildathon invitation',url:'https://mail.google.com/mail/u/0/#all/event',content:'Buildathon starts on 14 October at 17:30 GMT+1 at Example Space.'});
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body)),reference=JSON.parse(body.input[0].content);assert.equal(reference.sources[0].id,'event');assert.equal(reference.sources[0].sourceId,'mail');assert.match(reference.sources[0].content,/17:30 GMT\+1/);assert.equal(reference.sources[0].url,'https://mail.google.com/mail/u/0/#all/event');return modelResponse({...reply,summary:'14 October, 17:30 GMT+1, Example Space.',sources:[{title:'Buildathon invitation',url:reference.sources[0].url},{title:'Unseen mail',url:'https://mail.google.com/other'}]});}) as typeof fetch;
 const result=await ask('owner','When is the Buildathon?',false,undefined,'current');
 assert.deepEqual(result.reply.sources,[{title:'Buildathon invitation',url:'https://mail.google.com/mail/u/0/#all/event'}]);
 const saved=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get(result.id)?.data));assert.deepEqual(saved.sourceIds,['mail']);assert.equal(saved.sourceRevisions[0].revision,4);
});
test('greetings and unsupported citations do not acquire arbitrary saved-source links',async t=>{
 const {insert}=fixture(t);insert('source','source',{title:'Budget',content:'Annual budget',status:'ready',revision:1,url:'https://example.test/budget'});insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body));assert.deepEqual(JSON.parse(body.input[0].content).sources,[]);return modelResponse({...reply,summary:'Hello.',sources:[{title:'Unrelated budget',url:'https://example.test/budget'}]});}) as typeof fetch;
 const result=await ask('owner','Hello!',false,undefined,'current');assert.deepEqual(result.reply.sources,[]);
});
test('a Gmail-only search with no matches never substitutes another provider, memory, wiki or prior reply',async t=>{
 const {insert,sqlite}=fixture(t);environment.TOKEN_ENCRYPTION_KEY=btoa('0'.repeat(32));sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('fixture-google-only','owner'),googleExpires:Date.now()+3600000}));
 insert('mail','source',{provider:'gmail',title:'Saved mail',content:'Budget imported',status:'ready',revision:1});insert('drive','source',{provider:'drive',title:'Budget',content:'OTHER_PROVIDER_PRIVATE_BUDGET',url:'https://example.test/drive',status:'ready',revision:1});insert('profile','memory',{title:'Budget',content:'MEMORY_PRIVATE_BUDGET'});insert('wiki','wiki-page',{title:'Budget',content:'WIKI_PRIVATE_BUDGET',reviewed:true});insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 globalThis.fetch=(async(url,init)=>{if(new URL(String(url)).hostname==='gmail.googleapis.com')return Response.json({messages:[]});const body=JSON.parse(String(init?.body));if(body.text.format.name==='gmail_queries')return modelResponse({queries:['subject:budget before:2020/01/01']});const reference=JSON.parse(body.input[0].content);assert.equal(reference.gmailSearch.status,'searched');for(const key of ['sources','memories','wiki','previousSessions'])assert.deepEqual(reference[key],[]);assert.ok(!JSON.stringify(body.input).includes('PRIVATE_BUDGET'));return modelResponse({...reply,summary:'No matching email was found in that search.',sources:[{title:'Other budget',url:'https://example.test/drive'}]});}) as typeof fetch;
 const result=await ask('owner','From my emails, what did my budget message before 2020 say?',false,undefined,'current');assert.deepEqual(result.reply.sources,[]);
});
test('indexed document answers reject a parent refresh while the model is pending',async t=>{
 const {insert,sqlite}=fixture(t);insert('source','source',{title:'Notes',content:'Preview',status:'ready',revision:1,docSyncToken:'one'});insert('doc','source-document',{sourceId:'source',sourceIds:['source'],parentRevision:1,syncToken:'one',title:'Buildathon',url:'https://example.test/event',content:'Buildathon event details'});insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body));if(isActionClassifier(body))return actionClassifierResponse();sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2,'$.docSyncToken','two') WHERE id='source'").run();return modelResponse(reply);}) as typeof fetch;
 await assert.rejects(ask('owner','Buildathon?',false,undefined,'current'),/source changed/);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='message'").get()?.count,0);
});
test('actual ask payload enforces selected scope across sources, profile, wiki and full prior sessions',async t=>{
 const {insert,sqlite}=fixture(t);insert('source','source',{title:'Budget',content:'Allowed budget GBP 2400',status:'ready',revision:1});insert('private','source',{title:'Secret',content:'FOREIGN_SOURCE_SECRET',status:'ready',revision:1});insert('profile','memory',{title:'Name',content:'UNSCOPED_PROFILE_SECRET'});insert('wiki','wiki-page',{title:'Wiki',content:'UNSCOPED_WIKI_SECRET',reviewed:true});insert('selected-wiki','wiki-page',{title:'Budget note',content:'Allowed derived budget',reviewed:true,sourceIds:['source']});insert('current','conversation',{title:'New chat',preview:'',messageCount:0});insert('old','conversation',{title:'UNSCOPED_THREAD_TITLE',preview:'',messageCount:2});insert('old-user','message',{conversationId:'old',role:'user',content:'budget UNSCOPED_HISTORY_SECRET',sourceIds:[]});insert('old-answer','message',{conversationId:'old',role:'assistant',content:{summary:'budget allowed earlier evidence'},sourceIds:['source'],sourceRevisions:[{id:'source',revision:1}]});
 let calls=0;globalThis.fetch=(async(url,init)=>{const body=JSON.parse(String(init?.body));if(isActionClassifier(body))return actionClassifierResponse();calls++;assert.equal(String(url),'https://api.openai.com/v1/responses');assert.equal(body.tools,undefined);const payload=JSON.stringify(body.input);for(const secret of ['FOREIGN_SOURCE_SECRET','UNSCOPED_PROFILE_SECRET','UNSCOPED_WIKI_SECRET','UNSCOPED_HISTORY_SECRET','UNSCOPED_THREAD_TITLE'])assert.ok(!payload.includes(secret),secret);assert.match(payload,/Allowed budget/);assert.match(payload,/allowed earlier evidence/);return modelResponse(reply);}) as typeof fetch;
 const result=await ask('owner','What budget did we discuss?',true,['source'],'current');assert.equal(calls,1);assert.equal(result.route.web,false);
 const saved=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.conversationId')='current' AND json_extract(data,'$.role')='assistant'").get()?.data));assert.deepEqual(saved.sourceIds,['source']);assert.equal(saved.unscopedContext,false);assert.deepEqual(saved.wikiIds,['selected-wiki']);
 const outcome=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='task-outcome'").get()?.data));assert.equal(outcome.observableResult.messageId,result.id);assert.deepEqual(outcome.stages,['validate','gather_context','synthesize','validate_and_persist']);assert.deepEqual(outcome.selectedSourceIds,['source']);assert.deepEqual(outcome.usage,{input_tokens:200,output_tokens:40});
});
test('actual answer and wiki completion refuse sources forgotten while the model is pending',async t=>{
 const {insert,sqlite}=fixture(t);insert('source','source',{title:'Budget',content:'Private budget',status:'ready',revision:1});insert('current','conversation',{title:'New chat',preview:'',messageCount:0});globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body));if(isActionClassifier(body))return actionClassifierResponse();sqlite.prepare("DELETE FROM records WHERE id='source'").run();return modelResponse(reply);}) as typeof fetch;await assert.rejects(ask('owner','Budget?',false,['source'],'current'),/revoked/);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='message'").get()?.count,0);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='task-outcome'").get()?.count,0);
 insert('source','source',{provider:'note',title:'Budget',content:'Private budget',status:'ready',revision:1});globalThis.fetch=(async()=>{sqlite.prepare("DELETE FROM records WHERE id='source'").run();return modelResponse({pages:[{title:'Late copied claim',content:'Private budget',evidenceIds:['manual:source'],relatedTitles:[]}]});}) as typeof fetch;await assert.rejects(compileWiki('owner'),/revoked/);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='wiki-page'").get()?.count,0);
});
test('actual form drafting blanks invented identity and its guarded save rejects forgotten profile facts',async t=>{
 const {insert,sqlite}=fixture(t);insert('name','memory',{title:'Name',content:'My confirmed name is Alex.'});globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body));assert.match(body.instructions,/do not use the em dash character/);assert.match(body.instructions,/Preserve punctuation exactly in source titles/);return modelResponse({title:'Event',fields:[{label:'Name',value:'Invented Person'},{label:'Email',value:'invented@example.test'}],notes:[]});}) as typeof fetch;
 const result=await draftForm('owner','https://lu.ma/example',['Name','Email']);assert.deepEqual(result.fields.map((f:{value:string})=>f.value),['','']);assert.deepEqual(result.contextProvenance.memoryIds,['name']);sqlite.prepare("DELETE FROM records WHERE id='name'").run();await assert.rejects(formsStore(environment.DB).saveDraft('owner',{title:result.title,url:'https://lu.ma/example',fields:result.fields,...result.contextProvenance}),/forgotten/);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='draft'").get()?.count,0);
});

test('strict tasks exclude historical uploads and their legacy derived replies, while explicit uploads remain usable and unscoped',async t=>{
 const {insert,sqlite}=fixture(t);insert('source','source',{title:'Budget',content:'Allowed source',status:'ready',revision:1});insert('current','conversation',{title:'New chat',preview:'',messageCount:2});
 const uploaded=await saveChatAttachments('owner','current',[new File(['HISTORICAL_ATTACHMENT_SECRET'],'old.txt',{type:'text/plain'})]);const descriptor={id:uploaded[0].id,name:uploaded[0].name,mimeType:uploaded[0].mimeType,size:uploaded[0].size,url:uploaded[0].url};
 insert('old-upload','message',{conversationId:'current',role:'user',content:'budget historical file',sourceIds:['source'],attachments:[descriptor]});insert('old-upload-answer','message',{conversationId:'current',role:'assistant',content:{summary:'LEGACY_ATTACHMENT_DERIVED_SECRET'},sourceIds:['source']});
 globalThis.fetch=(async(_url,init)=>{const payload=JSON.stringify(JSON.parse(String(init?.body)).input);assert.ok(!payload.includes('LEGACY_ATTACHMENT_DERIVED_SECRET'));assert.ok(!payload.includes('HISTORICAL_ATTACHMENT_SECRET'));assert.ok(!payload.includes('input_file'));return modelResponse(reply);}) as typeof fetch;
 await ask('owner','What budget?',false,['source'],'current');assert.equal((await conversationStore(environment.DB).search('owner','budget',{selectedSourceIds:['source']})).matches.some(m=>m.message.id==='old-upload'),false);
 const current=await saveChatAttachments('owner','current',[new File(['CURRENT_EXPLICIT_ATTACHMENT'],'new.txt',{type:'text/plain'})]);globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body));assert.ok(body.input.at(-1).content.some((part:Data)=>part.type==='input_text'&&part.text.includes('CURRENT_EXPLICIT_ATTACHMENT')));return modelResponse(reply);}) as typeof fetch;
 const result=await ask('owner','',false,['source'],'current',{},current);const row=sqlite.prepare('SELECT data FROM records WHERE id=?').get(result.id);const saved=JSON.parse(String(row?.data));assert.equal(saved.unscopedContext,true);assert.deepEqual(saved.attachmentIds,[current[0].id]);assert.equal((await conversationStore(environment.DB).search('owner','Fixture answer',{selectedSourceIds:['source']})).matches.some(m=>m.message.id===result.id),false);
});
test('attachment history uses owner-scoped R2 objects and current uploads enforce byte limits',async t=>{
 const {insert}=fixture(t);insert('current','conversation',{title:'New chat',preview:'',messageCount:0});const uploads=await saveChatAttachments('owner','current',[new File(['ALLOWED_HISTORICAL_ATTACHMENT'],'one.txt',{type:'text/plain'})]);await conversationStore(environment.DB).append('owner','current','Read file',reply,{},uploads.map(a=>({id:a.id,name:a.name,mimeType:a.mimeType,size:a.size,url:a.url})));
 globalThis.fetch=(async(_url,init)=>{assert.match(JSON.stringify(JSON.parse(String(init?.body)).input),/ALLOWED_HISTORICAL_ATTACHMENT/);return modelResponse(reply);}) as typeof fetch;await ask('owner','Explain the file',false,undefined,'current');
 const bytes=new Uint8Array(4*1024*1024+1);await assert.rejects(ask('owner','Oversized',false,undefined,'current',{},[{id:crypto.randomUUID(),name:'large.txt',mimeType:'text/plain',size:bytes.length,url:'/api/attachments/large',bytes}]),/4 MB/);
});
test('forgetting profile-derived messages cleans only their upload objects and retries failed R2 cleanup',async t=>{
 const {insert,objects,sqlite}=fixture(t);insert('memory','memory',{title:'Profile',content:'Private'});insert('current','conversation',{title:'New chat',preview:'',messageCount:0});const chats=conversationStore(environment.DB);
 const selected=await saveChatAttachments('owner','current',[new File(['PROFILE_DERIVED_UPLOAD'],'derived.txt',{type:'text/plain'})]),unrelated=await saveChatAttachments('owner','current',[new File(['INDEPENDENT_UPLOAD'],'independent.txt',{type:'text/plain'})]);const descriptors=(items:typeof selected)=>items.map(a=>({id:a.id,name:a.name,mimeType:a.mimeType,size:a.size,url:a.url}));await chats.append('owner','current','Profile question',reply,{memoryIds:['memory']},descriptors(selected));await chats.append('owner','current','Independent question',reply,{},descriptors(unrelated));
 const originalDelete=environment.BUCKET.delete;environment.BUCKET.delete=async()=>{throw new Error('R2 temporarily unavailable');};await chats.forgetMemories('owner',['memory']);assert.equal(objects.size,2);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='attachment-cleanup'").get()?.count,1);assert.equal(await chats.attachment('owner',selected[0].id),null);assert.ok(await chats.attachment('owner',unrelated[0].id));
 environment.BUCKET.delete=originalDelete;await drainChatAttachmentCleanups('owner');assert.equal(objects.size,1);assert.ok([...objects.keys()][0].endsWith(unrelated[0].id));assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='attachment-cleanup'").get()?.count,0);
 await chats.remove('owner','current');assert.equal(objects.size,0);
});


test('late failure logging does not recreate forgotten task context or replace the request error',async t=>{
 const {insert,sqlite}=fixture(t);insert('source','source',{title:'Private budget',content:'Sensitive fact',status:'ready',revision:1});insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 globalThis.fetch=(async()=>{sqlite.prepare("DELETE FROM records WHERE kind IN ('source','task-capture','task-outcome')").run();throw new Error('Fixture transport interrupted');}) as typeof fetch;
 await assert.rejects(ask('owner','Private objective',false,['source'],'current'),/Oron took too long/);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='task-outcome'").get()?.count,0);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='message'").get()?.count,0);
});

test('recorded failures retain only the execution stages actually entered and the original source selection',async t=>{
 const {insert,sqlite}=fixture(t);insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 globalThis.fetch=(async()=>{throw new Error('Fixture transport interrupted');}) as typeof fetch;
 await assert.rejects(ask('owner','Private objective',false,undefined,'current'),/Oron took too long/);
 const outcome=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='task-outcome'").get()?.data));assert.equal(outcome.result,'failure');assert.equal(outcome.selectedSourceIds,null);assert.deepEqual(outcome.stages,['validate','gather_context','synthesize']);assert.deepEqual(outcome.observableResult,{reason:'private_synthesis_timeout_or_network_failure',stages:['validate','gather_context','synthesize']});
});

test('an unreadable model response is recorded as a safe failure before persistence validation',async t=>{
 const {insert,sqlite}=fixture(t);insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 globalThis.fetch=(async()=>new Response('not json',{status:200,headers:{'Content-Type':'text/plain'}})) as typeof fetch;
 await assert.rejects(ask('owner','Private objective',false,undefined,'current'),/unreadable response/);
 const outcome=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='task-outcome'").get()?.data));assert.equal(outcome.result,'failure');assert.equal(outcome.observableResult.reason,'private_synthesis_invalid_response');assert.deepEqual(outcome.stages,['validate','gather_context','synthesize']);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='message'").get()?.count,0);
});

test('briefing prompts disable automatic public research while explicit owner web research remains available',async t=>{
 const {insert}=fixture(t);insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 const calls:Data[]=[];globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body));if(isActionClassifier(body))return actionClassifierResponse();calls.push(body);return modelResponse(reply);}) as typeof fetch;
 const privatePrompt='Today: summarize pending decisions '+JSON.stringify([{title:'Latest PRIVATE_PENDING_DECISION',notes:'Confidential saved item'}]);
 const brief=await ask('owner',privatePrompt,false,undefined,'current',{allowAutoWeb:false});assert.equal(brief.route.web,false);assert.equal(calls.length,1);assert.equal(calls.at(0)?.tools,undefined);
 calls.length=0;const research=await ask('owner','Find the latest public weather report',true,undefined,'current');assert.equal(research.route.web,true);assert.equal(calls.length,2);assert.equal(calls[0]!.tools[0].type,'web_search');assert.ok(!JSON.stringify(calls[0]).includes('PRIVATE_PENDING_DECISION'));
});

test('a restaurant lookup requested from a pending calendar update uses web evidence and preserves the unchanged draft',async t=>{
 const {insert,sqlite}=fixture(t);insert('current','conversation',{title:'Dinner plan',preview:'',messageCount:0});
 const request='Change my dinner time with Kassandra to 5:30pm and set the location to Yakiniku.';
 const start='2026-10-23T17:30:00+01:00',end='2026-10-23T19:00:00+01:00';
 insert('draft-1','action',{payload:{kind:'calendar-update',calendarId:'primary',eventId:'event-1',title:'Bede <> Kassandra',timeZone:'Europe/London',start:new Date(start).toISOString(),end:new Date(end).toISOString(),location:'Yakiniku',previous:{start:'2026-10-23T18:00:00.000Z',end:'2026-10-23T19:30:00.000Z',location:'',etag:'etag-1',updated:'2026-10-20T12:00:00.000Z'}},status:'draft',revision:1,conversationId:'current',sourceRevisions:[],memoryRevisions:[],wikiRevisions:[]});
 await conversationStore(environment.DB).append('owner','current',request,{summary:'Draft ready for review.',sections:[],sources:[],followUp:null},{actionIds:['draft-1'],actionIntent:{request,status:'drafted',actionId:'draft-1'},completion:{status:'approval_required',checks:[],limitations:[]}});
 const followup='Yes but find the location on Google first, confirm with me is it the restaurant I’m looking at with that name';
 const calls:Data[]=[];globalThis.fetch=(async(url,init)=>{
  assert.equal(new URL(String(url)).hostname,'api.openai.com');const body=JSON.parse(String(init?.body));calls.push(body);
  if((body.tools as Data[]|undefined)?.some(tool=>tool.type==='web_search')){
   assert.match(String(body.input),/Yakiniku/);assert.match(String(body.input),/proper business name/i);assert.doesNotMatch(String(body.input),/Kassandra|Bede/);
   return Response.json({output:[{type:'web_search_call',action:{sources:[{title:'Yakiniku Like Soho | Official location',url:'https://yakiniku-like.co.uk/soho-london/'}]}},{type:'message',content:[{type:'output_text',text:'Yakiniku Like Soho is a likely match at 47 Greek St, London W1D 4EE. Is that the one you mean?',annotations:[{title:'Yakiniku Like Soho | Official location',url:'https://yakiniku-like.co.uk/soho-london/'}]}]}]});
  }
  assert.equal(isActionClassifier(body),false,'research detours skip action classification');
  assert.equal(body.tools,undefined,'research detours never invoke action preparation');
  const reference=JSON.parse(body.input[0].content);assert.equal(reference.pendingCalendarReview.status,'unapproved draft; unchanged');assert.equal(reference.pendingCalendarReview.proposedLocation,'Yakiniku');
  return modelResponse({summary:'Yakiniku Like Soho is a likely match at 47 Greek St, London W1D 4EE.',sections:[],sources:[{title:'Yakiniku Like Soho | Official location',url:'https://yakiniku-like.co.uk/soho-london/'}],followUp:null,calendarLocationCandidate:{name:'Yakiniku Like Soho',address:'47 Greek St, London W1D 4EE',url:'https://yakiniku-like.co.uk/soho-london/'}});
 }) as typeof fetch;
 const result=await ask('owner',followup,false,undefined,'current');
 assert.equal(result.route.web,true);assert.equal(result.reply.summary,'I found Yakiniku Like Soho at 47 Greek St, London W1D 4EE. Is that the one?');assert.equal(result.reply.followUp,null);assert.deepEqual(result.actionIds,['draft-1']);assert.deepEqual(result.reply.sources,[{title:'Yakiniku Like Soho | Official location',url:'https://yakiniku-like.co.uk/soho-london/'}]);
 assert.equal(result.completion.status,'needs_input');
 const action=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='draft-1'").get()?.data));assert.equal(action.payload.location,'Yakiniku');assert.equal(action.status,'draft');
 const assistant=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='message' AND json_extract(data,'$.role')='assistant' ORDER BY created_at DESC,id DESC LIMIT 1").get()?.data));assert.deepEqual(assistant.actionIntent.pendingCalendarUpdateLocation,{actionId:'draft-1',revision:1,candidate:{name:'Yakiniku Like Soho',address:'47 Greek St, London W1D 4EE',url:'https://yakiniku-like.co.uk/soho-london/'}});
 assert.equal(calls.length,2);
});

test('trivial replies skip persisted evidence reads and expose numeric timing and cache diagnostics',async t=>{
 const {insert,sqlite}=fixture(t);
 insert('private-source','source',{title:'Private fixture',content:'SOURCE_BODY_MUST_NOT_LOAD',status:'ready',revision:1,docSyncToken:'fixture'});
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 const queries:string[]=[];const originalPrepare=environment.DB.prepare;
 environment.DB.prepare=(sql:string)=>{queries.push(sql);return originalPrepare(sql);};
 globalThis.fetch=(async(_url,init)=>{
  const body=JSON.parse(String(init?.body));assert.deepEqual(body.reasoning,{effort:'low'});assert.match(body.prompt_cache_key,/^[a-f0-9]{64}$/);
  const reference=JSON.parse(body.input[0].content);for(const key of ['sources','memories','wiki','previousSessions'])assert.deepEqual(reference[key],[]);
  return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({...reply,summary:'OK.'})}]}],usage:{input_tokens:120,output_tokens:10,input_tokens_details:{cached_tokens:64,cache_write_tokens:0},output_tokens_details:{reasoning_tokens:2}}});
 }) as typeof fetch;
 const result=await ask('owner','Reply with exactly: OK.',false,undefined,'current');
 assert.equal(result.performance.retrievalSkipped,true);assert.equal(result.performance.cachedInputTokens,64);assert.equal(result.performance.reasoningTokens,2);assert.equal(result.performance.documentCount,0);
 assert.ok(result.performance.phaseTimings.synthesis!>=0);assert.ok(result.performance.phaseTimings.append!>=0);assert.ok(result.performance.phaseTimings.outcome!>=0);
 assert.ok(!queries.some(sql=>sql.includes('json_remove(data')));assert.ok(!queries.some(sql=>sql.includes('JOIN records parent')));
 assert.ok(!JSON.stringify(result.performance).includes('SOURCE_BODY_MUST_NOT_LOAD'));
 const outcome=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE kind='task-outcome'").get()?.data));assert.ok(outcome.phaseTimings.synthesis>=0);
});

test('live Gmail-only requests skip the unused saved-document scan while retaining planner and provider timing',async t=>{
 const {insert,sqlite}=fixture(t);environment.TOKEN_ENCRYPTION_KEY=btoa('0'.repeat(32));
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({googleAccessToken:await seal('fixture-token','owner'),googleExpires:Date.now()+3600000}));
 insert('mail','source',{provider:'gmail',title:'Mail',status:'ready',revision:1,docSyncToken:'one'});
 insert('document','source-document',{sourceId:'mail',parentRevision:1,syncToken:'one',title:'Fixture invitation',content:'Saved fixture',url:'https://example.test/fixture'});
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 const queries:string[]=[];const originalPrepare=environment.DB.prepare;environment.DB.prepare=(sql:string)=>{queries.push(sql);return originalPrepare(sql);};
 globalThis.fetch=(async(url,init)=>{if(new URL(String(url)).hostname==='gmail.googleapis.com')return Response.json({messages:[]});const body=JSON.parse(String(init?.body));return modelResponse(body.text.format.name==='gmail_queries'?{queries:['subject:fixture']}:reply);}) as typeof fetch;
 const result=await ask('owner','From my Gmail, find the fixture invitation.',false,undefined,'current');
 assert.equal(result.performance.retrievalSkipped,false);assert.ok(!queries.some(sql=>sql.includes('JOIN records parent')));
 for(const phase of ['gmail_token','gmail_planner','gmail_search','gmail_retrieval'] as const)assert.ok(result.performance.phaseTimings[phase]!>=0);
});

test('a trivial acknowledgement does not inherit a prior Gmail investigation into fresh retrieval',async t=>{
 const {insert}=fixture(t);
 insert('mail','source',{provider:'gmail',title:'Mail',status:'ready',revision:1});
 insert('current','conversation',{title:'Email investigation',preview:'',messageCount:1});
 insert('prior-user','message',{conversationId:'current',role:'user',content:'From my Gmail, investigate the hackathon resources.',sourceIds:['mail'],sourceRevisions:[{id:'mail',revision:1}]});
 globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body));assert.equal(body.text.format.name,'oron_reply');const reference=JSON.parse(body.input[0].content);assert.equal(reference.taskPlan.inheritedContext,false);assert.equal(reference.gmailSearch.status,'skipped');return modelResponse({...reply,summary:'You are welcome.'});}) as typeof fetch;
 const result=await ask('owner','Thanks!',false,undefined,'current');assert.equal(result.performance.retrievalSkipped,true);
});

test('ordinary model chat replies omit one terminal sentence period',async t=>{
 const {insert}=fixture(t);insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body));assert.equal(body.text.format.name,'oron_reply');return modelResponse({summary:'Sounds good.',sections:[],sources:[],followUp:null});}) as typeof fetch;
 const result=await ask('owner','Hello there',false,undefined,'current');assert.equal(result.reply.summary,'Sounds good');
});

test('ordinary model replies keep earlier segments and trim the rendered follow-up',async t=>{
 const {insert}=fixture(t);insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 globalThis.fetch=(async(_url,init)=>{const body=JSON.parse(String(init?.body));assert.equal(body.text.format.name,'oron_reply');return modelResponse({summary:'The answer is ready.',sections:[{title:'Details',items:['First point.','Last point.']}],sources:[],followUp:'What should we do next.'});}) as typeof fetch;
 const result=await ask('owner','What should I do?',false,undefined,'current');
 assert.equal(result.reply.summary,'The answer is ready.');
 assert.deepEqual(result.reply.sections[0].items,['First point.','Last point.']);
 assert.equal(result.reply.followUp,'What should we do next');
 assert.equal(renderAssistantReply(result.reply).text,'The answer is ready.\n\nDetails\n• First point.\n• Last point.\n\nWhat should we do next');
});

test('public-page watch is proposed in chat, confirmed once, and refreshes before delivery', async t => {
 const {insert,sqlite}=fixture(t);
 const {executeTurn}=await import('../lib/oron/turns.ts');
 const {checkDueWatches}=await import('../lib/oron/followups.ts');
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({telegramChatId:'fixture-chat'}));
 environment.TELEGRAM_BOT_TOKEN='12345:abcdefghijklmnopqrstuvwxyz';t.after(()=>{delete environment.TELEGRAM_BOT_TOKEN;});
 let version='Original';let pageReads=0;const messages:string[]=[];
 globalThis.fetch=(async(input,init)=>{
  const url=new URL(String(input));
  if(url.hostname==='www.gov.uk'){
   assert.equal(init?.redirect,'manual');
   if(url.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /',{headers:{'content-type':'text/plain'}});
   pageReads++;return new Response(`<h1>${version}</h1>`,{headers:{'content-type':'text/html'}});
  }
  if(url.hostname==='api.telegram.org'){
   messages.push(String(JSON.parse(String(init?.body)).text));return Response.json({ok:true,result:{message_id:1}});
  }
  throw new Error(`Unexpected outbound request: ${url.hostname}`);
 }) as typeof fetch;
 const run=async(key:string,message:string)=>executeTurn({owner:'owner',conversationId:'current',key,requestHash:key,channel:'web'},turn=>ask('owner',message,false,undefined,'current',{turn,deferMemoryJob:true}));
 const proposed=await run('watch-propose','Watch https://www.gov.uk/example daily');
 assert.equal(proposed.kind,'completed');assert.equal(pageReads,0,'proposal alone does not fetch or create a watch');
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='watch'").get()?.n,0);
 const confirmed=await run('watch-confirm','confirm watch');
 assert.equal(confirmed.kind,'completed');assert.equal(pageReads,1);
 const row=sqlite.prepare("SELECT id,data FROM records WHERE kind='watch'").get();assert.ok(row);
 const watch=JSON.parse(String(row.data));assert.equal(watch.intervalMinutes,1440);assert.equal(watch.sourceUrl,'https://www.gov.uk/example');
 const repeated=await run('watch-confirm-repeat','confirm watch');assert.equal(repeated.kind,'completed');assert.equal(pageReads,1);assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='watch'").get()?.n,1);
 version='Updated';const now=Date.now();sqlite.prepare("UPDATE records SET data=json_set(data,'$.dueAt',?) WHERE id=?").run(now-1,row.id);
 assert.equal(await checkDueWatches('owner',now,'UTC',{start:'00:00',end:'00:00'}),1, JSON.stringify({pageReads,messages,watch:sqlite.prepare("SELECT data FROM records WHERE id=?").get(row.id)}));
 assert.equal(pageReads,2);assert.match(messages[0],/https:\/\/www\.gov\.uk\/example/);assert.match(messages[0],/Updated page excerpt: Updated/);
 assert.equal(await checkDueWatches('owner',now+1,'UTC',{start:'00:00',end:'00:00'}),0);
});

test('watch proposals reject unsupported requests and confirmation cannot cross conversations', async t => {
 const {insert,sqlite}=fixture(t);const {executeTurn}=await import('../lib/oron/turns.ts');
 insert('one','conversation',{title:'New chat',preview:'',messageCount:0});insert('two','conversation',{title:'New chat',preview:'',messageCount:0});
 globalThis.fetch=(async()=>{throw new Error('Unexpected network request');}) as typeof fetch;
 const run=async(conversationId:string,key:string,message:string)=>executeTurn({owner:'owner',conversationId,key,requestHash:key,channel:'web'},turn=>ask('owner',message,false,undefined,conversationId,{turn,deferMemoryJob:true}));
 const unsupported=await run('one','watch-price','Watch https://www.gov.uk/example if the price is under £50');
 assert.equal(unsupported.kind,'completed');if(unsupported.kind==='completed')assert.match(unsupported.result.reply.summary,/cannot reliably monitor a price/);
 const proposed=await run('one','watch-propose-2','Monitor https://www.gov.uk/example every hour');assert.equal(proposed.kind,'completed');
 const wrongConversation=await run('two','watch-confirm-wrong','confirm watch');
 assert.equal(wrongConversation.kind,'completed');if(wrongConversation.kind==='completed')assert.match(wrongConversation.result.reply.summary,/no current watch proposal/i);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='watch'").get()?.n,0);
});

test('watch request parsing rejects ambiguous links and unsupported intervals', async () => {
 const {parsePublicWatchRequest}=await import('../lib/oron/public-watch-store.ts');
 assert.equal(parsePublicWatchRequest('Let me know when https://www.gov.uk/example changes every week')?.intervalMinutes,10080);
 assert.equal(parsePublicWatchRequest('Do not watch https://www.gov.uk/example'),null);
 assert.equal(parsePublicWatchRequest('Watch https://www.gov.uk/example if the price is under £50'),null);
 assert.throws(()=>parsePublicWatchRequest('Watch https://www.gov.uk/a and https://www.gov.uk/b'),/one page/);
 assert.throws(()=>parsePublicWatchRequest('Watch https://www.gov.uk/a every month'),/interval/);
});

test('a missing watch link can be supplied in the next chat turn and explicitly confirmed', async t => {
 const {insert,sqlite}=fixture(t);const {executeTurn}=await import('../lib/oron/turns.ts');
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 let reads=0;globalThis.fetch=(async input=>{
  const url=new URL(String(input));assert.equal(url.hostname,'www.gov.uk');
  if(url.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /',{headers:{'content-type':'text/plain'}});
  reads++;return new Response('A public page',{headers:{'content-type':'text/plain'}});
 }) as typeof fetch;
 const run=async(key:string,message:string)=>executeTurn({owner:'owner',conversationId:'current',key,requestHash:key,channel:'web'},turn=>ask('owner',message,false,undefined,'current',{turn,deferMemoryJob:true}));
 const missing=await run('watch-missing','Can you watch this page daily?');assert.equal(missing.kind,'completed');if(missing.kind==='completed')assert.match(missing.result.reply.followUp||'',/page link/);
 const preview=await run('watch-link','https://www.gov.uk/example');assert.equal(preview.kind,'completed');assert.equal(reads,0);
 const confirmed=await run('watch-yes','yes');assert.equal(confirmed.kind,'completed');assert.equal(reads,1);
 const row=sqlite.prepare("SELECT data FROM records WHERE kind='watch'").get();assert.ok(row);assert.equal(JSON.parse(String(row.data)).intervalMinutes,1440);
});

test('a temporary page outage preserves the watch proposal for a safe retry', async t => {
 const {insert,sqlite}=fixture(t);const {executeTurn}=await import('../lib/oron/turns.ts');
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 let unavailable=true;let pageReads=0;
 globalThis.fetch=(async input=>{
  const url=new URL(String(input));assert.equal(url.hostname,'www.gov.uk');
  if(unavailable)return new Response('Unavailable',{status:503});
  if(url.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /',{headers:{'content-type':'text/plain'}});
  pageReads++;return new Response('A public page',{headers:{'content-type':'text/plain'}});
 }) as typeof fetch;
 const run=async(key:string,message:string)=>executeTurn({owner:'owner',conversationId:'current',key,requestHash:key,channel:'web'},turn=>ask('owner',message,false,undefined,'current',{turn,deferMemoryJob:true}));
 await run('retry-propose','Watch https://www.gov.uk/example every hour');
 const failed=await run('retry-first','confirm watch');assert.equal(failed.kind,'completed');if(failed.kind==='completed')assert.match(failed.result.reply.followUp||'',/retry/);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='watch'").get()?.n,0);
 unavailable=false;const retried=await run('retry-second','confirm watch');assert.equal(retried.kind,'completed');
 assert.equal(pageReads,1);assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='watch'").get()?.n,1);
});

test('App Store watch alerts only when the GB price crosses below the confirmed threshold', async t => {
 const {insert,sqlite}=fixture(t);const {executeTurn}=await import('../lib/oron/turns.ts');const {checkDueWatches}=await import('../lib/oron/followups.ts');
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({telegramChatId:'fixture-chat'}));
 environment.TELEGRAM_BOT_TOKEN='12345:abcdefghijklmnopqrstuvwxyz';t.after(()=>{delete environment.TELEGRAM_BOT_TOKEN;});
 let price=6.99;const messages:string[]=[];
 globalThis.fetch=(async(input,init)=>{const url=new URL(String(input));
  if(url.hostname==='itunes.apple.com')return Response.json({resultCount:1,results:[{trackId:123,trackName:'Study App',kind:'software',currency:'GBP',price}]});
  if(url.hostname==='api.telegram.org'){messages.push(String(JSON.parse(String(init?.body)).text));return Response.json({ok:true,result:{message_id:messages.length}});}
  throw new Error(`Unexpected outbound request: ${url.hostname}`);
 }) as typeof fetch;
 const run=async(key:string,message:string)=>executeTurn({owner:'owner',conversationId:'current',key,requestHash:key,channel:'web'},turn=>ask('owner',message,false,undefined,'current',{turn,deferMemoryJob:true}));
 const proposed=await run('price-propose','Watch https://apps.apple.com/gb/app/id123 below £6 daily');assert.equal(proposed.kind,'completed');
 const confirmed=await run('price-confirm','confirm watch');assert.equal(confirmed.kind,'completed');if(confirmed.kind==='completed')assert.match(confirmed.result.reply.summary,/£6\.99/);
 const row=sqlite.prepare("SELECT id FROM records WHERE kind='watch'").get();assert.ok(row);
 const check=async()=>{const at=Date.now();sqlite.prepare("UPDATE records SET data=json_set(data,'$.dueAt',?) WHERE id=?").run(at-1,row.id);return checkDueWatches('owner',at,'UTC',{start:'00:00',end:'00:00'});};
 price=4.99;assert.equal(await check(),1);assert.match(messages[0],/£4\.99/);assert.match(messages[0],/below £6\.00/);
 price=4.50;assert.equal(await check(),0,'a second price below the same threshold is not a new crossing');
 price=6.99;assert.equal(await check(),0);price=4.99;assert.equal(await check(),1,'a later threshold crossing notifies again');assert.equal(messages.length,2);
});

test('GOV.UK news watch sends new literal matches once and ignores reordering', async t => {
 const {insert,sqlite}=fixture(t);const {executeTurn}=await import('../lib/oron/turns.ts');const {checkDueWatches}=await import('../lib/oron/followups.ts');
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});sqlite.prepare('INSERT INTO keys VALUES (?,?,1)').run('settings:owner',JSON.stringify({telegramChatId:'fixture-chat'}));
 environment.TELEGRAM_BOT_TOKEN='12345:abcdefghijklmnopqrstuvwxyz';t.after(()=>{delete environment.TELEGRAM_BOT_TOKEN;});
 const entry=(path:string,title:string)=>`<entry><id>tag:www.gov.uk,2005:${path}</id><updated>2026-10-29T12:00:00Z</updated><link rel="alternate" href="https://www.gov.uk${path}"/><title>${title}</title><summary>Student finance guidance</summary></entry>`;
 let xml=`<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><id>tag:www.gov.uk,2005:/search/news-and-communications</id><title>GOV.UK news</title><updated>2026-10-29T12:00:00Z</updated>${entry('/government/news/old','Student finance old')}</feed>`;
 const messages:string[]=[];globalThis.fetch=(async(input,init)=>{const url=new URL(String(input));
  if(url.hostname==='www.gov.uk'&&url.pathname==='/robots.txt')return new Response('User-agent: *\nAllow: /',{headers:{'content-type':'text/plain'}});
  if(url.hostname==='www.gov.uk')return new Response(xml,{headers:{'content-type':'application/atom+xml'}});
  if(url.hostname==='api.telegram.org'){messages.push(String(JSON.parse(String(init?.body)).text));return Response.json({ok:true,result:{message_id:messages.length}});}
  throw new Error(`Unexpected outbound request: ${url.hostname}`);
 }) as typeof fetch;
 const run=async(key:string,message:string)=>executeTurn({owner:'owner',conversationId:'current',key,requestHash:key,channel:'web'},turn=>ask('owner',message,false,undefined,'current',{turn,deferMemoryJob:true}));
 assert.equal((await run('news-propose','Watch GOV.UK news about student finance daily')).kind,'completed');const confirmed=await run('news-confirm','confirm watch');assert.equal(confirmed.kind,'completed');
 const row=sqlite.prepare("SELECT id FROM records WHERE kind='watch'").get();assert.ok(row, confirmed.kind==='completed'?confirmed.result.reply.summary:'confirmation failed');
 const old=entry('/government/news/old','Student finance old'), fresh=entry('/government/news/new','Student finance new');
 const check=async()=>{const at=Date.now();sqlite.prepare("UPDATE records SET data=json_set(data,'$.dueAt',?) WHERE id=?").run(at-1,row.id);return checkDueWatches('owner',at,'UTC',{start:'00:00',end:'00:00'});};
 xml=`<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><id>tag:www.gov.uk,2005:/search/news-and-communications</id><title>GOV.UK news</title><updated>2026-10-29T12:00:00Z</updated>${fresh}${old}</feed>`;assert.equal(await check(),1);assert.match(messages[0],/Student finance new/);assert.match(messages[0],/https:\/\/www\.gov\.uk\/government\/news\/new/);
 xml=`<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><id>tag:www.gov.uk,2005:/search/news-and-communications</id><title>GOV.UK news</title><updated>2026-10-29T12:00:00Z</updated>${old}${fresh}</feed>`;assert.equal(await check(),0);assert.equal(messages.length,1);
});

test('no-automatic-web mode cannot confirm a public watch or fetch its source', async t => {
 const {insert,sqlite}=fixture(t);const {executeTurn}=await import('../lib/oron/turns.ts');
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 let publicReads=0;
 globalThis.fetch=(async(input,init)=>{
  const target=new URL(String(input));
  if(target.hostname==='www.gov.uk'){publicReads++;throw new Error('Unexpected public read');}
  assert.equal(target.hostname,'api.openai.com');const body=JSON.parse(String(init?.body));
  if(isActionClassifier(body))return actionClassifierResponse();
  return modelResponse(reply);
 }) as typeof fetch;
 const run=(key:string,message:string,allowAutoWeb:boolean)=>executeTurn({owner:'owner',conversationId:'current',key,requestHash:key,channel:'web'},turn=>ask('owner',message,false,undefined,'current',{turn,deferMemoryJob:true,allowAutoWeb}));
 assert.equal((await run('private-watch-proposal','Watch https://www.gov.uk/example daily',true)).kind,'completed');
 assert.equal((await run('private-watch-confirm','confirm watch',false)).kind,'completed');
 assert.equal(publicReads,0);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='watch'").get()?.n,0);
});

test('model-first watch preparation makes no provider read and leaves confirmation separate', async t => {
 const {insert,sqlite}=fixture(t);const {executeTurn}=await import('../lib/oron/turns.ts');
 insert('current','conversation',{title:'New chat',preview:'',messageCount:0});
 const previous=environment.MODEL_FIRST_ROUTER;environment.MODEL_FIRST_ROUTER='true';t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 let calls=0;
 globalThis.fetch=async(input,init)=>{
  assert.equal(new URL(String(input)).hostname,'api.openai.com');
  calls++;
  const body=JSON.parse(String(init?.body));
  assert.deepEqual(body.tools.map((tool:Data)=>tool.name).sort(),['clarify_request','prepare_public_watch']);
  return Response.json({output:[{type:'function_call',name:'prepare_public_watch',arguments:'{}'}]});
 };
 const result=await executeTurn({owner:'owner',conversationId:'current',key:'model-first-watch',requestHash:'model-first-watch',channel:'web'},turn=>ask('owner','Watch https://www.gov.uk/example daily',false,undefined,'current',{turn,deferMemoryJob:true}));
 assert.equal(result.kind,'completed');
 assert.equal(calls,1);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='watch'").get()?.n,0);
 if(result.kind==='completed')assert.match(result.result.reply.followUp||'',/confirm watch/i);
});

test('routed ordinary chat preserves punctuation outside the final rendered segment',async t=>{
 const {insert,sqlite}=fixture(t);
 const previous=environment.MODEL_FIRST_ROUTER;
 environment.MODEL_FIRST_ROUTER='true';
 t.after(()=>{environment.MODEL_FIRST_ROUTER=previous;});
 const request='What comes after checking the first result?';
 const cases=[
  {summary:'First sentence. Final sentence.',sections:[],followUp:null,expected:'First sentence. Final sentence'},
  {summary:'The answer is ready.',sections:[{title:'Details',items:['First point.','Last point.']}],followUp:'There is one more choice.',
   expected:'The answer is ready.\n\nDetails\n• First point.\n• Last point.\n\nThere is one more choice'},
  {summary:'One final check.',sections:[],followUp:'Which result matters?',expected:'One final check.\n\nWhich result matters?'},
  {summary:'Pause here...',sections:[],followUp:null,expected:'Pause here...'},
  {summary:'See the stages.',sections:[{title:'Details',items:['First point.','Last point.']}],followUp:null,
   expected:'See the stages.\n\nDetails\n• First point.\n• Last point'},
  {summary:'Review the outcome.',sections:[],followUp:'Review the outcome.',expected:'Review the outcome'},
 ];
 for(const [index,{expected,...answer}] of cases.entries()){
  const conversation='punctuation-current-'+index;
  insert(conversation,'conversation',{title:'Punctuation fixture',preview:'',messageCount:0});
  const calls:string[]=[];
  globalThis.fetch=(async(input,init)=>{
   const url=new URL(String(input));
   assert.equal(url.href,'https://api.openai.com/v1/responses');
   const body=JSON.parse(String(init?.body));
   if(body.tools?.some((tool:Data)=>tool.name==='answer_with_context')){
    calls.push('router');
    return Response.json({output:[{type:'function_call',name:'answer_with_context',call_id:'fixture-route',
     arguments:JSON.stringify({request,needsCalculation:false})}]});
   }
   assert.equal(body.text?.format?.name,'oron_reply');
   calls.push('synthesis');
   return modelResponse({...answer,sources:[]});
  }) as typeof fetch;
  const result=await ask('owner',request,false,undefined,conversation);
  assert.deepEqual(calls,['router','synthesis']);
  assert.equal(renderAssistantReply(result.reply).text,expected);
  const saved=sqlite.prepare("SELECT data FROM records WHERE owner='owner' AND kind='message' AND id=?").get(result.id);
  const content=JSON.parse(String(saved?.data)).content;
  assert.deepEqual(content,result.reply);
  assert.equal(renderAssistantReply(content).text,expected);
 }
});
