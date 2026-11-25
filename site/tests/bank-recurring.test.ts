import test from 'node:test';
import assert from 'node:assert/strict';
import {readBankPages,recurringBankCandidates,sourceFreshness,type BankTransaction} from '../lib/oron/bank-recurring.ts';

const start='2026-08-28',end='2026-11-25';
const accounts=[{account_id:'a1',name:'Test current'},{account_id:'a2',name:'Test credit'}];
const txn=(id:string,date:string,overrides:Partial<BankTransaction>={}):BankTransaction=>({transaction_id:id,account_id:'a1',merchant_name:'Test gym',merchant_entity_id:'m1',name:'Gym Ltd',date,pending:false,amount:19.99,iso_currency_code:'GBP',personal_finance_category:{primary:'PERSONAL_CARE',detailed:'PERSONAL_CARE_GYMS_AND_FITNESS_CENTERS'},...overrides});
const monthly=[txn('t1','2026-09-17'),txn('t2','2026-10-17'),txn('t3','2026-11-17')];
const groups=(rows:BankTransaction[])=>recurringBankCandidates(rows,accounts,end);

test('separate accounts and currencies, prefer qualified posted evidence and show three dated amounts',()=>{
  const weekly=['2026-11-05','2026-11-12','2026-11-19'].map((d,i)=>txn('w'+i,d,{account_id:'a2',iso_currency_code:'EUR'}));
  const values=groups([...monthly,...weekly]);
  assert.equal(values.length,2);assert.deepEqual(new Set(values.map(v=>v.cadence)),new Set(['weekly','monthly']));
  const month=values.find(g=>g.cadence==='monthly')!;
  assert.deepEqual(month.evidence,monthly.map(({date,amount})=>({date,amount})));
  assert.equal(month.currency,'GBP');assert.equal(month.accountName,'Test current');
  assert.equal(groups([...monthly.slice(0,2),txn('t3','2026-11-17',{iso_currency_code:'USD'})]).length,0);
  assert.equal(groups([...monthly.slice(0,2),txn('t3','2026-11-17',{account_id:'a2'})]).length,0);
});

test('ignore pending, reversals, transfers, card repayments, missing attribution, duplicate IDs and unstable amounts or timing',()=>{
  for(const override of [
    {pending:true},{amount:-19.99},{personal_finance_category:{primary:'TRANSFER_OUT'}},{personal_finance_category:{primary:'LOAN_PAYMENTS',detailed:'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT'}},
    {personal_finance_category:null},{merchant_name:null},{account_id:'not-owned'},{iso_currency_code:null},{amount:28},{date:'2026-11-22'},
  ])assert.equal(groups([...monthly.slice(0,2),{...monthly[2],...override}]).length,0);
  assert.equal(groups([...monthly,txn('refund',end,{amount:-19.99})]).length,0);
  assert.equal(groups([...monthly,txn('refund',end,{merchant_name:null,merchant_entity_id:null,personal_finance_category:{primary:'INCOME',detailed:'REFUND'},amount:-10})]).length,0);
  assert.equal(groups([...monthly,monthly[0]]).length,0);
  assert.equal(groups([...monthly,txn('pending','2026-11-17',{pending:true})]).length,1);
  assert.equal(groups(monthly.map(t=>({...t,merchant_entity_id:null}))).length,1);
  assert.equal(recurringBankCandidates(monthly,accounts,'2027-01-01').length,0);
});

test('pagination: bounded offsets, complete window, cap, disappearing page, changed total and partial outage',async()=>{
  const rows=Array.from({length:525},(_,i)=>txn('r'+i,end));
  const offsets:number[]=[];
  const fetcher=(total:number)=>(offset:number,count:number)=>{offsets.push(offset);return Promise.resolve({accounts,transactions:rows.slice(offset,Math.min(total,offset+count)),total_transactions:total});};
  const complete=await readBankPages(fetcher(223),start,end);assert.deepEqual(offsets,[0,100,200]);assert.equal(complete.rows.length,223);assert.deepEqual(complete.gaps,[]);
  offsets.length=0;const capped=await readBankPages(fetcher(525),start,end);assert.deepEqual(offsets,[0,100,200,300,400]);assert.equal(capped.rows.length,500);assert.match(capped.gaps.join(' '),/500-row/);
  const page=(transactions:BankTransaction[],total_transactions:number)=>({accounts,transactions,total_transactions});
  const missing=await readBankPages(async offset=>offset?page([],101):page(rows.slice(0,100),101),start,end);
  assert.match(missing.gaps.join(' '),/before the reported/);
  const moved=await readBankPages(async offset=>offset?page([rows[100]],103):page(rows.slice(0,100),101),start,end);assert.match(moved.gaps.join(' '),/total changed/);
  const duplicate=await readBankPages(async()=>page([rows[0],rows[0]],2),start,end);assert.equal(duplicate.rows.length,1);assert.match(duplicate.gaps.join(' '),/more than once/);
  const mixed=await readBankPages(async()=>page([txn('x',end,{account_id:'stranger'}),txn('y','2026-02-31')],2),start,end);assert.equal(mixed.rows.length,0);
  const transient=async(offset:number)=>{if(offset)throw new Error('outage');return page(rows.slice(0,100),110);};
  assert.equal((await readBankPages(transient,start,end,()=>true)).rows.length,100);
  await assert.rejects(readBankPages(transient,start,end,()=>false),/outage/);
});

test('provider update timestamp distinguishes recent, aged, future and missing observations',()=>{
  const now=Date.parse('2026-11-25T12:00:00Z');
  assert.equal(sourceFreshness('2026-11-22T12:00:00Z',now).state,'recent');
  assert.equal(sourceFreshness('2026-11-22T11:59:59Z',now).state,'stale');
  for(const value of [null,'bad','2026-11-25','2026-11-26T12:00:00Z'])assert.equal(sourceFreshness(value,now).state,'unknown');
});
