import assert from 'node:assert/strict';
import test from 'node:test';
import {budgetCategoryKey,studentBudgetComparison,type StudentBudgetTarget} from '../lib/oron/student-budget-math.ts';
import type {LedgerEntry} from '../lib/oron/spending-ledger.ts';

function entry(input:Partial<LedgerEntry>&Pick<LedgerEntry,'date'|'amountMinor'|'currency'|'kind'|'basis'|'category'>):LedgerEntry{
 return {id:crypto.randomUUID(),version:crypto.randomUUID(),...input};
}
const target=(overrides:Partial<StudentBudgetTarget>={}):StudentBudgetTarget=>({month:'2027-04',currency:'GBP',category:'',limitMinor:10_000,bufferMinor:0,...overrides});
const empty={recordedMinor:0,estimatedMinor:0,recordedCount:0,estimatedCount:0,remainingRecordedMinor:10_000,remainingIncludingEstimatesMinor:10_000,remainingIncludingBufferMinor:10_000};

test('category keys normalize Unicode canonically, whitespace and case',()=>{
 assert.equal(budgetCategoryKey('  CAFÉ\t Books  '),'café books');
 assert.equal(budgetCategoryKey('Cafe\u0301   BOOKS'),'café books');
 assert.equal(budgetCategoryKey('   '),'');
});

test('monthly comparison filters exact month, currency, expense and normalized optional category',()=>{
 const rows=[
  entry({date:'2027-04-03',amountMinor:1_250,currency:'GBP',kind:'expense',basis:'recorded',category:' Books '}),
  entry({date:'2027-04-12',amountMinor:700,currency:'GBP',kind:'expense',basis:'estimated',category:'books'}),
  entry({date:'2027-04-14',amountMinor:900,currency:'GBP',kind:'expense',basis:'recorded',category:'Travel'}),
  entry({date:'2027-04-15',amountMinor:3_000,currency:'GBP',kind:'income',basis:'recorded',category:'Books'}),
  entry({date:'2027-03-31',amountMinor:8_000,currency:'GBP',kind:'expense',basis:'recorded',category:'Books'}),
  entry({date:'2027-04-20',amountMinor:4_000,currency:'EUR',kind:'expense',basis:'recorded',category:'Books'}),
 ];
 assert.deepEqual(studentBudgetComparison(rows,target({category:'BOOKS'})),{
  recordedMinor:1_250,estimatedMinor:700,recordedCount:1,estimatedCount:1,
  remainingRecordedMinor:8_750,remainingIncludingEstimatesMinor:8_050,remainingIncludingBufferMinor:8_050,
 });
 assert.deepEqual(studentBudgetComparison(rows,target()),{
  recordedMinor:2_150,estimatedMinor:700,recordedCount:2,estimatedCount:1,
  remainingRecordedMinor:7_850,remainingIncludingEstimatesMinor:7_150,remainingIncludingBufferMinor:7_150,
 });
});

test('a corrected ledger row is counted once using its current values',()=>{
 const corrected=entry({id:'same-entry',version:'new-version',date:'2027-04-08',amountMinor:2_350,currency:'GBP',kind:'expense',basis:'recorded',category:'Books'});
 const result=studentBudgetComparison([corrected],target({limitMinor:2_350}));
 assert.deepEqual(result,{recordedMinor:2_350,estimatedMinor:0,recordedCount:1,estimatedCount:0,remainingRecordedMinor:0,remainingIncludingEstimatesMinor:0,remainingIncludingBufferMinor:0});
});

test('minor-unit arithmetic remains exact for JPY and KWD and includes estimates and buffer',()=>{
 const jpy=studentBudgetComparison([
  entry({date:'2027-04-01',amountMinor:2_000,currency:'JPY',kind:'expense',basis:'recorded',category:'Food'}),
  entry({date:'2027-04-02',amountMinor:3_000,currency:'JPY',kind:'expense',basis:'estimated',category:'Food'}),
 ],target({currency:'JPY',limitMinor:5_000,bufferMinor:0}));
 assert.deepEqual(jpy,{recordedMinor:2_000,estimatedMinor:3_000,recordedCount:1,estimatedCount:1,remainingRecordedMinor:3_000,remainingIncludingEstimatesMinor:0,remainingIncludingBufferMinor:0});

 const kwd=studentBudgetComparison([
  entry({date:'2027-04-01',amountMinor:1_125,currency:'KWD',kind:'expense',basis:'recorded',category:'Food'}),
  entry({date:'2027-04-02',amountMinor:375,currency:'KWD',kind:'expense',basis:'estimated',category:'Food'}),
 ],target({currency:'KWD',limitMinor:2_000,bufferMinor:250}));
 assert.deepEqual(kwd,{recordedMinor:1_125,estimatedMinor:375,recordedCount:1,estimatedCount:1,remainingRecordedMinor:875,remainingIncludingEstimatesMinor:500,remainingIncludingBufferMinor:250});
});

test('empty comparisons preserve the full limit and overspending is not clamped',()=>{
 assert.deepEqual(studentBudgetComparison([],target()),empty);
 assert.equal(studentBudgetComparison([
  entry({date:'2027-04-01',amountMinor:12_000,currency:'GBP',kind:'expense',basis:'recorded',category:'Food'}),
 ],target({limitMinor:10_000})).remainingRecordedMinor,-2_000);
});
