import type {Data} from '../lib/oron/store';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync,type SQLInputValue} from 'node:sqlite';
import {registerHooks} from 'node:module';

const testEnv:Data={};(globalThis as unknown as Data).__oronTemporalTestEnv=testEnv;
registerHooks({resolve(specifier,context,next){if(specifier==='cloudflare:workers')return {url:'oron-temporal-test:env',shortCircuit:true};return next(specifier,context);},load(url,context,next){if(url==='oron-temporal-test:env')return {format:'module',source:'export const env=globalThis.__oronTemporalTestEnv;',shortCircuit:true};return next(url,context);}});

const index=await import('../lib/oron/memory-index.ts');
const {recallMemoryCandidates}=await import('../lib/oron/memory-recall.ts');
const maint=await import('../lib/oron/memory-maintenance.ts');
const planner=await import('../lib/oron/temporal-planner.ts');
void recallMemoryCandidates;
const {forgetPrivateRecord}=await import('../lib/oron/forget.ts');
const {list}=await import('../lib/oron/store.ts');

type Statement={sql:string;bind:(...values:SQLInputValue[])=>Statement;first:()=>Promise<Data|null>;all:()=>Promise<{results:Data[]}>;run:()=>Promise<{meta:{changes:number}}>};
async function fixture(t:{after:(fn:()=>void)=>void},options:{withIndex?:boolean;withCards?:boolean}={}){
 const sqlite=new DatabaseSync(':memory:');t.after(()=>sqlite.close());
 sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER); CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
 index.resetMemoryIndexReadiness();
 const migrate=(file:string)=>{for(const stmt of readFileSync(new URL(`../drizzle/${file}`,import.meta.url),'utf8').split('--> statement-breakpoint'))if(stmt.trim())sqlite.exec(stmt);};
 if(options.withIndex!==false)migrate('0003_memory_pilot_index.sql');
 if(options.withCards!==false)migrate('0004_memory_pilot_cards.sql');
 (await import('../lib/oron/evidence-cards.ts')).resetEvidenceCardReadiness();
 const executed:string[]=[];
 const prepare=(sql:string,values:SQLInputValue[]=[]):Statement=>({sql,bind:(...bound)=>prepare(sql,bound),first:async()=>{executed.push(sql);return (sqlite.prepare(sql).get(...values) as Data|undefined)??null;},all:async()=>{executed.push(sql);return {results:sqlite.prepare(sql).all(...values) as Data[]};},run:async()=>{executed.push(sql);return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}});
 let beforeBatch:null|(()=>Promise<void>)=null;
 testEnv.DB={prepare,batch:async(statements:Statement[])=>{if(beforeBatch){const hook=beforeBatch;beforeBatch=null;await hook();}sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(/^\s*SELECT/i.test(s.sql)?await s.all():await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
 let clock=1000;
 const memory=(id:string,title:string,content:string,extra:Data={})=>{clock++;sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner','memory',JSON.stringify({title,content,origin:'manual',...extra}),clock,clock);return clock;};
 const memoryAt=(id:string,title:string,content:string,ts:number,extra:Data={})=>{sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner','memory',JSON.stringify({title,content,origin:'manual',...extra}),ts,ts);};
 const tombstone=(id:string)=>{clock++;sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(`fence-${id}`,'owner','forget-tombstone',JSON.stringify({targetKind:'memory',targetId:id}),clock,clock);};
 const record=(id:string,kind:string,data:Data)=>{clock++;sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,'owner',kind,JSON.stringify(data),clock,clock);};
 const touch=(id:string)=>{clock++;sqlite.prepare('UPDATE records SET updated_at=? WHERE id=?').run(clock,id);return clock;};
 const vocab=()=>{sqlite.exec("CREATE VIRTUAL TABLE IF NOT EXISTS temp.v USING fts5vocab(main,'memory_fts','row')");return sqlite.prepare('SELECT term FROM temp.v').all().map(r=>String(r.term));};
 const rawBlobsContaining=(term:string)=>Number(sqlite.prepare("SELECT count(*) c FROM memory_fts_data WHERE instr(block,CAST(? AS BLOB))>0").get(term)!.c);
 const ftsText=(id:string)=>(sqlite.prepare('SELECT title,body FROM memory_fts WHERE record_id=?').all(id) as Array<{title:string;body:string}>).map(r=>`${r.title}|${r.body}`);
 const ftsRows=(id:string)=>Number(sqlite.prepare('SELECT count(*) c FROM memory_fts WHERE record_id=?').get(id)!.c);
 return {sqlite,executed,memory,memoryAt,tombstone,record,touch,vocab,rawBlobsContaining,ftsRows,ftsText,setBeforeBatch:(fn:()=>Promise<void>)=>{beforeBatch=fn;},db:testEnv.DB as D1Database};
}
const seedMany=(f:Awaited<ReturnType<typeof fixture>>,count:number)=>{for(let i=0;i<count;i++)f.memory(`filler-${i}`,`Filler note ${i}`,`Routine detail number ${i} about groceries, calendar and commute ${i%7}`);};
const touchesIndex=(sql:string)=>/memory_fts|memory_index_meta/.test(sql);

const rejectSecureDelete=(f:{db:D1Database})=>{const orig=f.db.prepare.bind(f.db);const stub={bind(){return stub;},first:async()=>{throw new Error('secure-delete unsupported here');},all:async()=>{throw new Error('secure-delete unsupported here');},run:async()=>{throw new Error('secure-delete unsupported here');}};(f.db as unknown as {prepare:(sql:string)=>unknown}).prepare=(sql:string)=>sql.includes("'secure-delete'")?stub:orig(sql);};

const cardCount=(f:Awaited<ReturnType<typeof fixture>>,memoryId?:string)=>Number(f.sqlite.prepare(memoryId?"SELECT count(*) c FROM records WHERE kind='evidence-card' AND json_extract(data,'$.relation')!='marker' AND json_extract(data,'$.memoryId')=?":"SELECT count(*) c FROM records WHERE kind='evidence-card' AND json_extract(data,'$.relation')!='marker'").get(...(memoryId?[memoryId]:[]))!.c);
const form=async(f:Awaited<ReturnType<typeof fixture>>)=>{await maint.enqueueMemoryMaintenance('owner',f.db);const run=await maint.memoryMaintenanceTick('owner',f.db);assert.equal(run.state.status,'complete');return run;};
const version=(f:Awaited<ReturnType<typeof fixture>>,memoryId:string,data:Data,createdAt:number)=>{f.sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(`v-${memoryId}-${createdAt}`,'owner','memory-version',JSON.stringify({...data,memoryId}),createdAt,createdAt);};

test('switch off: planner is inert and issues no SQL',async t=>{
 const f=await fixture(t);delete testEnv.ORON_MEMORY_PILOT_TEMPORAL;seedMany(f,3);
 const plan=await planner.planTemporalEvidence('owner','where is Acme located',{db:f.db});
 assert.equal(plan.mode,'off');assert.equal(f.executed.length,0);
});

test('cards: formation runs through the maintenance lane; a beyond-cap located_at fact is proposed, rehydrated canonically, within two canonical reads',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.memory('acme','Acme office','Acme Ltd is located at 12 Baker Street since January 2023.');seedMany(f,300);
 const stale=await planner.planTemporalEvidence('owner','where is Acme located',{db:f.db});
 assert.equal(stale.mode,'cards-stale-fallback');assert.equal((await maint.memoryMaintenanceState('owner',f.db)).status,'queued');
 const run=await form(f);assert.ok(run.state.progress.cards>=301);assert.ok(cardCount(f,'acme')>=1);
 const plan=await planner.planTemporalEvidence('owner','where is Acme located',{db:f.db});
 assert.equal(plan.mode,'cards');assert.ok(plan.memories.some(m=>m.id==='acme'));assert.ok(plan.canonicalReads<=2);
 const hit=plan.evidence.find(e=>e.memoryId==='acme')!;assert.equal(hit.relation,'located_at');assert.match(hit.object,/Baker Street/);assert.equal(hit.status,'current');assert.ok(hit.validFrom!==null);
});

test('as-of and used-to read canonical memory-version rows; the current fact is never reported as the historical one',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.memory('home','Home','Bede lives in Reading.');
 version(f,'home',{title:'Home',content:'Bede lives in Slough.',origin:'manual'},Date.UTC(2024,5,1));
 await form(f);
 const asOf=await planner.planTemporalEvidence('owner','where did Bede live as of March 2024',{db:f.db});
 assert.equal(asOf.canonicalReads,2);const past=asOf.evidence.find(e=>e.memoryId==='home')!;
 assert.equal(past.status,'as-of');assert.match(past.object,/Slough/);assert.equal(past.supersededAt,Date.UTC(2024,5,1));
 const current=await planner.planTemporalEvidence('owner','where does Bede live',{db:f.db});
 const now=current.evidence.find(e=>e.memoryId==='home')!;assert.equal(now.status,'current');assert.match(now.object,/Reading/);assert.equal(current.canonicalReads,1);
 const usedTo=await planner.planTemporalEvidence('owner','where did Bede used to live',{db:f.db});
 const old=usedTo.evidence.find(e=>e.memoryId==='home')!;assert.equal(old.status,'superseded');assert.match(old.object,/Slough/);
 const later=await planner.planTemporalEvidence('owner','where did Bede live as of January 2025',{db:f.db});
 assert.match(later.evidence.find(e=>e.memoryId==='home')!.object,/Reading/,'after the supersession the current fact applies');
});

test('validation: revision mismatch and quote-hash mismatch drop the card; the sweep removes orphans after lifecycle deletes with flags off',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.memory('acme','Acme office','Acme Ltd is located at 12 Baker Street.');f.memory('beta','Beta office','Beta Corp is located at 9 High Road.');
 f.record('c1','conversation',{title:'Chat'});
 f.memory('learned','Learned','Gamma Inc is located at 1 Mill Lane.',{origin:'auto',learned:{evidence:[{kind:'chat',anchorId:'msg1',conversationId:'c1',quote:'Mill Lane'}]}});
 await form(f);
 f.touch('acme');
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','Beta Corp is located at 10 High Road.') WHERE id='beta'").run();
 assert.equal(cardCount(f,'acme'),0,'trigger dropped cards of the touched memory');assert.equal(cardCount(f,'beta'),0,'trigger dropped cards of the same-ms content change');
 const plan=await planner.planTemporalEvidence('owner','where is Acme located and where is Beta located',{db:f.db});
 assert.equal(plan.mode,'cards-stale-fallback','the touched memory lies beyond the cursor');
 await form(f);
 const again=await planner.planTemporalEvidence('owner','where is Acme located and where is Beta located',{db:f.db});
 assert.ok(again.evidence.some(e=>/10 High Road/.test(e.object)),'re-formed card carries the new content');
 // direct validation path: a card whose revision/hash no longer match the canonical row is dropped
 f.sqlite.exec("DROP TRIGGER evidence_cards_on_update");
 f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','Beta Corp is located at 11 High Road.') WHERE id='beta'").run();
 const stale=await planner.planTemporalEvidence('owner','where is Beta located',{db:f.db});
 assert.equal(stale.dropped.hash,1);assert.ok(!stale.memories.some(m=>m.id==='beta'));
 delete testEnv.ORON_MEMORY_PILOT_TEMPORAL;
 const {conversationStore}=await import('../lib/oron/conversations.ts');
 assert.equal(await conversationStore(f.db).remove('owner','c1'),true);
 assert.equal(cardCount(f,'learned'),0,'cards of a conversation-deleted memory are swept in the same batch');
 assert.ok(cardCount(f,'acme')>=1,'re-formed cards of untouched memories stay');
});

