import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Log,LogLevel,Miniflare} from 'miniflare';

const origin='https://source-erase-fixture.chatgpt.site';
const owner='source-erase-fixture';
const foreign='foreign-fixture';
const privateText='Pale granite birdhouse fixture response.';
const source='/api/sources/fixture-source';
const thread='/api/conversations/fixture-chat';
const privateProjections=['/api/state','/api/conversations',thread,'/api/export'];

async function fixture(t){
 const compiled=join(process.cwd(),'dist','server');
 const cfg=JSON.parse(await readFile(join(compiled,'wrangler.json'),'utf8'));
 const modules=[cfg.main,...(await readdir(compiled,{recursive:true})).filter(path=>path!==cfg.main&&/\.m?js$/.test(path))]
  .map(path=>({type:'ESModule',path:join(compiled,path)}));
 const worker=new Miniflare({
  modules,modulesRoot:compiled,compatibilityFlags:cfg.compatibility_flags,compatibilityDate:cfg.compatibility_date,
  d1Databases:['DB'],r2Buckets:['BUCKET'],log:new Log(LogLevel.WARN),
  bindings:{SITE_OWNER_PRIVATE:'true',SITE_ORIGIN:origin,TOKEN_ENCRYPTION_KEY:Buffer.alloc(32).toString('base64')},
  outboundService(){assert.fail('No fixture may call a provider');},
 });
 t.after(()=>worker.dispose());
 const db=await worker.getD1Database('DB');
 for(const name of (await readdir('drizzle')).filter(file=>file.endsWith('.sql')).sort()){
  for(const sql of (await readFile(join('drizzle',name),'utf8')).split(';').filter(statement=>statement.trim()))await db.prepare(sql).run();
 }
 const now=Date.now();
 const key=(id,value)=>db.prepare('INSERT INTO keys VALUES(?,?,?)').bind(id,value,now);
 const insert=(id,kind,data,actor=owner)=>db.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').bind(id,actor,kind,JSON.stringify(data),now,now);
 const api=(path,method='GET',actor=owner,body)=>worker.dispatchFetch(origin+path,{
  method,headers:{origin,'content-type':'application/json','oai-authenticated-user-id':actor,'oai-authenticated-user-email':actor+'@example.test'},
  ...(body===undefined?{}:{body:JSON.stringify(body)}),
 });
 const projections=async()=>Object.fromEntries(await Promise.all(privateProjections.map(async path=>{
  const result=await api(path);
  return [path,{status:result.status,containsPrivateText:(await result.text()).includes(privateText)}];
 })));
 const kind=id=>db.prepare('SELECT kind FROM records WHERE id=?').bind(id).first('kind');
 const manifest=async()=>(await db.prepare(`SELECT data FROM records WHERE owner=? AND kind='source-revocation-target'
  ORDER BY data->>'$.targetId'`).bind(owner).all()).results.map(row=>JSON.parse(row.data));
 const revision=async()=>(await (await api('/api/privacy-revision')).json()).privacyRevision;
 await db.batch([
  key('owner',owner),key('legacy-conversations:'+owner,'complete'),
  insert('fixture-source','source',{provider:'note',status:'ready',content:privateText,title:'Fixture source',revision:1}),
  insert('fixture-middle','memory',{origin:'user',reviewed:true,title:'Fixture middle',content:privateText,sourceIds:['fixture-source']}),
  insert('fixture-top','memory',{origin:'user',reviewed:true,title:'Fixture top',content:privateText,memoryIds:['fixture-middle']}),
  insert('fixture-chat','conversation',{title:privateText,preview:privateText,messageCount:1}),
  insert('fixture-answer','message',{role:'assistant',conversationId:'fixture-chat',content:{summary:privateText,sections:[],sources:[],followUp:null},sourceIds:[],memoryIds:['fixture-top'],wikiIds:[]}),
  insert('independent-message','message',{role:'user',conversationId:'fixture-chat',content:'Independent prompt',sourceIds:[],memoryIds:[],wikiIds:[]}),
  insert('foreign-memory','memory',{content:'Foreign fixture',sourceIds:['fixture-source']},foreign),
 ]);
 return {db,insert,api,projections,kind,manifest,revision};
}

