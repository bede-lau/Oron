export type BankAccount={account_id?:string;name?:string;type?:string;balances?:{current?:number|null;iso_currency_code?:string|null;last_updated_datetime?:string|null}};
export type BankTransaction={transaction_id?:string;account_id?:string;merchant_entity_id?:string|null;merchant_name?:string|null;pending_transaction_id?:string|null;
  date:string;name:string;amount:number;iso_currency_code?:string|null;pending:boolean;personal_finance_category?:{primary?:string;detailed?:string}|null};
export type BankPage={accounts:BankAccount[];transactions:BankTransaction[];total_transactions:number};
const dayMs=86_400_000;
const pageSize=100;
const maxPages=5;
const dateValid=(date:unknown):date is string=>typeof date==='string'&&/^\d{4}-\d\d-\d\d$/.test(date)&&Number.isFinite(Date.parse(date+'T00:00:00Z'))&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date;
const validId=(id:unknown):id is string=>typeof id==='string' && id.length>0 && id.length<=256 && !/[\s\u0000-\u001f]/.test(id);
const label=(v:unknown)=>typeof v==='string'&&v.trim().length<=160&&!/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(v)?v.trim():'';

export async function readBankPages(fetchPage:(offset:number,count:number)=>Promise<BankPage>,start:string,end:string,recoverable:(reason:unknown)=>boolean=()=>false) {
  const byId=new Map<string,BankTransaction>();
  const withoutIds:BankTransaction[]=[];
  const gaps=new Set<string>();
  let accounts:BankAccount[]=[],total=0,offset=0,pages=0;
  for(;pages<maxPages;){
    let page:BankPage;
    try { page=await fetchPage(offset,pageSize); }
    catch(reason) { if(pages===0||!recoverable(reason))throw reason;gaps.add('A later provider page was unavailable.');break; }
    pages++;
    if(!page||!Array.isArray(page.accounts)||!Array.isArray(page.transactions)||page.transactions.length>pageSize||!Number.isSafeInteger(page.total_transactions)||page.total_transactions<0)
      throw new Error('Plaid returned an incomplete page structure.');
    if(pages===1){accounts=page.accounts;total=page.total_transactions;}
    else if(page.total_transactions!==total){gaps.add('The provider total changed during pagination.');break;}
    const accountIds=new Set(accounts.map(a=>a?.account_id).filter(validId));
    if(pages>1 && page.accounts.some(a=>validId(a?.account_id)&&!accountIds.has(a.account_id))) {gaps.add('The provider account set changed during pagination.');break;}
    if(page.transactions.length+offset>total)gaps.add('The provider returned more rows than reported.');
    if(!page.transactions.length&&offset<total){gaps.add('A provider page ended before the reported total.');break;}
    for(const row of page.transactions){
      if(!row||!dateValid(row.date)||row.date<start||row.date>end||!label(row.name)||!Number.isFinite(row.amount)||typeof row.pending!=='boolean'){
        gaps.add('Some transaction rows had missing or invalid fields.');continue;
      }
      if(validId(row.account_id)&&!accountIds.has(row.account_id)){gaps.add('Some transactions referenced an unverified account.');continue;}
      if(!validId(row.transaction_id)){withoutIds.push(row);gaps.add('Some rows lack a provider transaction ID.');continue;}
      if(byId.has(row.transaction_id)){gaps.add('A provider transaction ID appeared more than once.');continue;}
      byId.set(row.transaction_id,row);
    }
    offset+=page.transactions.length;
    if(offset>=total)break;
  }
  if(offset<total&&pages>=maxPages)gaps.add('The 500-row read limit was reached.');
  if(accounts.some(a=>!a||a.balances?.current!=null&&!Number.isFinite(a.balances.current)))throw new Error('Plaid returned an unreadable balance.');
  return {accounts,rows:[...byId.values(),...withoutIds],total,pages,gaps:[...gaps]};
}

export function sourceFreshness(timestamp:unknown,now:number) {
  if(typeof timestamp!=='string'||!/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(timestamp)||!Number.isFinite(Date.parse(timestamp))||Date.parse(timestamp)>now)return {asOf:null,state:'unknown' as const};
  return {asOf:new Date(timestamp).toISOString(),state:now-Date.parse(timestamp)>72*3_600_000?'stale' as const:'recent' as const};
}