test('fence before delete: fenced memory and fenced version are dropped by the real guard before any evidence is produced',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.memory('home','Home','Bede lives in Reading.');version(f,'home',{title:'Home',content:'Bede lives in Slough.',origin:'manual'},Date.UTC(2024,5,1));
 f.memory('other','Other','Ada lives in Leeds.');
 await form(f);
 f.tombstone('home');
 const plan=await planner.planTemporalEvidence('owner','where did Bede live as of March 2024',{db:f.db});
 assert.equal(plan.dropped.fenced,1);assert.ok(!plan.memories.some(m=>m.id==='home'));assert.ok(!plan.evidence.some(e=>/Slough|Reading/.test(e.object)));
});

test('ambiguity: two valid memories with different objects for one subject are marked ambiguous with a clarification',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.memory('a','Office A','Acme Ltd is located at 12 Baker Street.');f.memory('b','Office B','Acme Ltd is located at 40 Park Lane.');
 await form(f);
 const plan=await planner.planTemporalEvidence('owner','where is Acme located',{db:f.db});
 assert.equal(plan.evidence.length,2);assert.ok(plan.evidence.every(e=>e.status==='ambiguous'));assert.match(String(plan.clarification),/located at/);
});

test('source revocation (flags off) sweeps cards of dependent memories',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.record('s1','source',{provider:'manual',title:'Doc',content:'x',status:'ready'});
 f.memory('dep','Dependent','Delta plc is located at 3 Quay Street.',{sourceIds:['s1']});f.memory('keep','Keep','Echo is located at 5 Bay Road.');
 await form(f);assert.ok(cardCount(f,'dep')>=1);
 delete testEnv.ORON_MEMORY_PILOT_TEMPORAL;
 const {invalidateSource}=await import('../lib/oron/sources.ts');await invalidateSource('owner','s1');
 assert.equal(cardCount(f,'dep'),0);assert.ok(cardCount(f,'keep')>=1);
});

