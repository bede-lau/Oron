import assert from 'node:assert/strict';
import test from 'node:test';
import {DatabaseSync, type SQLInputValue} from 'node:sqlite';
import {lookupResearchReceiptLinks, type ResearchReceiptSource} from '../lib/oron/research-receipts.ts';

type Statement = {bind:(...values:SQLInputValue[])=>Statement;all:<T>()=>Promise<{results:T[]}>};
const now = 1_800_000_000_000;
const gmail: ResearchReceiptSource = {id:'gmail',provider:'gmail',status:'ready',accessStatus:'available',revision:7,expiresAt:now+60_000};
const config = 'https://github.com/example/event-challenge/blob/main/config/event.yaml';
const architecture = 'https://github.com/example/event-challenge/blob/main/docs/architecture.md';

function fixture(t:{after:(fn:()=>void)=>void}) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER)');
  const prepare = (sql:string, values:SQLInputValue[]=[]):Statement => ({
    bind:(...bound) => prepare(sql,bound),
    all:async<T>() => ({results:sqlite.prepare(sql).all(...values) as T[]}),
  });
  const database = {prepare} as unknown as D1Database;
  const insert = (id:string,kind:string,data:unknown,owner='owner',createdAt=now) =>
    sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,?,?)').run(id,owner,kind,JSON.stringify(data),createdAt,createdAt);
  return {sqlite,database,insert};
}

function recordProvenance() {
  return {sourceIds:['gmail'],sourceRevisions:[{id:'gmail',revision:7,expiresAt:now+1_000}],memoryIds:[],wikiIds:[],attachmentIds:[]};
}
function receipt(overrides:{message?:Record<string,unknown>;outcome?:Record<string,unknown>;capture?:Record<string,unknown>;owner?:string;createdAt?:number}={}) {
  const provenance=recordProvenance();
  return {
    conversation:{title:'Other chat',preview:'',messageCount:2},
    capture:{conversationId:'prior-chat',...provenance,expiresAt:now-1,...overrides.capture},
    message:{role:'assistant',conversationId:'prior-chat',taskCaptureId:'capture',gmailMessageIds:['mail-1'],researchResourceUrls:[config,architecture],completion:{checks:[{id:'requested_configuration',status:'satisfied'}]},...provenance,...overrides.message},
    outcome:{result:'answered',conversationId:'prior-chat',taskCaptureId:'capture',observableResult:{messageId:'answer'},completion:{checks:[{id:'requested_configuration',status:'satisfied'}]},exploration:{trace:[
      {url:config,outcome:'fetched',status:200,bytes:100,truncated:false},
      {url:architecture,outcome:'fetched',status:200,bytes:100,truncated:false},
    ]},...provenance,...overrides.outcome},
    owner:overrides.owner ?? 'owner',createdAt:overrides.createdAt ?? now,
  };
}
function save(insert:ReturnType<typeof fixture>['insert'], value:ReturnType<typeof receipt>) {
  insert('prior-chat','conversation',value.conversation,value.owner,value.createdAt);
  insert('capture','task-capture',value.capture,value.owner,value.createdAt);
  insert('answer','message',value.message,value.owner,value.createdAt);
  insert('outcome','task-outcome',value.outcome,value.owner,value.createdAt);
}
async function lookup(database:D1Database, ids=['mail-1'], sources:readonly ResearchReceiptSource[]=[gmail]) {
  return lookupResearchReceiptLinks({database,owner:'owner',gmailSourceId:'gmail',gmailMessageIds:ids,currentSources:sources,now});
}

test('returns only verified public URL pointers from a recent other conversation and ignores an expired old capture',async t => {
  const {database,insert}=fixture(t);save(insert,receipt());
  const links=await lookup(database);
  assert.deepEqual(links,[
    {url:config,sourceId:'gmail',label:'Prior same-task public document; re-read required'},
    {url:architecture,sourceId:'gmail',label:'Prior same-task public document; re-read required'},
  ]);
});

test('filters relevant receipt candidates before the eight-row bound',async t => {
  const {database,insert}=fixture(t);save(insert,receipt());
  for(let index=0;index<12;index++) insert(`noise-${index}`,'message',{role:'assistant',conversationId:'unrelated',sourceIds:['other'],gmailMessageIds:[`other-${index}`],researchResourceUrls:[]},'owner',now+index+1);
  assert.deepEqual((await lookup(database)).map(link=>link.url),[config,architecture]);
});

