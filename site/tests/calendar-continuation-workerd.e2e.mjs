import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout} from 'node:timers/promises';
import {Log,LogLevel,Miniflare} from 'miniflare';

const origin='https://calendar-continuation-fixture.chatgpt.site',owner='calendar-continuation-owner';
const answer=value=>Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]});
const select=(name,args)=>Response.json({output:[{type:'function_call',name,arguments:JSON.stringify(args)}]});

for(const timing of ['relink after expiry','relink before check','relink before status','wiki revision at equal timestamp'])test(`compiled Calendar draft follow-up keeps its original source proof with ${timing}`,{timeout:25_000},async t=>{
 const dist=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(dist,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(dist,{recursive:true})).filter(path=>path!==cfg.main&&/\.m?js$/.test(path))]
  .map(path=>({type:'ESModule',path:join(dist,path)}));
 const date=new Date(Date.now()+7*86400_000).toISOString().slice(0,10);
 const title='Synthetic nested note meeting';
 const unexpected=[];
 let plannerCalls=0;
 const worker=new Miniflare({
  modules,modulesRoot:dist,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),
  bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin,MODEL_FIRST_ROUTER:'false',
   ORON_WORKFLOWS_ENABLED:'false',TOKEN_ENCRYPTION_KEY:Buffer.alloc(32).toString('base64'),OPENAI_API_KEY:'fixture-model-only'},
  async outboundService(request){
   if(new URL(request.url).origin!=='https://api.openai.com'){
    unexpected.push(new URL(request.url).origin);
    throw new Error('No external provider call is permitted in this fixture.');
   }
   const body=await request.json();
   if(body.tools?.some(tool=>tool.name==='classify_action_turn')){
    const current=JSON.parse(body.input[0].content).currentHumanTurn;
    return select('classify_action_turn',current==='Did you book it?'?{intent:'status',kind:'calendar'}:{intent:'none',kind:null});
   }
   if(body.tools?.some(tool=>tool.name==='prepare_external_action')){
    plannerCalls++;
    assert.match(JSON.stringify(body.input),/Synthetic nested note/);
    assert.doesNotMatch(JSON.stringify(body.input),/old-source|Obscure stellar flux/);
    return select('prepare_external_action',{requestedAction:true,kind:'calendar',clarification:null,calendarId:'primary',title,
     start:date+'T13:00:00Z',end:date+'T14:00:00Z',timeZone:'Europe/London',allDay:false,description:'Fixture description',location:null});
   }
   if(body.text?.format?.name==='personal_memory_facts'){
    const evidence=JSON.parse(body.input).evidence[0];
    if(!evidence.content.includes('Fixture Owner prefers long emails'))return answer({facts:[]});
    return answer({facts:[{factKey:'preference.writing.email_length',category:'preference',title:'Email length',
     content:'The owner prefers long emails.',quote:'Fixture Owner prefers long emails.',evidenceId:evidence.evidenceId,confidence:0.95}]});
   }
   return answer({summary:'Synthetic planning reply',sections:[],sources:[],followUp:null});
  },
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 await db.exec('CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER);');
 await db.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);');
 await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('owner',owner,1).run();
 const insert=(id,kind,data,at=Date.now())=>db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify(data),at,at);
 const api=async(path,body,status=200)=>{
  const response=await worker.dispatchFetch(origin+path,{method:body===undefined?'GET':'POST',
   headers:{origin,'content-type':'application/json','oai-authenticated-user-id':owner,'oai-authenticated-user-email':owner+'@example.test'},
   ...(body===undefined?{}:{body:JSON.stringify(body)})});
  const result=await response.json();
  assert.equal(response.status,status,JSON.stringify({status:response.status,error:result.error}));
  return result;
 };
 const {id:conversationId}=await api('/api/conversations',{},201);
 const expiresAt=Date.now()+4_000;
 await db.batch([
  insert('old-source','source',{provider:'note',title:'Astronomical blank',content:'Obscure stellar flux',status:'ready',revision:1,expiresAt}),
  insert('second-source','source',{provider:'note',title:'Boring control',content:'No meaningful text',status:'ready',revision:1}),
  insert('stable-citation','source',{provider:'note',title:'Stable citation',content:'Fixture direct reference',status:'ready',revision:1}),
  insert('ancestor-memory','memory',{origin:'user',reviewed:true,title:'Email length',content:'The owner prefers short emails.',sourceIds:['old-source']},87),
  insert('root-wiki','wiki-page',{title:'Budget ledger',content:'Synthetic nested note',reviewed:true,version:1,memoryIds:['ancestor-memory'],sourceIds:['stable-citation']},92),
 ]);
 const send=async(message,extra={})=>{
  const requestId=crypto.randomUUID();
  const reply=await api('/api/chat',{conversationId,message,requestId,...extra});
  return {requestId,reply,receipt:()=>api('/api/turns/'+requestId+'?conversationId='+conversationId)};
 };
 const prepared=await send('Please prepare a calendar event using my Budget ledger.',{sourceIds:['stable-citation','second-source']});
 assert.equal(plannerCalls,1);
 assert.equal(prepared.reply.actionIds.length,1);
 assert.match(prepared.reply.reply.summary,/Draft’s ready/);
 if(timing==='wiki revision at equal timestamp'){
  await api('/api/wiki/root-wiki',{title:'Budget ledger',content:'New synthetic wiki revision'});
  const edited=await db.prepare("SELECT json_extract(data,'$.version') AS version FROM records WHERE id='root-wiki' AND owner=?").bind(owner).first();
  assert.equal(edited.version,2);
  // Workerd uses real time. Fix only this synthetic row's timestamp to model equal clock readings.
  await db.prepare("UPDATE records SET updated_at=92 WHERE id='root-wiki' AND owner=?").bind(owner).run();
  const requestId=crypto.randomUUID();
  const rejected=await api('/api/chat',{conversationId,message:'Could you check it?',requestId},409);
  assert.match(rejected.error,/Wiki context linked to this action changed/);
  const status=await send('Did you book it?');
  assert.equal(status.reply.route.reason,'live_action_state');
  assert.match(status.reply.reply.summary,/context changed or was removed/i);
  assert.deepEqual(status.reply.actionIds,[]);
  assert.equal((await prepared.receipt()).status,'unavailable');
  assert.deepEqual(unexpected,[]);
  return;
 }
 const relink=async()=>{
  await db.prepare('INSERT INTO keys VALUES(?,?,?)').bind('settings:'+owner,
   JSON.stringify({memoryLearning:{enabled:true,generation:1,updatedAt:Date.now()},memoryOwnerName:'Fixture Owner'}),Date.now()).run();
  await db.batch([
   insert('new-source','source',{provider:'drive',title:'Correspondence settings',status:'ready',revision:1,docSyncToken:'new-anchor'}),
   insert('new-document','source-document',{provider:'drive',sourceId:'new-source',documentId:'drive:fixture-file',parentRevision:1,
    syncToken:'new-anchor',url:'https://example.test/fixture',learningBody:'Fixture Owner prefers long emails.'}),
   insert('new-memory-job','memory-learning-job',{anchorKind:'source-document',anchorId:'new-document',status:'queued'}),
  ]);
  // Only the source-document job is part of this fixture. Mark the synthetic user chat anchors consumed.
  await db.prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
   SELECT 'fixture-consumed-'||id,owner,'memory-learning-job',json_object('anchorKind','message','anchorId',id,'status','done'),created_at,updated_at
   FROM records WHERE owner=? AND kind='message' AND json_extract(data,'$.role')='user'`).bind(owner).run();
  assert.equal((await api('/api/memory/learn',{limit:1})).conflicts,1);
  const conflict=await db.prepare("SELECT id FROM records WHERE owner=? AND kind='memory-conflict'").bind(owner).first();
  assert.ok(conflict);
  await api('/api/memory/conflicts/'+conflict.id+'/resolve',{decision:'accept'});
  const changed=await db.prepare("SELECT json_extract(data,'$.sourceIds') AS sources FROM records WHERE id='ancestor-memory'").first();
  assert.deepEqual(JSON.parse(changed.sources),['new-source']);
 };
 const status=timing==='relink before status';
 if(timing!=='relink after expiry')await relink();
 const checked=await send(status?'Did you book it?':'Could you check it?');
 assert.equal(checked.reply.route.reason,status?'live_action_state':'verified_calendar_workflow');
 assert.match(checked.reply.reply.summary,status?/draft|approval/i:/draft’s already there/i);
 assert.deepEqual(checked.reply.actionIds,prepared.reply.actionIds);
 assert.equal((await prepared.receipt()).status,'succeeded');
 assert.equal((await checked.receipt()).status,'succeeded');

 await setTimeout(Math.max(0,expiresAt-Date.now()+50));
 assert.equal((await prepared.receipt()).status,'unavailable');
 if(timing==='relink after expiry'){
  assert.equal((await checked.receipt()).status,'unavailable');
  await relink();
 }
 assert.equal((await prepared.receipt()).status,'unavailable');
 const replay=await checked.receipt();
 assert.equal(replay.status,'unavailable','replacing the original leaf cannot restore the Calendar draft check receipt');
 assert.equal(replay.reply,undefined);
 const savedProof=await db.prepare("SELECT json_extract(data,'$.inheritedSourceProof.sources') AS sources FROM records WHERE owner=? AND id=?")
  .bind(owner,'agent-run:'+owner+':'+checked.requestId).first();
 const capturedIds=new Set(JSON.parse(savedProof.sources).map(source=>source.id));
 assert.deepEqual(capturedIds,new Set(['old-source','stable-citation',...(timing==='relink after expiry'?[]:['new-source'])]));
 const history=await api('/api/conversations/'+conversationId);
 assert.deepEqual(history.messages.find(message=>message.id===checked.reply.id)?.content,checked.reply.reply);
 const actions=await db.prepare("SELECT id,json_extract(data,'$.status') AS status FROM records WHERE owner=? AND kind='action'").bind(owner).all();
 assert.deepEqual(actions.results,[{id:prepared.reply.actionIds[0],status:'draft'}]);
 assert.deepEqual(unexpected,[]);
});