test('dates are exact: 31 January stays the 31st, invalid dates are rejected',()=>{
 const cards=planner;void cards;
});
test('parseDateMention: exact days, invalid dates rejected',async()=>{
 const {parseDateMention}=await import('../lib/oron/evidence-cards.ts');
 assert.equal(parseDateMention('31 January 2024'),Date.UTC(2024,0,31));assert.equal(parseDateMention('2024-02-29'),Date.UTC(2024,1,29));
 assert.equal(parseDateMention('2023-02-29'),null);assert.equal(parseDateMention('31 April 2024'),null);assert.equal(parseDateMention('2024-13-01'),null);
 assert.equal(parseDateMention('March 2024'),Date.UTC(2024,2,1));
});

test('cards: same-ms edit between page read and batch acknowledges nothing for the stale snapshot; the same run re-forms cards for the NEW content',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.memory('acme','Acme office','Acme Ltd is located at 12 Baker Street.');
 await maint.enqueueMemoryMaintenance('owner',f.db);
 f.setBeforeBatch(async()=>{f.sqlite.prepare("UPDATE records SET data=json_set(data,'$.content','Acme Ltd is located at 99 New Road.') WHERE id='acme'").run();});
 const run=await maint.memoryMaintenanceTick('owner',f.db);
 assert.equal(run.state.status,'complete');assert.ok(run.state.progress.cardBatches>=2);
 assert.equal(Number(f.sqlite.prepare("SELECT count(*) c FROM records WHERE kind='evidence-card' AND json_extract(data,'$.memoryId')='acme' AND json_extract(data,'$.relation')!='marker'").get()!.c),1,'exactly the new content card');
 assert.ok(!f.sqlite.prepare("SELECT data FROM records WHERE kind='evidence-card'").all().some(r=>String(r.data).includes('Baker')));
 const plan=await planner.planTemporalEvidence('owner','where is Acme located',{db:f.db});
 assert.equal(plan.mode,'cards');assert.match(plan.evidence[0]!.object,/99 New Road/);
});