test('is owner isolated and requires the exact freshly read Gmail message set',async t => {
  const foreign=fixture(t);save(foreign.insert,receipt({owner:'other'}));
  assert.deepEqual(await lookup(foreign.database),[]);
  const local=fixture(t);save(local.insert,receipt());
  assert.deepEqual(await lookup(local.database,['different-mail']),[]);
  assert.deepEqual(await lookup(local.database,['mail-1','extra-mail']),[]);
});

test('fails closed when source revision or access changes',async t => {
  const {database,insert}=fixture(t);save(insert,receipt());
  assert.deepEqual(await lookup(database,['mail-1'],[{...gmail,revision:8}]),[]);
  assert.deepEqual(await lookup(database,['mail-1'],[{...gmail,accessStatus:'revoked'}]),[]);
  assert.deepEqual(await lookup(database,['mail-1'],[{...gmail,expiresAt:now-1}]),[]);
});

test('fails closed when the receipt conversation or capture no longer exists',async t => {
  const conversation=fixture(t);save(conversation.insert,receipt());
  conversation.sqlite.prepare("DELETE FROM records WHERE kind='conversation'").run();
  assert.deepEqual(await lookup(conversation.database),[]);
  const capture=fixture(t);save(capture.insert,receipt());
  capture.sqlite.prepare("DELETE FROM records WHERE kind='task-capture'").run();
  assert.deepEqual(await lookup(capture.database),[]);
});

test('requires a complete bound outcome and actual successful non-truncated fetch receipts',async t => {
  const missing=fixture(t);save(missing.insert,receipt({outcome:{observableResult:{messageId:'other'}}}));
  assert.deepEqual(await lookup(missing.database),[]);
  const incomplete=fixture(t);save(incomplete.insert,receipt({outcome:{exploration:{trace:[{url:config,outcome:'fetched',status:200,bytes:100,truncated:true}]}}}));
  assert.deepEqual(await lookup(incomplete.database),[]);
  const failed=fixture(t);save(failed.insert,receipt({outcome:{exploration:{trace:[{url:config,outcome:'failed',status:404,bytes:0,truncated:false}]}}}));
  assert.deepEqual(await lookup(failed.database),[]);
});

test('does not return tracking URLs or receipts with missing source/task bindings',async t => {
  const tracking=fixture(t);const tracked=config+'?token=private';
  save(tracking.insert,receipt({message:{researchResourceUrls:[tracked]},outcome:{exploration:{trace:[{url:tracked,outcome:'fetched',status:200,bytes:100,truncated:false}]}}}));
  assert.deepEqual(await lookup(tracking.database),[]);
  const unbound=fixture(t);save(unbound.insert,receipt({capture:{sourceIds:[]}}));
  assert.deepEqual(await lookup(unbound.database),[]);
});

test('rejects old, incomplete, and mixed-dependency receipts before exposing a pointer',async t => {
  const old=fixture(t);save(old.insert,receipt({createdAt:now-24*60*60*1000-1}));
  assert.deepEqual(await lookup(old.database),[]);
  const dependency=fixture(t);save(dependency.insert,receipt({message:{memoryIds:['private-memory']}}));
  assert.deepEqual(await lookup(dependency.database),[]);
  const unsatisfied=fixture(t);save(unsatisfied.insert,receipt({outcome:{completion:{checks:[]}}}));
  assert.deepEqual(await lookup(unsatisfied.database),[]);
});

test('each receipt participant independently excludes unrelated context and stale Gmail evidence', async t => {
  const {database, insert, sqlite} = fixture(t);
  const invalid = [
    {sourceIds: ['gmail', 'other']},
    {sourceRevisions: [{id: gmail.id, revision: 8}]},
    {sourceRevisions: [{id: gmail.id, revision: 7, expiresAt: now}]},
    {conversationId: 'different-chat'},
    {unscopedContext: true},
    ...['memoryIds', 'wikiIds', 'attachmentIds', 'contextSourceIds'].map(key => ({[key]: ['other']})),
  ];
  for (const participant of ['message', 'outcome', 'capture'] as const) {
    for (const patch of [{}, ...invalid]) {
      sqlite.exec('DELETE FROM records');
      save(insert, receipt({[participant]: patch}));
      const links = await lookup(database);
      const expected = Object.keys(patch).length ? [] : [config, architecture];
      assert.deepEqual(links.map(link => link.url), expected, JSON.stringify({participant, patch}));
    }
  }
});

