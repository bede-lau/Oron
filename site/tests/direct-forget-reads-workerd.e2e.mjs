import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';

const origin='https://direct-private-read-fixture.chatgpt.site',owner='direct-private-fixture';
const privateText='The owner prefers short emails.';
const wikiText='Retired wiki echo fixture.';
const chatText='Retirement orchard conversation fixture.';
const independent='Independent data stays visible.';
const requestId='12345678-1234-4234-8234-123456789012';
const base='/api/conversations';
const routes={
 'conversation list':base,
 'conversation search':base+'/search?q=Retirement%20orchard',
 'conversation thread':base+'/retiring-chat',
 'conversation digest':base+'/retiring-chat/continuation',
 'conversation message pair':base+'/retiring-chat/messages/retiring-answer?userId=retiring-human',
 'turn receipt':'/api/turns/'+requestId+'?conversationId=retiring-chat',
 'wiki list':'/api/wiki',
 'wiki export':'/api/wiki/export',
 'vault export':'/api/wiki/vault',
 'vault conflicts':'/api/wiki/conflicts',
 'wiki detail':'/api/wiki/page/retiring-wiki',
 'unrelated wiki detail':'/api/wiki/page/safe-wiki',
 'memory learning status':'/api/memory/learning',
 'memory record detail':'/api/memory/retiring-memory',
 'privacy revision':'/api/privacy-revision',
};

