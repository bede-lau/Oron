import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const testEnv:Data={};(globalThis as unknown as Data).__oronForgetRaceTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-forget-race-test:env',shortCircuit:true};if(specifier==='@/app/chatgpt-auth')return {url:'oron-forget-race-test:identity',shortCircuit:true};if(specifier.startsWith('./')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);return next(specifier,context);},load(url,context,next){if(url==='oron-forget-race-test:env')return {format:'module',source:'export const env=globalThis.__oronForgetRaceTestEnv;',shortCircuit:true};if(url==='oron-forget-race-test:identity')return {format:'module',source:'export async function getChatGPTUser(){return null;}',shortCircuit:true};return next(url,context);}});

const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
const {learningStore}=await import('../lib/oron/learning.ts');
const {conversationStore}=await import('../lib/oron/conversations.ts');
const {actionsStore}=await import('../lib/oron/actions-store.ts');
const {formsStore}=await import('../lib/oron/forms.ts');
type TestStatement={bind:(...values:SQLInputValue[])=>TestStatement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
type FixtureOptions={afterSnapshot?:()=>Promise<void>;afterFences?:()=>Promise<void>};
function fixture(t:{after:(fn:()=>void)=>void},options:FixtureOptions={}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 let snapshotInterleaved=false,fenceInterleaved=false;
 const prepare=(sql:string,values:SQLInputValue[]=[]):TestStatement=>({bind:(...bound:SQLInputValue[])=>prepare(sql,bound),first:async()=>sqlite.prepare(sql).get(...values)??null,all:async()=>{const results=sqlite.prepare(sql).all(...values);if(!snapshotInterleaved&&sql.startsWith('SELECT id,kind,data FROM records WHERE owner=?')){snapshotInterleaved=true;await options.afterSnapshot?.();}if(!fenceInterleaved&&sql.startsWith("SELECT json_extract(data,'$.targetKind') AS targetKind")){fenceInterleaved=true;await options.afterFences?.();}return {results};},run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}})});
 testEnv.DB={prepare,batch:async(statements:TestStatement[])=>{sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 const insert=(id:string,kind:string,data:unknown)=>sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id,'owner',kind,JSON.stringify(data));
 const get=(id:string)=>{const row=sqlite.prepare('SELECT data FROM records WHERE id=?').get(id);return row?JSON.parse(String(row.data)):null;};
 let actionSends=0;
 const action=actionsStore(testEnv.DB as D1Database,{connection:async()=>({fingerprint:'test',guards:[]}),execute:async()=>{actionSends++;return {provider:'gmail',externalId:'x',url:'https://mail.google.com/mail/u/0/#all/x',verified:true,detail:'ok'};},reconcile:async()=>null,now:()=>Date.now()});
 return {sqlite,insert,get,learning:learningStore(testEnv.DB as D1Database),chats:conversationStore(testEnv.DB as D1Database),action,actionSends:()=>actionSends,forms:formsStore(testEnv.DB as D1Database)};
}

const dependencyCases=[
 {label:'memory',rootKind:'memory',childKind:'memory',directField:'memoryIds',childRefs:{memoryIds:['root']}},
 {label:'wiki',rootKind:'wiki-page',childKind:'wiki-page',directField:'wikiIds',childRefs:{wikiIds:['root']}},
] as const;

for(const scenario of dependencyCases){
 for(const transitive of [false,true]){
  const relationship=transitive?'transitive':'direct';
  test(`learning outcome write after ${relationship} ${scenario.label} forget snapshot is rejected`,async t=>{
   const interleaving:{run?:()=>Promise<unknown>}={};
   const {insert,get,learning}=fixture(t,{afterSnapshot:async()=>assert.rejects(interleaving.run!,/Provenance changed or was forgotten/)});
   insert('root',scenario.rootKind,{content:'private root'});
   if(transitive)insert('child',scenario.childKind,{...scenario.childRefs,content:'private derivative'});
   interleaving.run=()=>learning.recordOutcome('owner',{objective:'use private context',result:'success',observableResult:'done',[scenario.directField]:[transitive?'child':'root']});
   await forgetPrivateRecord('owner',scenario.rootKind as 'memory'|'wiki-page','root');
   assert.equal(get('root'),null);assert.equal(get('child'),null);assert.equal(get('task-outcome'),null);
  });
  test(`conversation append after ${relationship} ${scenario.label} forget snapshot is rejected`,async t=>{
   const interleaving:{run?:()=>Promise<unknown>}={};
   const {insert,get,chats}=fixture(t,{afterSnapshot:async()=>assert.equal(await interleaving.run!(),null)});
   insert('root',scenario.rootKind,{content:'private root'});
   if(transitive)insert('child',scenario.childKind,{...scenario.childRefs,content:'private derivative'});
   await chats.create('owner','chat');
   interleaving.run=()=>chats.append('owner','chat','question','reply',{[scenario.directField]:[transitive?'child':'root']});
   await forgetPrivateRecord('owner',scenario.rootKind as 'memory'|'wiki-page','root');
   assert.equal(get('root'),null);assert.equal(get('child'),null);assert.equal(get('chat').messageCount,0);
  });
 }
}