test('bad array fields in unrelated messages cannot hide a valid receipt', async t => {
  const {database, insert, sqlite} = fixture(t);
  save(insert, receipt());
  for (const field of ['sourceIds', 'gmailMessageIds', 'researchResourceUrls']) {
    for (const value of ['', 'bad-json', '["mail-1"]', {}, null, [null], ['gmail', null]]) {
      sqlite.prepare("DELETE FROM records WHERE id LIKE 'noise-%'").run();
      for (let i = 0; i < 9; i++) {
        insert('noise-' + i, 'message', {
          role: 'assistant', sourceIds: [gmail.id], conversationId: 'other-room',
          gmailMessageIds: ['mail-1'], researchResourceUrls: [config], [field]: value,
        }, 'owner', now + i + 1);
      }
      assert.deepEqual((await lookup(database)).map(link => link.url), [config, architecture], field);
    }
  }
});

test('malformed dependency arrays never count as an absent or empty scope', async t => {
  const {database, insert, sqlite} = fixture(t);
  for (const participant of ['message', 'outcome', 'capture']) {
    for (const value of ['true', [true], 2, {}]) {
      sqlite.exec('DELETE FROM records');
      save(insert, receipt({[participant]: {unscopedContext: value}}));
      assert.deepEqual(await lookup(database), [], JSON.stringify({participant, value}));
    }
    for (const key of ['memoryIds', 'wikiIds', 'attachmentIds', 'contextSourceIds']) {
      for (const value of [false, '[]', 'broken', null, {}]) {
        sqlite.exec('DELETE FROM records');
        save(insert, receipt({[participant]: {[key]: value}}));
        assert.deepEqual(await lookup(database), [], JSON.stringify({participant, key, value}));
      }
    }
  }
});

test('only an absent URL list can use the legacy trace fallback', async t => {
  const {database, insert, sqlite} = fixture(t);
  for (const value of [undefined, [], null, JSON.stringify([config]), '', 'bad-json']) {
    sqlite.exec('DELETE FROM records');
    save(insert, receipt({message: {researchResourceUrls: value}}));
    assert.deepEqual((await lookup(database)).map(link => link.url), value === undefined ? [config, architecture] : []);
  }
});

test('a malformed legacy completion member cannot abort another lookup', async t => {
  const {database, insert} = fixture(t);
  save(insert, receipt());
  insert('noise', 'message', {role: 'assistant', sourceIds: [gmail.id], gmailMessageIds: ['mail-1']});
  insert('noise-outcome', 'task-outcome', {
    result: 'answered', observableResult: {messageId: 'noise'}, completion: {checks: ['invalid']},
  });
  assert.deepEqual((await lookup(database)).map(link => link.url), [config, architecture]);
});

test('each current Gmail deadline and saved source revision must be absent or strictly future',async t=>{
 const {database,insert,sqlite}=fixture(t);
 const cases:[number|string|null|undefined,boolean][]=[
  [null,true],[undefined,true],['',false],['n/a',false],['2026-02-30',false],
  ...[-1,0,1].flatMap(delta=>[now+delta,String(now+delta),new Date(now+delta).toISOString()].map(v=>[v,delta>0] as [number|string,boolean])),
 ];
 const mismatches:string[]=[];
 for(const part of ['current','message','outcome','capture'] as const){
  for(const [expiresAt,allowed] of cases){
   sqlite.exec('DELETE FROM records');
   const source={...gmail,expiresAt};
   const patch={sourceRevisions:[{id:'gmail',revision:7,expiresAt}]};
   save(insert,receipt(part==='current'?{}:{[part]:patch}));
   const links=await lookup(database,['mail-1'],[part==='current'?source:gmail]);
   if(links.length!==(allowed?2:0))mismatches.push(JSON.stringify([part,expiresAt,links.length]));
  }
 }
 assert.deepEqual(mismatches,[]);
});
