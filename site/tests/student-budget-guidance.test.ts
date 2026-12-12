import assert from 'node:assert/strict';
import test from 'node:test';
import {studentBudgetGuidance} from '../lib/oron/student-budget-guidance.ts';
import {studentBudgetComparison,type StudentBudgetTarget} from '../lib/oron/student-budget-math.ts';
import type {LedgerEntry} from '../lib/oron/spending-ledger.ts';

const target=(overrides:Partial<StudentBudgetTarget>={}):StudentBudgetTarget=>({month:'2027-04',currency:'GBP',category:'',limitMinor:10_000,bufferMinor:0,...overrides});
function entry(input:Partial<LedgerEntry>&Pick<LedgerEntry,'date'|'amountMinor'|'currency'|'kind'|'basis'|'category'>):LedgerEntry{
 return {id:crypto.randomUUID(),version:crypto.randomUUID(),...input};
}
function guide(entries:readonly LedgerEntry[],budget:StudentBudgetTarget){
 return studentBudgetGuidance(studentBudgetComparison(entries,budget));
}
const expense=(amountMinor:number,overrides:Partial<LedgerEntry>={})=>entry({date:'2027-04-10',amountMinor,currency:'GBP',kind:'expense',basis:'recorded',category:'Food',...overrides});

test('classification follows overspend priority before estimates, buffer and empty states',()=>{
 const overRecorded=guide([expense(11_000),expense(8_000,{basis:'estimated'})],target({bufferMinor:9_000}));
 assert.equal(overRecorded.kind,'over-recorded');
 const overEstimated=guide([expense(5_000),expense(6_000,{basis:'estimated'})],target());
 assert.equal(overEstimated.kind,'over-estimated');
 const overBuffer=guide([expense(5_000),expense(2_000,{basis:'estimated'})],target({bufferMinor:4_000}));
 assert.equal(overBuffer.kind,'over-buffer');
 assert.equal(guide([],target()).kind,'empty');
 assert.equal(guide([expense(4_000)],target({limitMinor:10_000,bufferMinor:6_000})).kind,'allocated');
 assert.equal(guide([expense(4_000)],target({limitMinor:10_000,bufferMinor:5_999})).kind,'room');
});

test('zero remainder is equality, while an oversized set-aside can classify an otherwise empty budget',()=>{
 assert.equal(guide([expense(10_000)],target()).kind,'allocated','recorded spend exactly at the target is not over-recorded');
 assert.equal(guide([expense(5_000),expense(5_000,{basis:'estimated'})],target()).kind,'allocated','recorded plus estimated spend exactly at the target is not over-estimated');
 assert.equal(guide([],target({bufferMinor:10_000})).kind,'allocated','set-aside exactly at the target is not over-buffer');
 assert.equal(guide([],target({bufferMinor:10_001})).kind,'over-buffer','over-buffer has priority over empty when set-aside exceeds the target');
});

test('guidance follows the comparison scope and never echoes ledger labels or claims bank activity',()=>{
 const rows=[
  expense(2_000,{category:'private RAW_LABEL_MARKER'}),
  expense(90_000,{date:'2027-03-31'}),
  expense(90_000,{currency:'EUR'}),
  expense(90_000,{kind:'income'}),
  expense(90_000,{category:'Other'}),
 ];
 const scoped=guide(rows,target({category:'private RAW_LABEL_MARKER',limitMinor:10_000}));
 assert.equal(scoped.kind,'room','out-of-month, other-currency, income and other-category rows do not affect this comparison');
 const copy=Object.values(scoped).join(' ');
 assert.doesNotMatch(copy,/RAW_LABEL_MARKER/u);
 assert.doesNotMatch(copy,/\b(?:bank|banking|transaction|transactions|account balance|paid|purchased)\b/iu);
});

test('classification respects KWD and JPY minor units without currency conversion',()=>{
 const kwd=guide([
  entry({date:'2027-04-01',amountMinor:11_250,currency:'KWD',kind:'expense',basis:'recorded',category:'Food'}),
  entry({date:'2027-04-02',amountMinor:2_000,currency:'GBP',kind:'expense',basis:'recorded',category:'Food'}),
 ],target({currency:'KWD',limitMinor:10_000}));
 assert.equal(kwd.kind,'over-recorded','three-decimal KWD minor units are compared directly');
 const jpy=guide([
  entry({date:'2027-04-01',amountMinor:9_000,currency:'JPY',kind:'expense',basis:'recorded',category:'Food'}),
  entry({date:'2027-04-02',amountMinor:2_000,currency:'JPY',kind:'expense',basis:'estimated',category:'Food'}),
 ],target({currency:'JPY',limitMinor:10_000}));
 assert.equal(jpy.kind,'over-estimated','zero-decimal JPY minor units remain exact and are not converted');
});