const excluded=/^(?:INCOME|TRANSFER(?:_|$)|LOAN_PAYMENTS|LOAN_DISBURSEMENTS|BANK_FEES|CREDIT_CARD|REFUND|PAYMENT(?:_|$))/;
function merchant(row:BankTransaction) {
  const name=label(row.merchant_name);
  if(!name||!validId(row.account_id)||!row.iso_currency_code||!/^[A-Z]{3}$/.test(row.iso_currency_code))return null;
  const normalized=name.normalize('NFKC').toLowerCase().replace(/\s+/g,' ');
  const id=validId(row.merchant_entity_id)?row.merchant_entity_id:normalized;
  return {name,normalized,key:JSON.stringify([row.account_id,row.iso_currency_code,id]),refundKey:JSON.stringify([row.account_id,row.iso_currency_code,normalized])};
}
type Evidence={date:string;amount:number};
export type RecurringCandidate={merchant:string;currency:string;cadence:'weekly'|'monthly';evidence:Evidence[];estimatedNext:string;accountName:string;identity:string};

export function recurringBankCandidates(rows:BankTransaction[],accounts:BankAccount[],end:string):RecurringCandidate[] {
  const groups=new Map<string,BankTransaction[]>();
  const refunds=new Set<string>();const unknownRefunds=new Set<string>();
  const ids=new Set<string>();const repeated=new Set<string>();
  for(const r of rows)if(validId(r.transaction_id)){if(ids.has(r.transaction_id))repeated.add(r.transaction_id); ids.add(r.transaction_id);}
  const accountNames=new Map(accounts.filter(a=>validId(a.account_id)).map(a=>[a.account_id,label(a.name)||'Account']));
  for(const row of rows){
    const merch=merchant(row);
    if(!merch && !row.pending && row.amount<0 && /REFUND|REVERSAL/.test(row.personal_finance_category?.detailed||'')) unknownRefunds.add(JSON.stringify([row.account_id,row.iso_currency_code]));
    if(!merch||row.pending||!validId(row.transaction_id)||repeated.has(row.transaction_id)||!accountNames.has(row.account_id)||!dateValid(row.date)||row.date>end)continue;
    const primary=row.personal_finance_category?.primary||'', detailed=row.personal_finance_category?.detailed||'';
    if(row.amount<0||/REFUND|REVERSAL/.test(detailed)){refunds.add(merch.refundKey);refunds.add(merch.key);continue;}
    if(!Number.isFinite(row.amount)||row.amount<=0||!primary||primary==='OTHER'||excluded.test(primary)||/CREDIT_CARD_PAYMENT|TRANSFER|CASH_WITHDRAWAL/.test(detailed))continue;
    const batch=groups.get(merch.key)||[];batch.push(row);groups.set(merch.key,batch);
  }
  const results:RecurringCandidate[]=[];
  for(const [identity,group] of groups){
    if(group.length<3||group.length>16||refunds.has(identity))continue;
    const sorted=group.sort((a,b)=>a.date.localeCompare(b.date));
    const latest=sorted.at(-1)!;
    const source=merchant(latest)!;
    if(refunds.has(source.refundKey)||unknownRefunds.has(JSON.stringify([latest.account_id,latest.iso_currency_code])))continue;
    const dates=sorted.map(row=>Date.parse(row.date+'T00:00:00Z')/dayMs);
    const intervals=dates.slice(1).map((d,i)=>d-dates[i]);
    const cadence=intervals.every(n=>n>=6&&n<=8)?'weekly':intervals.every(n=>n>=26&&n<=33)?'monthly':null;
    if(!cadence||Date.parse(end+'T00:00:00Z')/dayMs-dates.at(-1)!>(cadence==='weekly'?10:36))continue;
    const amounts=sorted.map(row=>row.amount);
    if(Math.max(...amounts)-Math.min(...amounts)>Math.max(0.01,Math.min(...amounts)*0.03))continue;
    const median=[...intervals].sort((a,b)=>a-b)[Math.floor(intervals.length/2)];
    results.push({identity,merchant:source.name,currency:latest.iso_currency_code!,accountName:accountNames.get(latest.account_id)!,cadence,
      estimatedNext:new Date((dates.at(-1)!+median)*dayMs).toISOString().slice(0,10),evidence:sorted.map(({date,amount})=>({date,amount}))});
  }
  return results.sort((a,b)=>a.merchant.localeCompare(b.merchant)).slice(0,20);
}
