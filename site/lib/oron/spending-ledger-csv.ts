import {parse} from 'csv-parse/browser/esm/sync';
import type {LedgerCurrency} from './spending-ledger';
import {ledgerCurrencies,parseLedgerMinor,validLedgerDate} from './spending-ledger-summary';

export type CsvExpenseRow={row:number;date:string;amount:string;currency:LedgerCurrency;description:string};
export type CsvExpenseDraft={digest:string;rows:CsvExpenseRow[];skipped:number};

const maxFileBytes=64*1024;
const maxExpenseRows=200;

export async function parseExpenseCsv(file:File):Promise<CsvExpenseDraft>{
 if(!/\.csv$/i.test(file.name)||file.size<1||file.size>maxFileBytes)throw new Error('Choose a CSV file up to 64 KB.');
 const bytes=await file.arrayBuffer();
 let records:string[][];
 try{
  const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  if(source.includes('\u0000'))throw new Error('Invalid text');
  records=parse(source,{relax_column_count:true,max_record_size:4096}) as string[][];
 }catch{throw new Error('Use a valid UTF-8 CSV with comma-separated columns.');}
 if(records.length>maxExpenseRows+1)throw new Error('Use a CSV with up to 200 data rows.');
 const header=records[0]?.map(value=>value.trim().toLowerCase())??[];
 const dateIndex=header.indexOf('date'),debitIndex=header.indexOf('debit'),currencyIndex=header.indexOf('currency'),descriptionIndex=header.indexOf('description');
 if(dateIndex<0||debitIndex<0||currencyIndex<0||header.some(name=>!name)||new Set(header).size!==header.length){
  throw new Error('Use unique Date, Debit and Currency columns. Description is optional.');
 }
 const rows:CsvExpenseRow[]=[];
 for(const [index,cells] of records.slice(1).entries()){
  if(cells.length!==header.length)continue;
  const date=cells[dateIndex].trim(),amount=cells[debitIndex].trim(),currency=cells[currencyIndex].trim();
  if(!validLedgerDate(date)||!Object.hasOwn(ledgerCurrencies,currency))continue;
  const code=currency as LedgerCurrency;
  if(parseLedgerMinor(amount,ledgerCurrencies[code])===null)continue;
  const description=descriptionIndex<0?'':cells[descriptionIndex];
  rows.push({row:index+2,date,amount,currency:code,description});
 }
 const digest=await crypto.subtle.digest('SHA-256',bytes);
 return {digest:Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join(''),
  rows,skipped:records.length-1-rows.length};
}
