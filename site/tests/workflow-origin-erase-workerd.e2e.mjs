import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';

const actor='workflow-origin-erase-fixture';
const origin='https://workflow-origin-erase-fixture.chatgpt.site';
const root='/api/conversations/original-chat';
const host='/api/conversations/workflow-chat';
const privateText='Synthetic olive staircase copied workflow evidence';
const legacyText='An independent legacy answer still belongs in this thread';
const userText='The independent user question remains visible';
const title='Independent workflow conversation';
const pair=host+'/messages/workflow-answer?userId=retained-user';
const requestKey='12345678-1234-4234-8234-123456789012';
const turn='/api/turns/'+requestKey+'?conversationId=workflow-chat';
const schedulerPath='/api/scheduler/tick';
const schedulerSecret='synthetic-workflow-repair-scheduler-fixture';
const projections=[host,'/api/conversations','/api/conversations/search?q=Synthetic%20olive%20staircase','/api/state',pair];

for(const phase of ['complete','retry','transitive','transitive retry','legacy maintenance','legacy maintenance retry','legacy maintenance without Telegram'])test(`signed origin deletion removes the exact workflow answer from its surviving host (${phase})`,{timeout:25_000},async t=>{
 const legacy=phase.startsWith('legacy');
 const telegram=phase!=='legacy maintenance without Telegram';
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(path=>path!==cfg.main&&/\.m?js$/.test(path))]
  .map(path=>({type:'ESModule',path:join(compiled,path)}));
 const worker=new Miniflare({modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin,
   ...(legacy?{SERVICE_TICKS_ENABLED:'true',SCHEDULER_SECRET:schedulerSecret}:{}),
  },
  outboundService(){assert.fail('This workflow erase must not call a provider');},
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 for(const name of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()){
  for(const sql of (await readFile(join('drizzle',name),'utf8')).split(';').filter(statement=>statement.trim()))await db.prepare(sql).run();
 }
 const now=Date.now();
 const key=(id,value)=>db.prepare('INSERT INTO keys VALUES(?,?,?)').bind(id,value,now);
 const put=(id,kind,data,offset=0,owner=actor)=>db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify(data),now+offset,now+offset);
 const api=(path,method='GET',owner=actor)=>worker.dispatchFetch(origin+path,{method,headers:{origin,'content-type':'application/json',
  'oai-authenticated-user-id':owner,'oai-authenticated-user-email':owner+'@example.test',
 },...(method==='POST'?{body:'{}'}:{})});
 const reply=summary=>({summary,sections:[],sources:[],followUp:null});
 const fields={sourceIds:[],memoryIds:[],wikiIds:[]};
 const answer=(summary,conversationId,runId,requestId)=>({role:'assistant',conversationId,content:reply(summary),
  ...(runId?{workflowRunId:runId}:{}),...(requestId?{workflowRequestId:requestId}:{}),...fields});
 const run=(hostChat,request,refs)=>({owner:actor,conversationId:hostChat,requestId:request,privacyRevision:0,status:'succeeded',actionIds:[],
  plan:{family:'research-and-capture',steps:[{id:'summary',module:'evidence.synthesize'}]},steps:{summary:{status:'succeeded',output:{summary:privateText}}},
  limitations:[],lineage:{sourceRevisions:[],selectedSourceIds:null,...(refs?{contextMessageRefs:refs}:{})},
 });
 const refs=[{id:'original-answer',conversationId:'original-chat'}];
 const independentText='Independent turn. '+('📚 library '.repeat(22));
 const independentPreview=independentText.slice(0,160);
 assert.notEqual(Array.from(independentText).slice(0,160).join(''),independentPreview);
 await db.batch([
  key('owner',actor),key('legacy-conversations:'+actor,'complete'),
  put('original-chat','conversation',{title:'Earlier chat',preview:privateText,messageCount:1},1),
  put('original-answer','message',answer(privateText,'original-chat'),1),
  put('copied-run','workflow-run',run('workflow-chat','copied-request',refs),2),
  put('legacy-run','workflow-run',run('workflow-chat','legacy-request'),2),
  put('legacy-answer','message',answer(legacyText,'workflow-chat','legacy-run'),3),
  put('retained-user','message',{role:'user',conversationId:'workflow-chat',content:userText,...fields},11),
  put('workflow-answer','message',{...answer(privateText,'workflow-chat','copied-run','copied-request'),contextMessageRefs:refs},12),
  put('agent-run:'+actor+':'+requestKey,'agent-run',{conversationId:'workflow-chat',status:'succeeded',messageId:'workflow-answer',
   userMessageId:'retained-user',requestHash:'fixture',startedAt:now,privacyRevision:0},12),
  put('workflow-chat','conversation',{title,preview:privateText,messageCount:3},12),
  put('separate-copy','workflow-run',run('separate-chat','separate-request',refs),5),
  put('older-copy','message',answer(privateText,'separate-chat','separate-copy','separate-request'),6),
  put('safe-latest','message',answer(independentText,'separate-chat'),9),
  put('separate-chat','conversation',{title:'Independent later turn',preview:independentPreview,messageCount:2},9),
  put('foreign-workflow','message',answer('Foreign history', 'foreign-chat','copied-run','copied-request'),13,'foreign-owner'),
 ]);
 const expectedCopyIds=['older-copy','workflow-answer'];
 const transitive=phase.startsWith('transitive')||legacy;
 if(transitive){
  // A later workflow in the surviving thread receives the earlier assistant
  // via the same captured context pair that the workflow planner persists.
  const secondRefs=[{id:'workflow-answer',conversationId:'workflow-chat'}];
  await db.batch([
   put('second-order-run','workflow-run',run('workflow-chat','second-order-request',secondRefs),14),
   put('second-order-answer','message',{...answer(privateText,'workflow-chat','second-order-run','second-order-request'),contextMessageRefs:secondRefs},15),
   db.prepare("UPDATE records SET data=json_set(data,'$.messageCount',4),updated_at=? WHERE id='workflow-chat'").bind(now+15),
  ]);
  expectedCopyIds.push('second-order-answer');
  if(phase==='transitive retry')await db.prepare(`UPDATE records SET data=json_insert(data,'$.lineage.contextMessageRefs[#]',json(?))
   WHERE id='copied-run'`).bind(JSON.stringify({id:'second-order-answer',conversationId:'workflow-chat'})).run();
 }
 const read=async(path)=>{const response=await api(path);const payload=await response.text();return {status:response.status,payload};};
 const status=async(id)=>db.prepare("SELECT data->>'$.status' AS status FROM records WHERE id=?").bind(id).first('status');
 const revision=async()=>(await (await api('/api/privacy-revision')).json()).privacyRevision;
 const observe=async()=>Object.fromEntries(await Promise.all(projections.map(async path=>{
  const {status,payload}=await read(path);
  return [path,{status,retired:payload.includes(privateText)}];
 })));
 assert.deepEqual(await read(host).then(row=>[row.status,row.payload.includes(privateText)]),[200,true]);
 assert.equal((await (await api(turn)).json()).status,'succeeded');
 assert.equal((await api(host,'GET','foreign-owner')).status,403);
 if(legacy){
  if(!telegram)await db.prepare('DROP TABLE telegram_updates').run();
  const file={file_id:'fixture-file',file_unique_id:'fixture-unique'};
  const update=(id,status,body)=>db.prepare('INSERT INTO telegram_updates(id,status,payload,updated_at) VALUES (?,?,?,?)')
   .bind(id,status,body?JSON.stringify({message:{date:Math.floor(now/1000),...body}}):null,now);
  const media=()=>db.prepare('SELECT id,status,payload FROM telegram_updates ORDER BY id').all().then(value=>value.results);
  const reference=(id,revision,owner=actor)=>put(id,'telegram-image-ref',{chatId:'1001',userId:'1002',expiresAt:now+60_000,privacyRevision:revision},0,owner);
  const imageRef=id=>db.prepare('SELECT id FROM records WHERE id=?').bind(id).first('id');
  await db.batch([
   put('prior-erase','forget-tombstone',{targetKind:'conversation',targetId:'original-chat'},-2),
   put('another-old-erase','forget-tombstone',{targetKind:'conversation',targetId:'unknown-old-chat'},-1),
   put('live-tombstone','forget-tombstone',{targetKind:'conversation',targetId:'live-chat'},-3),
   put('live-chat','conversation',{title:'Still present',preview:'',messageCount:0}),
   put('contradictory-origin','message',answer('Other owner', 'other-chat'),0,'foreign-owner'),
   put('unproven-run','workflow-run',run('unproven-chat','unproven-request',[{id:'contradictory-origin',conversationId:'original-chat'}])),
   put('unproven-answer','message',answer('Independent history without erase proof','unproven-chat','unproven-run','unproven-request'),0),
   put('unproven-chat','conversation',{title:'Unproven scope',preview:'Independent history without erase proof',messageCount:1}),
   put('privacy-revision:'+actor,'privacy-revision',{revision:1},-1),
   key('settings:'+actor,JSON.stringify({telegramChatId:'1001',telegramUserId:'1002'})),
   reference('waiting-image',1),reference('other-owner-image',1,'foreign-owner'),
   ...(telegram?[
    update(1,'pending',{photo:[file]}),update(2,'processing',{document:file}),update(3,'sending',{reply_to_message:{photo:[file]}}),
    update(4,'pending',{text:'Independent update'}),update(5,'done',null),
   ]:[]),
   db.prepare("DELETE FROM records WHERE id IN ('original-answer','original-chat')").bind(),
  ]);
  assert.equal((await api(root,'DELETE')).status,404);
  assert.equal((await api(schedulerPath,'POST')).status,401);
  // Keep this fixture on the scheduler entry point. A guarded signed read
  // would now independently start recovery before the scheduler runs.
  const storedCopy=()=>db.prepare("SELECT data->>'$.content.summary' AS summary FROM records WHERE id='workflow-answer'").first('summary');
  assert.equal(await storedCopy(),privateText);
  const tick=()=>{
   const timestamp=String(Math.floor(Date.now()/1000)),nonce=randomUUID().replaceAll('-','');
   const signature=createHmac('sha256',schedulerSecret).update(`${timestamp}.${nonce}.${schedulerPath}`).digest('hex');
   return worker.dispatchFetch(origin+schedulerPath,{method:'POST',headers:{'x-oron-timestamp':timestamp,'x-oron-nonce':nonce,authorization:'Oron-HMAC '+signature},body:'{}'});
  };
  const beforeMaintenance=telegram?await media():[];
  if(phase.endsWith('retry')){
   await db.prepare("CREATE TRIGGER abort_legacy_repair BEFORE DELETE ON records WHEN OLD.id='second-order-answer' BEGIN SELECT RAISE(ABORT,'fixture interrupted legacy repair'); END;").run();
   const failing=await tick();
   assert.equal(failing.status,200);
   assert.equal((await failing.json()).degraded.segment,'legacy-workflow-erase-repair');
   assert.equal(await revision(),1);
   assert.equal(await storedCopy(),privateText);
   assert.deepEqual(await media(),beforeMaintenance,'rolled-back cleanup leaves waiting Telegram updates intact');
   assert.equal(await imageRef('waiting-image'),'waiting-image');
   await db.prepare('DROP TRIGGER abort_legacy_repair').run();
  }
  assert.equal((await tick()).status,200);
  const afterRepair=await observe();
  assert.ok(Object.entries(afterRepair).every(([path,value])=>value.status===(path===pair?404:200)&&!value.retired),JSON.stringify(afterRepair));
  if(telegram){
   const afterMedia=await media();
   assert.deepEqual(afterMedia.slice(0,3),[1,2,3].map(id=>({id,status:'failed',payload:null})),
    'the revision and all waiting media retire in the same repair');
   assert.deepEqual(afterMedia.slice(3),beforeMaintenance.slice(3));
  }
  assert.equal(await imageRef('waiting-image'),null);
  assert.equal(await imageRef('other-owner-image'),'other-owner-image');
  const stamp=id=>db.prepare("SELECT json_extract(data,'$.legacyWorkflowRepairVersion') AS version FROM records WHERE id=?").bind(id).first('version');
  assert.equal(await stamp('prior-erase'),1);
  assert.equal(await stamp('another-old-erase'),null,'one signed tick handles at most one qualifying root');
  await db.batch([reference('later-waiting-image',2),...(telegram?[update(6,'pending',{photo:[file]})]:[])]);
  assert.equal((await tick()).status,200);
  assert.equal(await stamp('another-old-erase'),1);
  assert.equal(await stamp('live-tombstone'),null,'a still-existing origin is outside legacy maintenance');
  assert.equal(await imageRef('later-waiting-image'),'later-waiting-image','a root with no copies does not purge current media');
  if(telegram)assert.deepEqual((await media()).at(-1),{id:6,status:'pending',payload:JSON.stringify({message:{date:Math.floor(now/1000),photo:[file]}})});
  assert.match((await read('/api/conversations/unproven-chat')).payload,/Independent history without erase proof/);
  assert.equal((await tick()).status,200);
  assert.equal(await db.prepare('SELECT value FROM keys WHERE key=?').bind('legacy-workflow-erase-repair-v1:'+actor).first('value'),'complete');
 }else if(phase.endsWith('retry')){
  const interruptedId=transitive?'second-order-answer':'workflow-answer';
  await db.prepare(`CREATE TRIGGER abort_copy_removal BEFORE DELETE ON records
   WHEN OLD.id='${interruptedId}' BEGIN SELECT RAISE(ABORT,'fixture interrupted host copy cleanup'); END;`).run();
  assert.equal((await api(root,'DELETE')).status,500);
  assert.equal(await revision(),0);
  for(const item of Object.values(await observe()))assert.deepEqual(item,{status:409,retired:false});
  assert.ok(await db.prepare("SELECT 1 AS present FROM records WHERE kind='workspace-forget-pending' AND owner=?").bind(actor).first());
  assert.ok(await db.prepare("SELECT 1 AS present FROM records WHERE id='workflow-answer'").first());
  assert.ok(await db.prepare("SELECT 1 AS present FROM records WHERE id=?").bind(interruptedId).first());
  await db.prepare('DROP TRIGGER abort_copy_removal').run();
 }
 if(!legacy)assert.equal((await api(root,'DELETE')).status,200);
 const after=await observe();
 assert.ok(Object.entries(after).every(([path,value])=>value.status===(path===pair?404:200)&&!value.retired),JSON.stringify(after));
 assert.equal((await api(root)).status,404);
 const retained=await (await api(host)).json();
 assert.equal(retained.conversation.title,title);
 assert.equal(retained.conversation.preview,legacyText);
 assert.equal(retained.conversation.messageCount,2);
 assert.deepEqual(retained.messages.map(row=>row.id),['legacy-answer','retained-user']);
 assert.equal(retained.messages[1].content,userText);
 const latest=await (await api('/api/conversations/separate-chat')).json();
 assert.equal(latest.conversation.messageCount,1);
 assert.equal(latest.conversation.preview,independentPreview);
 assert.deepEqual(latest.messages.map(row=>row.id),['safe-latest']);
 assert.equal(await status('copied-run'),'succeeded','removing displayed text does not rewrite provider outcome');
 assert.equal((await api('/api/workflows/runs/copied-run')).status,404);
 assert.equal((await api('/api/workflows/runs/copied-run/resume','POST')).status,200);
 assert.equal((await (await api(turn)).json()).status,'unavailable');
 assert.ok(await db.prepare("SELECT 1 AS present FROM records WHERE owner='foreign-owner' AND id='foreign-workflow'").first());
 const fence=await db.prepare(`SELECT data FROM records WHERE owner=? AND kind='forget-tombstone'
  AND data->>'$.targetKind'='conversation' AND data->>'$.targetId'='original-chat'`).bind(actor).first('data');
 assert.deepEqual(JSON.parse(fence),{targetKind:'conversation',targetId:'original-chat',workflowCopyIds:expectedCopyIds.sort(),
  ...(legacy?{legacyWorkflowRepairVersion:1}:{}),
 });
 assert.equal(await revision(),legacy?2:1);
 assert.equal((await api(root,'DELETE')).status,404);
 assert.equal(await revision(),legacy?2:1);
});
