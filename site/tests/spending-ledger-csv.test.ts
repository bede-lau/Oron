import assert from 'node:assert/strict';
import test from 'node:test';
import {parseExpenseCsv} from '../lib/oron/spending-ledger-csv';

const file=(content:BlobPart,name='expenses.csv')=>new File([content],name,{type:'text/csv'});

test('local CSV keeps exact debit values, record positions and plain descriptions through quoting',async()=>{
 const content='\ufeffCurrency, Description, Date ,Debit,Account note\r\n'+
  'GBP,"Campus, shop ""paper""\n upstairs",2026-11-25,12.80,ignored account note\r\n'+
  'GBP,"Campus, shop ""paper""\n upstairs",2026-11-25,12.80,another ignored note\r\n'+
  'JPY,Travel,2026-11-26,150,ignored\r\n';
 const preview=await parseExpenseCsv(file(content));
 assert.match(preview.digest,/^[a-f0-9]{64}$/);
 assert.deepEqual(preview.rows,[
  {row:2,date:'2026-11-25',amount:'12.80',currency:'GBP',description:'Campus, shop "paper"\n upstairs'},
  {row:3,date:'2026-11-25',amount:'12.80',currency:'GBP',description:'Campus, shop "paper"\n upstairs'},
  {row:4,date:'2026-11-26',amount:'150',currency:'JPY',description:'Travel'},
 ]);
 assert.equal(preview.skipped,0);
 assert.equal((await parseExpenseCsv(file(content,'renamed.CSV'))).digest,preview.digest);
 assert.notEqual((await parseExpenseCsv(file(content+'\r\n'))).digest,preview.digest);
 assert.doesNotMatch(JSON.stringify(preview),/Account note|ignored|expenses\.csv/);
});

test('local CSV skips credits, invalid dates, missing currency, unsupported precision and ragged rows',async()=>{
 const content=['Date,Debit,Currency','2026-11-25,-1.00,GBP','2026-02-30,10.00,GBP',
  '2026-11-26,3.00,JPY','2026-11-27,12.00,','2026-11-28,10.00,XYZ','2026-11-30,12.80',
  '2026-12-01,0,GBP','2026-12-02,1.235,KWD'].join('\n');
 const preview=await parseExpenseCsv(file(content));
 assert.deepEqual(preview.rows,[{row:9,date:'2026-12-02',amount:'1.235',currency:'KWD',description:''}]);
 assert.equal(preview.skipped,7);
});

test('local CSV rejects invalid headers, ambiguous parsing and oversized input',async()=>{
 await assert.rejects(parseExpenseCsv(file('Date,date,Debit,Currency\n2026-01-01,2026-01-01,12,GBP')),/unique Date/);
 await assert.rejects(parseExpenseCsv(file('Date,Amount,Currency\n2026-01-01,12,GBP')),/unique Date/);
 await assert.rejects(parseExpenseCsv(file('Date,Debit,Currency\n2026-01-01,"12,GBP')),/valid UTF-8 CSV/);
 await assert.rejects(parseExpenseCsv(file(Uint8Array.of(0xc3,0x28))),/valid UTF-8 CSV/);
 await assert.rejects(parseExpenseCsv(file('x'.repeat(65_537))),/up to 64 KB/);
 await assert.rejects(parseExpenseCsv(file('Date,Debit,Currency\n'+'2026-01-01,12,GBP\n'.repeat(201))),/up to 200 data rows/);
 await assert.rejects(parseExpenseCsv(file('Date,Debit,Currency','notes.txt')),/CSV file/);
});