for(const phase of ['root fence','all fences'])test('direct signed reads cannot disclose private data after '+phase,{timeout:25_000},async t=>{
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(path=>path!==cfg.main&&/\.m?js$/.test(path))]
  .map(path=>({type:'ESModule',path:join(compiled,path)}));
 const worker=new Miniflare({
  modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),
  bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin,OPENAI_API_KEY:'fixture-model-only',TOKEN_ENCRYPTION_KEY:Buffer.alloc(32).toString('base64')},
  async outboundService(request){
   assert.equal(new URL(request.url).origin,'https://api.openai.com');
   const body=await request.json();
   assert.equal(body.text?.format?.name,'personal_memory_facts');
   const evidence=JSON.parse(body.input).evidence[0];
   assert.match(evidence.content,/Fixture Owner prefers long emails/);
   const facts=[{factKey:'preference.writing.email_length',category:'preference',title:'Email length',
    content:'The owner prefers long emails.',quote:'Fixture Owner prefers long emails.',
    evidenceId:evidence.evidenceId,confidence:0.95}];
   return Response.json({output:[{type:'message',content:[{type:'output_text',text:JSON.stringify({facts})}]}]});
  },
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 for(const name of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()){
  const migrations=await readFile(join('drizzle',name),'utf8');
  for(const sql of migrations.split(';').filter(statement=>statement.trim()))await db.prepare(sql).run();
 }
 const now=Date.now();
 const insert=(id,kind,data,at=now)=>db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,owner,kind,JSON.stringify(data),at,at);
 const key=(id,value)=>db.prepare('INSERT INTO keys VALUES(?,?,?)').bind(id,value,now);
 const api=(path,{method,body,actor=owner}={})=>worker.dispatchFetch(origin+path,{
  method:method??(body===undefined?'GET':'POST'),
  headers:{origin,'content-type':'application/json','oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.test'},
  ...(body===undefined?{}:{body:JSON.stringify(body)}),
 });
 await db.batch([
  key('owner',owner),key('legacy-conversations:'+owner,'complete'),
  key('settings:'+owner,JSON.stringify({memoryLearning:{enabled:true,generation:1,updatedAt:now},memoryOwnerName:'Fixture Owner'})),
  insert('retiring-memory','memory',{origin:'user',reviewed:true,title:'Email length',content:privateText}),
  insert('derived-memory','memory',{origin:'user',reviewed:true,title:'Recalled fixture',content:chatText,memoryIds:['retiring-memory']}),
  insert('retiring-wiki','wiki-page',{title:'Retired wiki fixture',reviewed:true,content:wikiText,memoryIds:['retiring-memory']}),
  insert('vault-conflict-fixture','vault-conflict',{pageId:'retiring-wiki',status:'open',incoming:{title:'Retired',content:wikiText}}),
  insert('safe-wiki','wiki-page',{title:'Still current',reviewed:true,content:independent}),
  insert('retiring-chat','conversation',{title:'Retiring conversation',preview:chatText,messageCount:2}),
  insert('retiring-human','message',{role:'user',conversationId:'retiring-chat',content:'Test the remembered preference',memoryIds:['retiring-memory'],wikiIds:[]},now+1),
  insert('retiring-answer','message',{role:'assistant',conversationId:'retiring-chat',content:{summary:chatText,sections:[],sources:[],followUp:null},memoryIds:['derived-memory'],wikiIds:[]},now+2),
  insert('continuation:'+owner+':retiring-chat','continuation-summary',{conversationId:'retiring-chat',summary:chatText,privacyRevision:0,
   method:'extractive',builtAt:now,coveredCount:2,coveredMessageIds:['retiring-human','retiring-answer'],
   throughMessageId:'retiring-answer',throughCreatedAt:now+2,
   messageRefs:[{id:'retiring-answer',conversationId:'retiring-chat',updatedAt:now+2}],sourceRevisions:[],memoryIds:['derived-memory']}),
  ...Array.from({length:16},(_,index)=>insert('recent-'+index,'message',{role:'user',conversationId:'retiring-chat',content:'Unrelated recent input',
   generatedPrompt:true,memoryIds:[],wikiIds:[]},now+10+index)),
  insert('agent-run:'+owner+':'+requestId,'agent-run',{status:'succeeded',conversationId:'retiring-chat',messageId:'retiring-answer',userMessageId:'retiring-human',
   requestHash:'test',channel:'web',startedAt:now,privacyRevision:0}),
  insert('independent-chat','conversation',{title:'Independent conversation',preview:independent,messageCount:1}),
  insert('conflict-source','source',{provider:'drive',title:'Correspondence settings',status:'ready',revision:1,docSyncToken:'new-anchor'}),
  insert('conflict-document','source-document',{provider:'drive',sourceId:'conflict-source',documentId:'drive:fixture-file',parentRevision:1,
   syncToken:'new-anchor',url:'https://example.test/fixture',learningBody:'Fixture Owner prefers long emails.'}),
  insert('conflict-job','memory-learning-job',{anchorKind:'source-document',anchorId:'conflict-document',status:'queued'}),
  insert('existing-chat-job','memory-learning-job',{anchorKind:'message',anchorId:'retiring-human',status:'done'}),
 ]);
 const learning=await api('/api/memory/learn',{body:{limit:1}});
 assert.equal(learning.status,200);
 assert.equal((await learning.json()).conflicts,1,'a real memory-learning route seeded the conflict reviewed by the read API');
 const observations=async()=>{
  const response=await Promise.all(Object.entries(routes).map(async([name,path])=>{
   const result=await api(path);
   const body=await result.text();
   return [name,{status:result.status,chat:body.includes(chatText),wiki:body.includes(wikiText),memory:body.includes(privateText),
    independent:body.includes(independent),...(name==='turn receipt'?{turnStatus:JSON.parse(body).status}:{})}];
  }));
  return Object.fromEntries(response);
 };
 const before=await observations();
 assert.equal(before['conversation list'].chat,true);
 assert.equal(before['conversation search'].chat,true);
 assert.equal(before['conversation thread'].chat,true);
 assert.equal(before['conversation message pair'].chat,true);
 assert.equal(before['conversation digest'].chat,true);
 assert.equal(before['turn receipt'].chat,true);
 assert.equal(before['wiki list'].wiki,true);
 assert.equal(before['wiki export'].memory,true);
 assert.equal(before['vault export'].wiki,true);
 assert.equal(before['vault conflicts'].wiki,true);
 assert.equal(before['wiki detail'].wiki,true);
 assert.equal(before['memory learning status'].memory,true);
 assert.equal(before['memory record detail'].status,404);
 assert.equal(before['unrelated wiki detail'].independent,true);
 const interrupt=phase==='root fence'
  ? "AFTER INSERT ON records WHEN NEW.kind='forget-tombstone' AND json_extract(NEW.data,'$.targetId')='retiring-wiki'"
  : "BEFORE DELETE ON records WHEN OLD.kind='memory' AND OLD.id='retiring-memory'";
 await db.prepare(`CREATE TRIGGER fixture_privacy_interrupt ${interrupt} BEGIN SELECT RAISE(ABORT,'fixture interruption'); END;`).run();
 assert.equal((await api('/api/memory/retiring-memory',{method:'DELETE'})).status,500);
 const root=await db.prepare("SELECT id FROM records WHERE kind='forget-tombstone' AND json_extract(data,'$.targetId')='retiring-memory' AND owner=?").bind(owner).first();
 assert.ok(root,'the actual signed mutation published the privacy fence');
 const wikiFence=await db.prepare("SELECT id FROM records WHERE kind='forget-tombstone' AND json_extract(data,'$.targetId')='retiring-wiki' AND owner=?").bind(owner).first();
 assert.equal(!!wikiFence,phase==='all fences');
 assert.ok(await db.prepare("SELECT id FROM records WHERE owner=? AND kind='workspace-forget-pending'").bind(owner).first());
 assert.ok(await db.prepare("SELECT id FROM records WHERE owner=? AND kind='memory' AND id='retiring-memory'").bind(owner).first());
 const refused=await api('/api/memory',{body:{id:'retiring-memory',title:'Attempted edit',content:'Should refuse while retiring'}});
 assert.equal(refused.status,409);
 assert.equal((await api('/api/state')).status,409);
 const during=await observations();
 assert.equal(during['wiki detail'].status,404);
 assert.equal(during['unrelated wiki detail'].independent,true);
 assert.equal(during['turn receipt'].turnStatus,'unavailable');
 assert.equal(during['privacy revision'].status,200);
 assert.equal(during['memory record detail'].status,404);
 for(const name of ['conversation list','conversation search','conversation thread','conversation digest','conversation message pair',
  'wiki list','wiki export','vault export','vault conflicts','memory learning status']){
  assert.equal(during[name].status,409,name);
 }
 assert.equal((await api(base,{actor:'foreign-fixture'})).status,403);
 const unrelatedWrite=await api('/api/memory',{body:{title:'Independent new note',content:independent}});
 assert.equal(unrelatedWrite.status,200);
 assert.equal((await unrelatedWrite.json()).content,independent);
 const leaks=Object.entries(during).filter(([,item])=>item.chat||item.wiki||item.memory).map(([name])=>name);
 await db.prepare('DROP TRIGGER fixture_privacy_interrupt').run();
 assert.equal((await api('/api/memory/retiring-memory',{method:'DELETE'})).status,200);
 const completed=await observations();
 assert.equal(Object.values(completed).some(item=>item.chat||item.wiki||item.memory),false);
 assert.equal(completed['unrelated wiki detail'].independent,true);
 assert.deepEqual(leaks,[]);
});