test('a signed source erase retry removes chats linked only through already deleted descendants',{timeout:25_000},async t=>{
 const {db,api,projections,kind,manifest,revision}=await fixture(t);
 assert.ok(Object.values(await projections()).every(item=>item.status===200&&item.containsPrivateText));
 await db.prepare("CREATE TRIGGER interrupt_source_chat_cleanup BEFORE DELETE ON records WHEN OLD.id='fixture-answer' BEGIN SELECT RAISE(ABORT,'fixture interruption after deleting ancestors'); END;").run();
 assert.equal((await api(source,'DELETE')).status,500);
 assert.equal(await kind('fixture-middle'),null,'the intermediary was already physically removed');
 assert.equal(await kind('fixture-top'),null,'the directly linked derivative was already physically removed');
 assert.equal(await kind('fixture-answer'),'message','the real conversation purge rolled back');
 assert.equal(await revision(),0);
 const interruptedTargets=await manifest();
 await db.prepare('DROP TRIGGER interrupt_source_chat_cleanup').run();
 const retried=await api(source,'DELETE');
 assert.equal(retried.status,200);
 assert.deepEqual(await retried.json(),{ok:true});
 assert.equal(await kind('fixture-source'),null);
 assert.ok(await revision()>0);
 const after=await projections();
 assert.ok(Object.values(after).every(item=>item.status===200&&!item.containsPrivateText),JSON.stringify(after));
 assert.deepEqual(interruptedTargets,['fixture-middle','fixture-top'].map(targetId=>({
  operation:JSON.stringify([owner,'fixture-source',2,null]),targetId,targetKind:'memory',
 })),'restart state retains only owner-scoped identities');
 assert.equal(await kind('fixture-answer'),null);
 assert.deepEqual(await manifest(),[],'completion clears the identifiers for this revocation');
 assert.match(await (await api(thread)).text(),/Independent prompt/);
 assert.equal(await kind('foreign-memory'),'memory');
 assert.equal((await api(thread,'GET',foreign)).status,403);
});