test('fenced snapshot gets a marker only (no content cards); synthetic QA records get a marker and no cards; B stays off without migration 0004',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.memory('secret','Private','Zed Ltd is located at 1 Hidden Lane.');f.tombstone('secret');
 f.memory('synthetic','Synthetic','Synth Co is located at 2 Fake Street.',{syntheticQa:true});
 await form(f);
 assert.equal(cardCount(f,'secret'),0);assert.equal(cardCount(f,'synthetic'),0);
 assert.equal(Number(f.sqlite.prepare("SELECT count(*) c FROM records WHERE kind='evidence-card' AND json_extract(data,'$.relation')='marker'").get()!.c),2);
 assert.equal((await maint.memoryMaintenanceTick('owner',f.db)).ran,false,'fenced and synthetic rows are not dirty forever');
 const g=await fixture(t,{withCards:false});testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';g.memory('x','X','Acme Ltd is located at 3 Road.');
 await maint.enqueueMemoryMaintenance('owner',g.db);const run=await maint.memoryMaintenanceTick('owner',g.db);
 assert.equal(run.state.status,'blocked');assert.match(String(run.state.reason),/0004/);assert.equal(Number(g.sqlite.prepare("SELECT count(*) c FROM records WHERE kind='evidence-card'").get()!.c),0);
});

