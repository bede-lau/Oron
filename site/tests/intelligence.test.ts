import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {formsStore} from '../lib/oron/forms.ts';
import {vaultStore,GithubVaultBridge} from '../lib/oron/vault.ts';
import {learningStore,evaluateSkill,validateSkill} from '../lib/oron/learning.ts';
import {conversationStore} from '../lib/oron/conversations.ts';
import {saveWikiProposals} from '../lib/oron/wiki.ts';
import {boundModelInput} from '../lib/oron/task-budget.ts';
import {planRoute} from '../lib/oron/router.ts';
function fixture(t:{after:(fn:()=>void)=>void}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('CREATE TABLE records (id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,data TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL)');
 const prepare=(sql:string,values:(string|number|null)[]=[])=>({bind:(...bound:(string|number|null)[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)||null,all:async()=>({results:sqlite.prepare(sql).all(...values)}),run:async()=>({success:true,meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 const database={prepare,batch:async(statements:ReturnType<typeof prepare>[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}}} as unknown as D1Database;
 const insert=(id:string,kind:string,data:unknown,owner='owner')=>sqlite.prepare('INSERT INTO records VALUES (?,?,?,?,1,1)').run(id,owner,kind,JSON.stringify(data));
 return {sqlite,database,insert};
}
const origin='https://oron.example';const fields=[{label:'Name',value:'Test owner'},{label:'Email',value:'owner@example.test'},{label:'Message',value:'Internal pilot'}];
test('form pilot inspects actual supported capability, binds approval and prevents duplicate receipts',async t=>{
 const {database,insert}=fixture(t);const forms=formsStore(database);
 insert('d','draft',{title:'Test',url:origin+'/api/forms/pilot',fields});
 assert.equal((await forms.inspect('owner',origin+'/api/forms/pilot',origin)).supported,true);
 assert.equal((await forms.inspect('owner','https://lu.ma/example',origin)).capability,'manual-handoff');
 const approved=await forms.approve('owner','d',fields,origin);assert.equal(approved.status,'approved');
 const result=await forms.execute('owner','d',origin);assert.equal(result.status,'received');assert.equal(result.receipt?.scope,'internal-test-fixture');
 await assert.rejects(forms.execute('owner','d',origin),/already used/);
 assert.equal((await forms.reconcile('owner','d')).status,'received');await assert.rejects(forms.reconcile('another','d'),/not found/);
});
test('changed fields, expiry and destination invalidate form authorization',async t=>{
 const {database,insert,sqlite}=fixture(t);const forms=formsStore(database);insert('d','draft',{title:'Test',url:origin+'/api/forms/pilot',fields});
 await forms.approve('owner','d',fields,origin);sqlite.prepare("UPDATE records SET data=json_set(data,'$.fields[0].value','Changed') WHERE id='d'").run();
 await assert.rejects(forms.execute('owner','d',origin),/changed/);
 await forms.approve('owner','d',fields,origin);sqlite.prepare("UPDATE records SET data=json_set(data,'$.approval.expiresAt',1) WHERE id='d'").run();await assert.rejects(forms.execute('owner','d',origin),/expired/);
 await forms.approve('owner','d',fields,origin);sqlite.prepare("UPDATE records SET data=json_set(data,'$.url','https://lu.ma/example') WHERE id='d'").run();await assert.rejects(forms.execute('owner','d',origin),/owner to submit/);
});
test('uncertain execution remains consumed and recovery never resubmits',async t=>{
 const {database,insert}=fixture(t);const forms=formsStore(database);insert('d','draft',{title:'Test',url:origin+'/api/forms/pilot',fields});await forms.approve('owner','d',fields,origin);
 const broken={...database,batch:async()=>{throw new Error('interrupted');}} as unknown as D1Database;assert.equal((await formsStore(broken).execute('owner','d',origin)).status,'unknown');
 assert.equal((await forms.reconcile('owner','d')).status,'unknown');await assert.rejects(forms.execute('owner','d',origin),/already used/);
});
test('vault import preserves newer app edits and source provenance while imports require review',async t=>{
 const {database,insert,sqlite}=fixture(t);const vault=vaultStore(database);insert('s','source',{status:'ready',revision:1});insert('wiki','wiki-page',{title:'Note',content:'Original',sourceIds:['s'],links:[],reviewed:true,version:1});
 const exported=await vault.export('owner');const edited={...exported.files[0],content:exported.files[0].content.replace('Original','Obsidian edit')};
 assert.deepEqual((await vault.import('owner',[edited])).imported,['wiki']);const saved=JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='wiki'").get()?.data));assert.equal(saved.content,'Obsidian edit');assert.equal(saved.reviewed,false);
 const conflict=await vault.import('owner',[{...edited,content:edited.content.replace('Obsidian edit','Competing edit')}]);assert.equal(conflict.conflicts.length,1);assert.equal(conflict.conflicts[0].incoming.content,'Competing edit');assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='wiki'").get()?.data)).content,'Obsidian edit');
 const latest=(await vault.export('owner')).files[0];const forged={...latest,content:latest.content.replace('source_ids: ["s"]','source_ids: ["other"]')};assert.equal((await vault.import('owner',[forged])).conflicts.length,1);
 assert.equal((await vault.export('another')).files.length,0);await assert.rejects(vault.import('owner',[{path:'../../secret.md',content:'bad'}]),/exported pages/);
});
test('Git vault bridge rejects conflicting writes and only uses fixed API destinations',async t=>{
 const {database,insert}=fixture(t);insert('wiki','wiki-page',{title:'Note',content:'body',sourceIds:[],links:[],version:1});const file=(await vaultStore(database).export('owner')).files[0];let request:RequestInit|undefined;
 const bridge=new GithubVaultBridge('private-token','owner/vault','main','Oron',async(url,init)=>{assert.match(String(url),/^https:\/\/api.github.com\/repos\/owner\/vault\/contents\/Oron\/pages\//);request=init;return Response.json({message:'conflict'},{status:409});});
 await assert.rejects(bridge.write([{...file,sha:'a'.repeat(40)}]),/409/);assert.equal(request?.method,'PUT');assert.equal(JSON.parse(String(request?.body)).sha,'a'.repeat(40));
 await assert.rejects(bridge.read(['../secrets']),/Only exported/);
});
test('full-message retrieval searches older sessions and source forgetting removes copied bodies and previews',async t=>{
 const {database,insert}=fixture(t);insert('s','source',{status:'ready',revision:1});const chats=conversationStore(database),a=await chats.create('owner'),b=await chats.create('owner');await chats.append('owner',a.id,'Hidden old copper wording',{summary:'Copper plan'},{sourceIds:['s'],sourceRevisions:[{id:'s',revision:1}]});for(let i=0;i<30;i++)await chats.append('owner',a.id,'New '+i,{summary:'Next'});
 await chats.append('owner',b.id,'Copper elsewhere',{summary:'Unscoped'});assert.equal((await chats.search('owner','copper',{selectedSourceIds:['s']})).matches.length,2);assert.equal((await chats.search('owner','copper',{selectedSourceIds:[]})).matches.length,0);assert.equal((await chats.search('another','copper')).matches.length,0);
 insert('legacy','message',{role:'assistant',content:'Legacy capture',conversationId:a.id});await chats.forgetSources('owner',['s']);assert.equal((await chats.search('owner','copper',{selectedSourceIds:['s']})).matches.length,0);assert.equal((await chats.get('owner',a.id))?.preview,'');assert.equal((await chats.search('owner','legacy')).matches.length,0);assert.equal((await chats.messages('owner',b.id))?.messages.length,2);
});
const definition={title:'Concise answer',template:'Answer: {{input}}',maxOutputChars:100,capabilities:['draft_reply'] as ['draft_reply'],fixtures:[{id:'a',input:'A',expectedOutput:'Answer: A',heldOut:false},{id:'b',input:'B',expectedOutput:'Answer: B',heldOut:false},{id:'held',input:'C',expectedOutput:'Answer: C',heldOut:true}]};
test('skill replay, explicit promotion and rollback preserve privileges',async t=>{
 const {database}=fixture(t);const learning=learningStore(database);const outcome=await learning.recordOutcome('owner',{objective:'Draft reply',result:'corrected',observableResult:'Too long',correction:'Use one line'});const proposal=await learning.propose('owner',{definition,outcomeIds:[outcome.id]});await assert.rejects(learning.promote('owner',proposal.id),/evaluation/);const evaluated=await learning.evaluate('owner',proposal.id);assert.equal(evaluated.evaluation.pass5,1);assert.equal(evaluated.evaluation.runs.length,15);const skill=await learning.promote('owner',proposal.id);assert.equal((await learning.execute('owner',skill.id,'Test')).output,'Answer: Test');const rollback=await learning.rollback('owner',skill.id,1);assert.deepEqual(rollback.privileges,['draft_reply']);assert.equal(rollback.version,2);await assert.rejects(learning.execute('another',skill.id,'Test'),/not found/);
 assert.throws(()=>validateSkill({...definition,capabilities:['submit_form']}),/cannot gain/);assert.equal(evaluateSkill({...definition,fixtures:definition.fixtures.map(f=>({...f,expectedOutput:'Incorrect'}))}).passed,false);
});
test('learning dependency reads use ordered batches of four and retain revocation rejection',{timeout:5000},async t=>{
 const {database,insert,sqlite}=fixture(t);for(const id of ['s1','s2','s3','s4','s5'])insert(id,'source',{status:'ready',revision:1});
 function barrier(){
  let entered!:()=>void,released!:()=>void;
  const observed=new Promise<void>(resolve=>{entered=resolve;});
  const wait=new Promise<void>(resolve=>{released=resolve;});
  return {entered,observed,wait,released};
 }
 const batch=barrier(),last=barrier(),reads:(string|number|null)[][]=[];
 const gated={...database,prepare:(sql:string)=>{
  const statement=database.prepare(sql);
  return {...statement,bind:(...values:(string|number|null)[])=>{
   const bound=statement.bind(...values);
   if(sql.startsWith('WITH requested_record_ids'))return {...bound,all:async()=>{
    reads.push(values.slice(0,-2));batch.entered();await batch.wait;
    const result=await bound.all();
    return {...result,results:result.results.toReversed()};
   }};
   if(sql.startsWith('SELECT * FROM records WHERE owner=? AND kind=? AND id=?')&&values[1]==='source')return {...bound,first:async()=>{
    reads.push([values[2]]);last.entered();await last.wait;return bound.first();
   }};
   return bound;
  }};
 }} as unknown as D1Database;
 t.after(()=>{batch.released();last.released();});
 const pending=learningStore(gated).recordOutcome('owner',{objective:'Parallel provenance',result:'success',observableResult:'Reviewed',sourceIds:['s1','s2','s3','s4','s5']});
 const early=pending.then(()=>assert.fail('The outcome settled before its dependency reads completed.'));
 await Promise.race([batch.observed,early]);assert.deepEqual(reads,[['s1','s2','s3','s4']]);
 batch.released();
 await Promise.race([last.observed,early]);assert.deepEqual(reads,[['s1','s2','s3','s4'],['s5']]);last.released();
 const outcome=await pending;assert.deepEqual(outcome.sourceIds,['s1','s2','s3','s4','s5']);

 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','revoked') WHERE id='s3'").run();
 await assert.rejects(learningStore(database).recordOutcome('owner',{objective:'Revoked source',result:'success',observableResult:'Reviewed',sourceIds:['s1','s2','s3','s4','s5']}),/removed, changed or revoked/);
 assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='task-outcome'").get()?.count,1);
});
test('routing only escalates under explicit enablement and enforces configured output budget',()=>{
 assert.equal(planRoute('Hello',false).tier,'fast');assert.equal(planRoute('Compare current prices',false).web,true);assert.equal(planRoute('Reason through this',false,{reasoning:'reasoner',reasoningEnabled:true},false).tier,'fast');assert.equal(planRoute('Reason through this',false,{reasoning:'reasoner',reasoningEnabled:true},true).tier,'reasoning');assert.throws(()=>planRoute('Hello',false,{maxCostUsd:.001,outputUsdPerMillion:{'gpt-6-luna':10}}),/cost limit/);
});

test('atomic conversation append rejects late source revocation and memory deletion',async t=>{
 const {database,insert,sqlite}=fixture(t);const chats=conversationStore(database),conversation=await chats.create('owner');insert('s','source',{status:'ready',revision:1});insert('m','memory',{content:'Saved private fact'});
 const provenance={sourceIds:['s'],sourceRevisions:[{id:'s',revision:1}],memoryIds:['m']};
 assert.ok(await chats.append('owner',conversation.id,'Grounded question',{summary:'Grounded reply'},provenance));
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','revoked') WHERE id='s'").run();assert.equal(await chats.append('owner',conversation.id,'Late question',{summary:'Late reply'},provenance),null);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','ready') WHERE id='s'").run();sqlite.prepare("DELETE FROM records WHERE id='m'").run();assert.equal(await chats.append('owner',conversation.id,'Late memory',{summary:'Fact'},provenance),null);
 await chats.forgetMemories('owner',['m']);assert.equal((await chats.messages('owner',conversation.id))?.messages.length,0);assert.equal((await chats.get('owner',conversation.id))?.preview,'');
});
test('vault conflict copy keeps source provenance and requires a fresh current hash',async t=>{
 const {database,insert,sqlite}=fixture(t);const vault=vaultStore(database);insert('s','source',{status:'ready',revision:1});insert('note','wiki-page',{title:'Note',content:'Original',sourceIds:['s'],links:[],version:1,reviewed:true});const file=(await vault.export('owner')).files[0];
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','App changed','$.version',2) WHERE id='note'").run();const result=await vault.import('owner',[{...file,content:file.content.replace('Original','Vault changed')}]);const resolved=await vault.resolve('owner',result.conflicts[0].id,'copy');
 const copy=JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get(resolved.pageId)?.data));assert.equal(copy.content,'Vault changed');assert.deepEqual(copy.sourceIds,['s']);assert.equal(copy.reviewed,false);assert.equal((await vault.conflicts('owner')).length,0);await assert.rejects(vault.resolve('owner',result.conflicts[0].id,'copy'),/already resolved/);
});

test('vault imports reject revoked direct and transitive source context without keeping conflicts',async t=>{
 for(const lineage of ['direct','transitive'] as const){
  const {database,insert,sqlite}=fixture(t);insert('source','source',{status:'ready',revision:1});
  if(lineage==='transitive')insert('memory','memory',{content:'Private parent',sourceIds:['source']});
  insert('note','wiki-page',{title:'Private note',content:'Original',sourceIds:lineage==='direct'?['source']:[],memoryIds:lineage==='transitive'?['memory']:[],version:1});
  const vault=vaultStore(database),file=(await vault.export('owner')).files[0],edited={...file,content:file.content.replace('Original','Incoming private text')};
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','revoked') WHERE id='source'").run();
  await assert.rejects(vault.import('owner',[edited]),/private context was forgotten/i,lineage);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='vault-conflict'").get()?.count,0,lineage);
 }
});


test('atomic wiki saves cannot resurrect sources revoked during compilation',async t=>{
 const {database,insert,sqlite}=fixture(t);insert('s','source',{status:'ready',revision:1});
 const page={id:'wiki',title:'Proposal',content:'Derived private fact',sourceIds:['s'],contextSourceIds:['s'],sourceRevisions:[{id:'s',revision:1}],reviewed:false,version:1};
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','revoked') WHERE id='s'").run();assert.equal(await saveWikiProposals(database,'owner',[page],[{id:'s',revision:1}]),false);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='wiki-page'").get()?.count,0);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','ready','$.revision',2) WHERE id='s'").run();assert.equal(await saveWikiProposals(database,'owner',[page],[{id:'s',revision:1}]),false);
 assert.equal(await saveWikiProposals(database,'owner',[{...page,sourceRevisions:[{id:'s',revision:2}]}],[{id:'s',revision:2}]),true);
});

test('wiki save rechecks current and captured expiry in numeric and ISO forms',async t=>{
 const {database,insert}=fixture(t);
 const now=Date.now();
 const expired=[now-60000,String(now-60000),new Date(now-60000).toISOString(),'invalid expiry'];
 for(const [index,expiresAt] of expired.entries()){
  const id=`expired-${index}`;insert(id,'source',{status:'ready',revision:1,expiresAt});
  const page={id:`page-${index}`,title:'Expired proposal',content:'Captured claim',sourceIds:[id],reviewed:false};
  assert.equal(await saveWikiProposals(database,'owner',[page],[{id,revision:1}]),false);
 }
 for(const [index,expiresAt] of [now+3600000,String(now+3600000),new Date(now+3600000).toISOString()].entries()){
  const id=`future-${index}`;insert(id,'source',{status:'ready',revision:1,expiresAt});
  const page={id:`future-page-${index}`,title:'Current proposal',content:'Captured claim',sourceIds:[id],reviewed:false};
  assert.equal(await saveWikiProposals(database,'owner',[page],[{id,revision:1,expiresAt}]),true);
  assert.equal(await saveWikiProposals(database,'owner',[{...page,id:`late-${index}`}],[{id,revision:1,expiresAt:new Date(now-60000).toISOString()}]),false,'An extended parent expiry cannot extend the original capture deadline');
 }
 insert('stale','source',{status:'stale',revision:1});
 assert.equal(await saveWikiProposals(database,'owner',[{id:'stale-page',sourceIds:['stale']}],[{id:'stale',revision:1}]),false);
});

test('wiki save refuses a source or captured deadline reached before the atomic statement',async t=>{
 for(const field of ['source','capture']){
  const {database,sqlite,insert}=fixture(t);
  let clock=Date.UTC(2030,0,1,12);
  const expiresAt=clock+100;
  sqlite.function('unixepoch',{varargs:true},(...args)=>args.length===1?clock/1000:Date.parse(String(args[0]))/1000);
  const fakeNow=t.mock.method(Date,'now',()=>clock);
  const sourceDeadline=field==='source'?expiresAt:expiresAt+500;
  insert('source','source',{status:'ready',revision:1,expiresAt:sourceDeadline});
  const records=[{id:'page',content:'Captured evidence',sourceIds:['source']}];
  const refs=[{id:'source',revision:1,expiresAt:field==='capture'?expiresAt:expiresAt+500}];
  const original=database.batch.bind(database);
  database.batch=async statements=>{clock=expiresAt;return original(statements);};
  try{
   assert.equal(await saveWikiProposals(database,'owner',records,refs),false,field);
   assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='wiki-page'").get()?.count,0);
  }finally{fakeNow.mock.restore();}
 }
});

test('wiki save gives all pages one admitted deadline, even if the clock crosses it after the write',async t=>{
 const {database,sqlite,insert}=fixture(t);
 let clock=Date.UTC(2030,0,1,12);
 const expiresAt=clock+100;
 sqlite.function('unixepoch',{varargs:true},(...args)=>args.length===1?clock/1000:Date.parse(String(args[0]))/1000);
 insert('source','source',{status:'ready',revision:1,expiresAt});
 const pages=['first','second'].map(id=>({id,content:id,sourceIds:['source']}));
 const original=database.batch.bind(database);
 database.batch=statements=>original(statements.map(statement=>{
  const run=statement.run.bind(statement);
  return Object.assign(statement,{run:async()=>{const result=await run();clock=expiresAt;return result;}});
 }));
 assert.equal(await saveWikiProposals(database,'owner',pages,[{id:'source',revision:1,expiresAt}]),true);
 assert.deepEqual(sqlite.prepare("SELECT id,json_extract(data,'$.content') AS body FROM records WHERE kind='wiki-page' ORDER BY id").all()
  .map(row=>[row.id,row.body]),[['first','first'],['second','second']]);
});

test('skill proposal and promotion cannot recreate derived records after concurrent forgetting',async t=>{
 const {database,insert,sqlite}=fixture(t);insert('s','source',{status:'ready',revision:1});const learning=learningStore(database);const outcome=await learning.recordOutcome('owner',{objective:'Draft',result:'corrected',observableResult:'Reviewed',sourceIds:['s']});
 let deletionKind='task-outcome';let armed=true;
 const racing={...database,prepare:(sql:string)=>{const statement=database.prepare(sql);return {...statement,bind:(...values:unknown[])=>{const bound=statement.bind(...values);return {...bound,run:async()=>{if(armed&&sql.includes('SELECT ?,?,?,?,?,?')){armed=false;sqlite.prepare('DELETE FROM records WHERE kind=?').run(deletionKind);}return bound.run();}};}};}} as unknown as D1Database;
 await assert.rejects(learningStore(racing).propose('owner',{definition,outcomeIds:[outcome.id]}),/forgotten/);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='skill-proposal'").get()?.count,0);
 const newOutcome=await learning.recordOutcome('owner',{objective:'Draft',result:'corrected',observableResult:'Reviewed',sourceIds:['s']});const proposal=await learning.propose('owner',{definition,outcomeIds:[newOutcome.id]});await learning.evaluate('owner',proposal.id);armed=true;deletionKind='source';await assert.rejects(learningStore(racing).promote('owner',proposal.id),/forgotten/);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='skill'").get()?.count,0);
});


test('model input budget removes old context while preserving the owner request and selected evidence',()=>{
 const current={role:'user',content:'My current question'};const reference={context:'Evidence only',memories:Array.from({length:50},()=>({content:'m'.repeat(3000)})),wiki:[],sources:[{id:'s',content:'Selected evidence'}]};
 const bounded=boundModelInput([{role:'user',content:JSON.stringify(reference)},...Array.from({length:16},()=>({role:'assistant',content:'h'.repeat(12000)})),current]);assert.ok(bounded.inputChars<=64000);assert.deepEqual(bounded.input.at(-1),current);assert.match(bounded.input[0].content,/Selected evidence/);assert.ok(bounded.dropped.memories>0);
});

test('vault metadata and Git repository traversal are rejected as validation errors',async t=>{
 const {database,insert}=fixture(t);insert('note','wiki-page',{title:'Note',content:'Body',sourceIds:[],links:[],version:1});const vault=vaultStore(database),file=(await vault.export('owner')).files[0];
 await assert.rejects(vault.import('owner',[{...file,content:file.content.replace('title: "Note"','title: unquoted malformed')}]),TypeError);
 assert.throws(()=>new GithubVaultBridge('token','../vault','main'),TypeError);assert.throws(()=>new GithubVaultBridge('token','owner/..','main'),TypeError);
});


test('outcome inserts atomically reject concurrent forgetting of source, memory, wiki and task capture',async t=>{
 const {database,insert,sqlite}=fixture(t);const learning=learningStore(database);
 insert('s','source',{status:'ready',revision:1});insert('m','memory',{content:'Private profile'});insert('w','wiki-page',{content:'Private derived fact'});
 let deleteId='';const racing={...database,prepare:(sql:string)=>{const statement=database.prepare(sql);return {...statement,bind:(...values:unknown[])=>{const bound=statement.bind(...values);return {...bound,run:async()=>{if(deleteId&&sql.includes('SELECT ?,?,?,?,?,?')){sqlite.prepare('DELETE FROM records WHERE id=?').run(deleteId);deleteId='';}return bound.run();}};}};}} as unknown as D1Database;
 const guarded=learningStore(racing),input={objective:'Private objective',result:'success',observableResult:'Reviewed',sourceIds:['s'],memoryIds:['m'],wikiIds:['w'],sourceRevisions:[{id:'s',revision:1}]};
 for(const [id,kind,data] of [['s','source',{status:'ready',revision:1}],['m','memory',{content:'Private profile'}],['w','wiki-page',{content:'Private derived fact'}]] as const){deleteId=id;await assert.rejects(guarded.recordOutcome('owner',input),/forgotten/);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='task-outcome'").get()?.count,0);insert(id,kind,data);}
 insert('capture','task-capture',{sourceIds:['s'],sourceRevisions:[{id:'s',revision:1}],memoryIds:['m'],wikiIds:['w'],expiresAt:Date.now()+60000});deleteId='capture';await assert.rejects(guarded.recordSystemOutcome('owner',{...input,taskCaptureId:'capture'}),/forgotten/);assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='task-outcome'").get()?.count,0);
 insert('capture','task-capture',{sourceIds:['s'],sourceRevisions:[{id:'s',revision:1}],expiresAt:Date.now()+60000});sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='s'").run();await assert.rejects(learning.recordSystemOutcome('owner',{...input,taskCaptureId:'capture'}),/forgotten/);await assert.rejects(learning.recordOutcome('owner',input),/forgotten/);
 sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',1) WHERE id='s'").run();const recorded=await learning.recordSystemOutcome('owner',{...input,taskCaptureId:'capture',usage:{input_tokens:7,output_tokens:3}});assert.deepEqual(recorded.usage,{input_tokens:7,output_tokens:3});
});