test('the committed source revocation refuses prior projections and signed reads resume an aged cleanup',{timeout:25_000},async t=>{
 const {db,insert,api,projections,kind,revision}=await fixture(t);
 const tiedWiki='/api/wiki/page/fixture-wiki';
 const independentWiki='/api/wiki/page/independent-wiki';
 await db.batch([
  insert('fixture-wiki','wiki-page',{title:'Derived wiki',version:1,reviewed:true,content:privateText,memoryIds:['fixture-top']}),
  insert('independent-wiki','wiki-page',{title:'Independent wiki',version:1,reviewed:true,content:'Independent knowledge'}),
 ]);
 assert.match(await (await api(tiedWiki)).text(),/Pale granite birdhouse/);
 const markdown=await api('/api/export');
 assert.equal(markdown.headers.get('content-type'),'text/markdown; charset=utf-8');
 assert.equal(markdown.headers.get('content-disposition'),'attachment; filename="Oron.md"');
 assert.match(await markdown.text(),/^# Oron knowledge/);
 await db.prepare(`CREATE TRIGGER interrupt_source_target_capture BEFORE INSERT ON records
  WHEN NEW.kind='source-revocation-target' BEGIN SELECT RAISE(ABORT,'fixture interruption before capturing targets'); END;`).run();
 assert.equal((await api(source,'DELETE')).status,500);
 const retired=JSON.parse(await db.prepare("SELECT data FROM records WHERE owner=? AND id='fixture-source'").bind(owner).first('data'));
 assert.equal(retired.status,'revoking');
 assert.equal(retired.accessStatus,'revoked');
 assert.equal(retired.content,'');
 assert.equal(await kind('fixture-top'),'memory');
 assert.equal(await revision(),0);
 const during=await projections();
 assert.ok(Object.values(during).every(item=>item.status===409&&!item.containsPrivateText),JSON.stringify(during));
 assert.equal((await api(tiedWiki)).status,404);
 assert.match(await (await api(independentWiki)).text(),/Independent knowledge/);
 assert.equal((await api(tiedWiki,'GET',foreign)).status,403);
 const pending=()=>db.prepare(`SELECT data FROM records WHERE owner=? AND kind='workspace-forget-pending'
  AND data->>'$.targetKind'='source'`).bind(owner).first('data');
 assert.deepEqual(JSON.parse(await pending()),{targetKind:'source',targetId:'fixture-source',revision:2,generation:null});
 await db.prepare('DROP TRIGGER interrupt_source_target_capture').run();
 await db.prepare("CREATE TRIGGER interrupt_wiki_purge BEFORE DELETE ON records WHEN OLD.id='fixture-wiki' BEGIN SELECT RAISE(ABORT,'fixture interruption before deleting the wiki'); END;").run();
 assert.equal((await api(source,'DELETE')).status,500);
 assert.equal(await kind('fixture-top'),null);
 assert.equal(await kind('fixture-wiki'),'wiki-page');
 assert.equal((await api(tiedWiki)).status,404,'the durable target protects the wiki after its ancestry breaks');
 await db.prepare('DROP TRIGGER interrupt_wiki_purge').run();
 await db.prepare("UPDATE records SET updated_at=0 WHERE owner=? AND kind='workspace-forget-pending'").bind(owner).run();
 assert.equal((await api('/api/state')).status,409);
 const deadline=Date.now()+5000;
 while(await pending()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(await pending(),null,'authenticated recovery releases the exact source gate');
 assert.equal(await kind('fixture-source'),null);
 assert.equal(await kind('fixture-wiki'),null);
 assert.equal(await kind('fixture-answer'),null);
 assert.ok(await revision()>0);
 const after=await projections();
 assert.ok(Object.values(after).every(item=>item.status===200&&!item.containsPrivateText),JSON.stringify(after));
});

test('an aged erase marker cannot remove a source restored through the signed API at a newer revision',{timeout:25_000},async t=>{
 const {db,api,kind,manifest,revision}=await fixture(t);
 const reference='fixture:restored-source';
 await db.prepare("UPDATE records SET data=json_set(data,'$.reference',?) WHERE owner=? AND id='fixture-source'").bind(reference,owner).run();
 await db.prepare(`CREATE TRIGGER interrupt_before_old_chat_cleanup BEFORE DELETE ON records
  WHEN OLD.id='fixture-answer' BEGIN SELECT RAISE(ABORT,'fixture interruption after deleting old ancestors'); END;`).run();
 assert.equal((await api(source,'DELETE')).status,500);
 assert.equal((await manifest()).length,2);
 await db.prepare('DROP TRIGGER interrupt_before_old_chat_cleanup').run();
 const restored=await api('/api/sources','POST',owner,{provider:'note',title:'Restored source',content:'Current independent evidence',reference,restore:true});
 assert.equal(restored.status,200);
 const confirmed=await restored.json();
 assert.equal(confirmed.id,'fixture-source');
 assert.equal(confirmed.revision,3);
 assert.equal(confirmed.status,'ready');
 const marker=()=>db.prepare("SELECT id FROM records WHERE owner=? AND kind='workspace-forget-pending'").bind(owner).first('id');
 assert.notEqual(await marker(),null);
 await db.prepare("UPDATE records SET updated_at=0 WHERE owner=? AND kind='workspace-forget-pending'").bind(owner).run();
 assert.equal((await api('/api/state')).status,409);
 const deadline=Date.now()+5000;
 while(await marker()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,20));
 assert.equal(await marker(),null);
 assert.deepEqual(await manifest(),[]);
 assert.equal(await revision(),0,'stale recovery never advances the current archive epoch');
 assert.equal(await kind('fixture-source'),'source');
 const current=JSON.parse(await db.prepare("SELECT data FROM records WHERE owner=? AND id='fixture-source'").bind(owner).first('data'));
 assert.equal(current.revision,3);
 assert.equal(current.status,'ready');
 assert.equal(current.content,'Current independent evidence');
});
