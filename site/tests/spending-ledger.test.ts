import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {studentFixture} from './student-workspace-fixture.ts';
import type {LedgerReview,SpendingLedger} from '../lib/oron/spending-ledger.ts';

const path='/api/spending-ledger';
const owner='private-owner';
const fields={date:'2026-11-25',amount:'12.34',currency:'GBP',kind:'expense',basis:'recorded',category:'private grocery'};
const add=(patch:Partial<typeof fields>={})=>({id:crypto.randomUUID(),expectedVersion:null,operation:'add',fields:{...fields,...patch}});
function setup(t:TestContext){
  const fixture=studentFixture();t.after(fixture.close);
  const review=(body:object,actor=owner)=>fixture.request(actor,path+'/review','POST',body);
  const confirm=(token:string,actor=owner)=>fixture.request(actor,path+'/confirm','POST',{confirmed:true,token});
  async function draft(body:object,actor=owner){const r=await review(body,actor);assert.equal(r.status,200);return await r.json() as LedgerReview;}
  async function save(token:string,actor=owner){const r=await confirm(token,actor);assert.equal(r.status,200);return await r.json() as SpendingLedger;}
  async function list(actor=owner){const r=await fixture.request(actor,path);assert.equal(r.status,200);return await r.json() as SpendingLedger;}
  const count=()=>fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM keys WHERE key LIKE 'private-manual-ledger:%'").get()!.n;
  return {fixture,review,confirm,draft,save,list,count};
}

test('owner-only route, same-origin confirmations and encrypted manual entries independent of providers and records', async t=>{
  const {fixture,review,confirm,draft,save,list,count}=setup(t);
  t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected provider request');});
  fixture.allowGoals(['student-a']);
  const body=add(),proposal=await draft(body);assert.equal(count(),0);
  assert.equal(proposal.fields?.amountMinor,1234);assert.equal(proposal.fields?.category,'private grocery');
  for(const actor of [null,'student-a','student-b','outsider']){
    for(const [suffix,method,data] of [['','GET',undefined],['/review','POST',body],['/confirm','POST',{confirmed:true,token:proposal.token}]] as const){
      const denied=await fixture.request(actor,path+suffix,method,data);
      assert.equal(denied.status,actor?403:401);assert.doesNotMatch(await denied.text(),/grocery|1234/);
    }
  }
  assert.equal((await fixture.request(owner,path+'/confirm','POST',{confirmed:true,token:proposal.token},'https://elsewhere.test')).status,403);
  assert.equal((await fixture.request(owner,path+'/confirm','POST',{token:proposal.token})).status,400);
  assert.equal((await confirm(proposal.token.slice(0,-8)+'AAAA')).status,409);
  assert.equal(count(),0);await save(proposal.token);
  assert.doesNotMatch(String(fixture.sqlite.prepare("SELECT value FROM keys WHERE key LIKE 'private-manual-ledger:%'").get()!.value),/grocery|2026-11-25|amountMinor/);
  assert.equal(fixture.sqlite.prepare('SELECT count(*) AS n FROM records').get()!.n,0);
  const rebind=(who:string)=>fixture.sqlite.prepare("UPDATE keys SET value=? WHERE key='owner'").run(who);
  rebind('second-owner');assert.deepEqual((await list('second-owner')).entries,[]);
  assert.equal((await confirm(proposal.token,'second-owner')).status,409);assert.equal((await review(body)).status,403);
  await save((await draft(add({category:'private stationery'}),'second-owner')).token,'second-owner');
  rebind(owner);assert.deepEqual((await list()).entries.map(e=>e.category),['private grocery']);
  assert.equal(count(),2);
});

test('amount, date, fraction, kind and basis validation precede saving, with optional category',async t=>{
  const {review,draft,count}=setup(t);
  for(const patch of [{amount:'0'},{amount:'-5'},{amount:'1.234'},{amount:'1.0',currency:'JPY'},{amount:'1e2'},{amount:'100000000'},{currency:'unknown'},{date:'2026-02-29'},{date:''},{category:'x'.repeat(61)},{kind:'transfer'},{basis:'pending'}]){
    assert.equal((await review(add(patch))).status,400,JSON.stringify(patch));
  }
  const optional={...fields,category:undefined};const d=await draft({...add(),fields:optional});assert.equal(d.fields?.category,'');assert.equal(count(),0);
});

test('independent concurrent confirmations and duplicate submissions preserve each entry once with separate currency and basis totals',async t=>{
  const {draft,save,list}=setup(t);
  const requests=[add(),add({currency:'JPY',amount:'2000',kind:'income'}),add({currency:'KWD',amount:'0.005',basis:'estimated'}),add({amount:'2.04',kind:'income',basis:'estimated'})];
  const reviews=await Promise.all(requests.map(body=>draft(body)));
  await Promise.all([save(reviews[0].token),save(reviews[0].token),save(reviews[1].token)]);
  await Promise.all(reviews.slice(2).map(r=>save(r.token)));
  const ledger=await list();assert.equal(ledger.entries.length,4);
  assert.deepEqual(ledger.totals,[
    {currency:'GBP',recordedExpense:1234,recordedIncome:0,estimatedExpense:0,estimatedIncome:204},
    {currency:'JPY',recordedExpense:0,recordedIncome:2000,estimatedExpense:0,estimatedIncome:0},
    {currency:'KWD',recordedExpense:0,recordedIncome:0,estimatedExpense:5,estimatedIncome:0},
  ]);
});

test('correction and removal are reviewed, replay safely and fence stale drafts and forgotten IDs',async t=>{
  const {draft,save,review,confirm,list}=setup(t);
  const initial=add();const original=await draft(initial);
  const old=(await save(original.token)).entries[0];
  const edit={...initial,expectedVersion:old.version,operation:'edit',fields:{...fields,currency:'EUR',amount:'7.00',category:'corrected'}};
  const [a,b]=await Promise.all([draft(edit),draft({...edit,fields:{...edit.fields,amount:'9.00'}})]);
  assert.equal((await list()).entries[0].amountMinor,1234);
  const corrected=(await save(a.token)).entries[0];assert.equal(corrected.amountMinor,700);
  assert.deepEqual((await save(a.token)).entries,[corrected]);assert.equal((await confirm(b.token)).status,409);assert.equal((await review(edit)).status,409);
  const forget=await draft({id:old.id,expectedVersion:corrected.version,operation:'forget'});
  assert.equal(forget.fields?.category,'corrected');assert.equal(forget.fields?.currency,'EUR');
  assert.deepEqual((await save(forget.token)).totals,[]);assert.deepEqual((await save(forget.token)).entries,[]);
  assert.equal((await confirm(original.token)).status,409);assert.equal((await confirm(a.token)).status,409);
  assert.equal((await review(initial)).status,409);
});

test('expired and owner-rotated confirmations cannot change the ledger',async t=>{
  const {fixture,draft,confirm,count}=setup(t);const now=Date.now();
  const clock=t.mock.method(Date,'now',()=>now);
  const proposal=await draft(add());clock.mock.mockImplementation(()=>now+15*60_000);
  assert.equal((await confirm(proposal.token)).status,409);assert.equal(count(),0);
  const next=await draft(add());fixture.onNext('INSERT INTO keys(key,value,updated_at) SELECT',()=>{
    fixture.sqlite.prepare("UPDATE keys SET value='new-owner' WHERE key='owner'").run();
  });
  assert.equal((await confirm(next.token)).status,403);assert.equal(count(),0);
});