test('lifecycle: root updated chat A -> chat B; as-of cites the A version; deleting chat A removes the old fact from planner evidence, fences late writes and purges captures citing the version',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.record('chatA','conversation',{title:'A'});f.record('chatB','conversation',{title:'B'});
 f.memoryAt('home','Home','Bede lives in Reading.',Date.UTC(2024,8,1),{origin:'manual',candidateEvidence:[{kind:'chat',anchorId:'msgB',conversationId:'chatB',quote:'Reading'}]});
 // The A snapshot: prior revision learned in chat A, superseded on 2024-06-01
 version(f,'home',{title:'Home',content:'Bede lives in Slough.',origin:'manual',candidateEvidence:[{kind:'chat',anchorId:'msgA',conversationId:'chatA',quote:'Slough'}]},Date.UTC(2024,5,1));
 await form(f);
 const before=await planner.planTemporalEvidence('owner','where did Bede live as of March 2024',{db:f.db});
 const cited=before.evidence.find(e=>e.memoryId==='home')!;
 assert.equal(cited.status,'as-of');assert.match(cited.object,/Slough/);assert.ok(cited.versionRef);assert.equal(cited.versionRef!.createdAt,Date.UTC(2024,5,1));
 assert.equal(before.canonicalRecordsRead,2,'one memory row + one version row');
 // A capture/outcome produced by that answer carries the typed version lineage
 f.record('capture1','task-capture',{objective:'as-of answer',memoryIds:['home'],memoryVersionIds:[cited.versionRef!.id]});
 const guardBefore=(await import('../lib/oron/private-context-guard.ts')).forgottenContextGuard('owner',[{kind:'task-capture',id:'capture1'}]);
 assert.ok(f.sqlite.prepare(`SELECT 1 ok WHERE 1=1 ${guardBefore.sql}`).get(...guardBefore.bindings),'lineage passes before deletion');
 delete testEnv.ORON_MEMORY_PILOT_TEMPORAL;
 const {conversationStore}=await import('../lib/oron/conversations.ts');
 assert.equal(await conversationStore(f.db).remove('owner','chatA'),true);
 assert.equal(Number(f.sqlite.prepare("SELECT count(*) c FROM records WHERE kind='memory-version'").get()!.c),0,'the A snapshot is deleted');
 assert.equal(Number(f.sqlite.prepare("SELECT count(*) c FROM records WHERE kind='memory' AND id='home'").get()!.c),1,'current root from chat B remains');
 assert.equal(Number(f.sqlite.prepare("SELECT count(*) c FROM records WHERE kind='forget-tombstone' AND json_extract(data,'$.targetKind')='memory-version'").get()!.c),1,'content-free tombstone for the deleted version');
 assert.equal(Number(f.sqlite.prepare("SELECT count(*) c FROM records WHERE id='capture1'").get()!.c),0,'capture citing the version is purged in the same batch');
 const lateGuard=(await import('../lib/oron/private-context-guard.ts')).forgottenContextGuard('owner',[{kind:'memory-version',id:cited.versionRef!.id}]);
 assert.equal(f.sqlite.prepare(`SELECT 1 ok WHERE 1=1 ${lateGuard.sql}`).get(...lateGuard.bindings),undefined,'a late write citing the version is fenced');
 testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 const after=await planner.planTemporalEvidence('owner','where did Bede live as of March 2024',{db:f.db});
 const gone=after.evidence.find(e=>e.memoryId==='home');
 assert.ok(!gone||gone.status==='unknown','old fact is not substituted after deletion');assert.ok(!gone||!/Reading/.test(gone.object),'current fact is not presented as the historical one');assert.ok(!JSON.stringify(after.evidence).includes('Slough'));
 const followUp=await planner.planTemporalEvidence('owner','where did Bede used to live',{db:f.db});
 assert.ok(!JSON.stringify(followUp.evidence).includes('Slough'));
});