test('learning outcomes and conversation appends still save without a forget fence',async t=>{
 const {insert,get,learning,chats}=fixture(t);insert('memory','memory',{content:'usable fact'});insert('wiki','wiki-page',{content:'usable note'});await chats.create('owner','chat');
 const outcome=await learning.recordOutcome('owner',{objective:'use context',result:'success',observableResult:'done',memoryIds:['memory'],wikiIds:['wiki']});
 const appended=await chats.append('owner','chat','question','reply',{memoryIds:['memory'],wikiIds:['wiki']});
 assert.equal(get(outcome.id).objective,'use context');assert.ok(appended);assert.equal(get('chat').messageCount,2);
});

test('action creation and form draft save after a forget snapshot are rejected',async t=>{
 const actionWrite:{run?:()=>Promise<unknown>}={},formWrite:{run?:()=>Promise<unknown>}={};
 const {insert,action,forms}=fixture(t,{afterSnapshot:async()=>{
  await assert.rejects(actionWrite.run!,/Source context changed/);
  await assert.rejects(formWrite.run!,/forgotten/);
 }});
 insert('root','memory',{content:'private profile'});
 const memoryRevisions=[{id:'root',updatedAt:1}];
 actionWrite.run=()=>action.create('owner',{kind:'email',to:'ada@example.test',subject:'Review',body:'Draft'},{memoryRevisions});
 formWrite.run=()=>forms.saveDraft('owner',{title:'Private draft',url:'https://example.test/form',fields:[{label:'Name',value:'Ada'}],memoryIds:['root'],memoryRevisions});
 await forgetPrivateRecord('owner','memory','root');
});

test('action and form context guards traverse indirect wiki references',async t=>{
 const actionWrite:{run?:()=>Promise<unknown>}={},formWrite:{run?:()=>Promise<unknown>}={};
 const {insert,action,forms}=fixture(t,{afterSnapshot:async()=>{
  await assert.rejects(actionWrite.run!,/Source context changed/);
  await assert.rejects(formWrite.run!,/forgotten/);
 }});
 insert('root','wiki-page',{content:'private wiki'});insert('child','memory',{wikiIds:['root'],content:'copied profile'});
 actionWrite.run=()=>action.create('owner',{kind:'email',to:'ada@example.test',subject:'Review',body:'Draft'},{memoryRevisions:[{id:'child',updatedAt:1}]});
 formWrite.run=()=>forms.saveDraft('owner',{title:'Private draft',url:'https://example.test/form',fields:[{label:'Name',value:'Ada'}],memoryIds:['child'],memoryRevisions:[{id:'child',updatedAt:1}]});
 await forgetPrivateRecord('owner','wiki-page','root');
});

test('action and form writes with independent context remain available',async t=>{
 const {action,forms,get}=fixture(t);
 const created=await action.create('owner',{kind:'email',to:'ada@example.test',subject:'Review',body:'Draft'});
 const draft=await forms.saveDraft('owner',{title:'Ordinary draft',url:'https://example.test/form',fields:[{label:'Name',value:'Ada'}]});
 assert.equal(get(created.id).status,'draft');assert.equal(get(draft.id).status,'draft');
});

test('action approval and execution cannot cross a published forget fence',async t=>{
 const state:{action?:ReturnType<typeof actionsStore>;draft?:{id:string;revision:number};approved?:{id:string;revision:number};sends?:()=>number}={};
 const {insert,action,actionSends}=fixture(t,{afterFences:async()=>{
  await assert.rejects(state.action!.approve('owner',state.draft!.id,state.draft!.revision),/changed/);
  await assert.rejects(state.action!.execute('owner',state.approved!.id,state.approved!.revision),/changed/);
  assert.equal(state.sends!(),0);
 }});
 insert('root','memory',{content:'private context'});
 const context={memoryRevisions:[{id:'root',updatedAt:1}]};
 state.action=action;state.sends=actionSends;
 state.draft=await action.create('owner',{kind:'email',to:'ada@example.test',subject:'Draft',body:'Private action'},context);
 const second=await action.create('owner',{kind:'email',to:'ada@example.test',subject:'Approved',body:'Private action'},context);
 state.approved=await action.approve('owner',second.id,second.revision);
 await forgetPrivateRecord('owner','memory','root');
});

test('a third-generation context stays fenced after an intermediate record disappears',async t=>{
 const state:{sqlite?:DatabaseSync;store?:ReturnType<typeof learningStore>}={};
 const fixtureState=fixture(t,{afterFences:async()=>{
  state.sqlite!.prepare('DELETE FROM records WHERE owner=? AND kind=? AND id=?').run('owner','memory','child');
  await assert.rejects(state.store!.recordOutcome('owner',{objective:'use deep context',result:'success',observableResult:'done',memoryIds:['grandchild']}),/Provenance changed or was forgotten/);
 }});
 const {insert}=fixtureState;state.store=fixtureState.learning;state.sqlite=fixtureState.sqlite;
 // The test hook acts after fence publication and removes the middle edge to
 // model the old delete loop's vulnerable state.
 insert('root','memory',{content:'private root'});insert('child','memory',{memoryIds:['root'],content:'private child'});insert('grandchild','memory',{memoryIds:['child'],content:'private grandchild'});
 await forgetPrivateRecord('owner','memory','root');
 assert.equal(await state.store!.state('owner').then(s=>s.outcomes.length),0);
});
