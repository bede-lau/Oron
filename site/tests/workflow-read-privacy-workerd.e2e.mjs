import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';

const owner='workflow-privacy-fixture';
const origin='https://workflow-privacy-fixture.chatgpt.site';
const text='Synthetic olive staircase workflow evidence';
const stableText='Independent workflow result';
const displayed='/api/workflows/runs/copied-run';
const independent='/api/workflows/runs/independent-run';

for(const erase of ['pending memory','completed conversation'])test(`signed workflow detail withholds a draft result after ${erase} erase`,{timeout:25_000},async t=>{
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(path=>path!==cfg.main&&/\.m?js$/.test(path))]
  .map(path=>({type:'ESModule',path:join(compiled,path)}));
 const worker=new Miniflare({modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin},
  outboundService(){assert.fail('No workflow privacy fixture may reach a provider');},
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 for(const name of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()){
  for(const sql of (await readFile(join('drizzle',name),'utf8')).split(';').filter(statement=>statement.trim()))await db.prepare(sql).run();
 }
 const now=Date.now();
 const key=(id,value)=>db.prepare('INSERT INTO keys VALUES(?,?,?)').bind(id,value,now);
 const insert=(id,kind,data)=>db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify(data),now,now);
 const api=(path,method='GET',actor=owner)=>worker.dispatchFetch(origin+path,{method,headers:{origin,'content-type':'application/json',
  'oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.test',
 },...(method==='POST'?{body:'{}'}:{})});
 const run=(summary,contextMessageRefs)=>({owner,conversationId:'workflow-chat',requestId:'fixture-request',privacyRevision:0,
  status:'succeeded',actionIds:[],plan:{family:'research-and-capture',steps:[{id:'synthesis',module:'evidence.synthesize'}]},
  lineage:{selectedSourceIds:null,sourceRevisions:[],contextMessageRefs},steps:{synthesis:{status:'succeeded',output:{summary},detail:summary}},limitations:[],
 });
 const observe=async(path,canary=text)=>{const response=await api(path);return {status:response.status,retired:(await response.text()).includes(canary)};};
 await db.batch([
  key('owner',owner),key('legacy-conversations:'+owner,'complete'),
  insert('fixture-memory','memory',{origin:'user',reviewed:true,title:'Fixture provenance',content:text}),
  insert('original-chat','conversation',{title:'Original fixture chat',preview:text,messageCount:1}),
  insert('original-answer','message',{role:'assistant',conversationId:'original-chat',content:{summary:text,sections:[],sources:[],followUp:null},sourceIds:[],memoryIds:['fixture-memory'],wikiIds:[]}),
  insert('workflow-chat','conversation',{title:'Cross-chat workflow',preview:text,messageCount:1}),
  insert('workflow-answer','message',{role:'assistant',conversationId:'workflow-chat',workflowRunId:'copied-run',content:{summary:text,sections:[],sources:[],followUp:null},sourceIds:[],memoryIds:[],wikiIds:[]}),
  insert('copied-run','workflow-run',run(text,[{id:'original-answer',conversationId:'original-chat'}])),
  insert('cancellable-run','workflow-run',{...run(text,[{id:'original-answer',conversationId:'original-chat'}]),status:'awaiting_approval'}),
  insert('independent-run','workflow-run',run(stableText,[])),
 ]);
 assert.deepEqual(await observe(displayed),{status:200,retired:true});
 assert.deepEqual(await observe(independent,stableText),{status:200,retired:true});
 assert.equal((await api(displayed,'GET','foreign-fixture')).status,403);

 if(erase==='pending memory'){
  await db.prepare(`CREATE TRIGGER interrupt_workflow_cleanup BEFORE DELETE ON records
   WHEN OLD.id='workflow-answer' BEGIN SELECT RAISE(ABORT,'fixture interruption during cross-chat workflow erasure'); END;`).run();
  assert.equal((await api('/api/memory/fixture-memory','DELETE')).status,500);
  assert.equal(await db.prepare("SELECT id FROM records WHERE id='original-answer'").first('id'),null,'the workflow origin was already erased');
  assert.equal(await db.prepare("SELECT id FROM records WHERE id='copied-run'").first('id'),'copied-run','the derived workflow purge rolled back');
  assert.equal((await api('/api/state')).status,409);
  assert.deepEqual(await observe(displayed),{status:409,retired:false});
  const cancelled=await api('/api/workflows/runs/cancellable-run/cancel','POST');
  assert.equal(cancelled.status,200);
  assert.equal(await cancelled.json(),null,'cancellation cannot release the retired projection');
  assert.equal(await db.prepare("SELECT data->>'$.status' AS status FROM records WHERE id='cancellable-run'").first('status'),'cancelled');
  await db.prepare('DROP TRIGGER interrupt_workflow_cleanup').run();
  assert.equal((await api('/api/memory/fixture-memory','DELETE')).status,200);
 }else{
  assert.equal((await api('/api/conversations/original-chat','DELETE')).status,200);
  assert.equal(await db.prepare("SELECT id FROM records WHERE id='copied-run'").first('id'),'copied-run','the run belongs to another chat');
 }
 assert.deepEqual(await observe(displayed),{status:404,retired:false});
 if(erase==='completed conversation'){
  const resumed=await api(displayed+'/resume','POST');
  assert.equal(resumed.status,200);
  assert.equal(await resumed.json(),null,'a terminal resume cannot release the retired projection');
 }
 assert.deepEqual(await observe(independent,stableText),{status:200,retired:true});
 assert.equal((await api('/api/conversations/workflow-chat')).status,200);
});