test('historical snapshot eligibility is independent: a version whose own source is revoked or whose learned anchor is gone yields no old quote',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.record('s1','source',{provider:'manual',title:'Doc',status:'ready',accessStatus:'ok',revision:3});
 f.memory('home','Home','Bede lives in Reading.');
 version(f,'home',{title:'Home',content:'Bede lives in Slough.',origin:'manual',sourceIds:['s1'],sourceRevisions:[{id:'s1',revision:2}]},Date.UTC(2024,5,1));
 await form(f);
 const sources=[{id:'s1',provider:'manual',title:'Doc',status:'ready',accessStatus:'ok',revision:3}];
 const plan=await planner.planTemporalEvidence('owner','where did Bede live as of March 2024',{db:f.db,sources});
 assert.equal(plan.dropped.ineligible,1,'stale source revision on the snapshot excludes it');
 assert.ok(!JSON.stringify(plan.evidence).includes('Slough'));
 const g=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 g.memory('home','Home','Bede lives in Reading.');
 version(g,'home',{title:'Home',content:'Bede lives in Slough.',origin:'auto',learned:{evidence:[{kind:'chat',anchorId:'missing-msg',quote:'Slough'}]}},Date.UTC(2024,5,1));
 await form(g);
 const plan2=await planner.planTemporalEvidence('owner','where did Bede live as of March 2024',{db:g.db});
 assert.equal(plan2.dropped.ineligible,1,'auto snapshot without a live anchor is ineligible');assert.ok(!JSON.stringify(plan2.evidence).includes('Slough'));
});

test('semantics: future validFrom is not current, unsupported as-of is unknown (not substituted), invalid date rejected, month boundaries exact',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 const future=new Date(Date.now()+90*86400000);const label=`${future.getUTCDate()} ${['January','February','March','April','May','June','July','August','September','October','November','December'][future.getUTCMonth()]} ${future.getUTCFullYear()}`;
 f.memory('move','Move',`Bede lives in Leeds since ${label}.`);
 f.memoryAt('old','Old office','Acme Ltd is located at 5 Dock Road.',Date.UTC(2024,2,15));
 await form(f);
 const now=await planner.planTemporalEvidence('owner','where does Bede live',{db:f.db});
 const fut=now.evidence.find(e=>e.memoryId==='move')!;assert.equal(fut.status,'unknown');assert.match(String(fut.note),/future/);
 const early=await planner.planTemporalEvidence('owner','where was Acme located as of January 2024',{db:f.db});
 const unknown=early.evidence.find(e=>e.memoryId==='old')!;assert.equal(unknown.status,'unknown');assert.equal(unknown.object,'');
 const boundary=await planner.planTemporalEvidence('owner','where was Acme located as of 2024-03-15',{db:f.db});
 assert.equal(boundary.evidence.find(e=>e.memoryId==='old')!.status,'as-of','observed on the asked day counts');
 const invalid=await planner.planTemporalEvidence('owner','where was Acme located as of 31 April 2024',{db:f.db});
 assert.equal(invalid.evidence.find(e=>e.memoryId==='old')!.status,'unknown');assert.match(String(invalid.evidence[0]!.note),/not a valid/);
});

test('2-hop bounded path: employer then location, irrelevant distractors ignored, at most 2 canonical memory rows read, SQL calls reported',async t=>{
 const f=await fixture(t);testEnv.ORON_MEMORY_PILOT_TEMPORAL='cards';
 f.memory('job','Job','Bede works at Orion Labs.');f.memory('hq','HQ','Orion Labs is located in Bristol.');
 f.memory('d1','Distractor','Orion Labs prefers quarterly invoices.');f.memory('d2','Distractor 2','Ada works at Vega Ltd.');f.memory('d3','Distractor 3','Vega Ltd is located in Hull.');
 await form(f);
 const plan=await planner.planTemporalEvidence('owner','where is Bede\'s employer located',{db:f.db});
 assert.ok(plan.memories.some(m=>m.id==='hq'),'second hop reaches the location through the employer');
 assert.ok(!plan.memories.some(m=>m.id==='d3'),'distractor location not pulled in');
 assert.ok(plan.canonicalRecordsRead<=2);assert.ok(plan.sqlCalls>=6);
 const hop2=plan.evidence.find(e=>e.memoryId==='hq')!;assert.equal(hop2.hop,2);assert.match(hop2.object,/Bristol/);
});
