import type {LedgerCurrency,LedgerEntry} from './spending-ledger';

export type CurrencyTotals={currency:LedgerCurrency;recordedExpense:number;recordedIncome:number;estimatedExpense:number;estimatedIncome:number};
type CategoryTotals={currency:LedgerCurrency;category:string;recordedExpense:number;estimatedExpense:number};

export function parseLedgerMinor(value:unknown,scale:number):number|null {
  if(typeof value!=='string'||!/^\d{1,8}(?:\.\d{1,3})?$/.test(value))return null;
  const [whole,fraction='']=value.split('.');
  if(fraction.length>scale)return null;
  const minor=Number(whole)*10**scale+Number(fraction.padEnd(scale,'0'));
  return minor>0&&Number.isSafeInteger(minor)?minor:null;
}

export function ledgerCurrencyTotals(entries:LedgerEntry[]):CurrencyTotals[] {
  const totals=new Map<LedgerCurrency,CurrencyTotals>();
  for(const {currency,kind,basis,amountMinor} of entries){
    const total=totals.get(currency)??{currency,recordedExpense:0,recordedIncome:0,estimatedExpense:0,estimatedIncome:0};
    if(basis==='recorded'){
      if(kind==='expense')total.recordedExpense+=amountMinor;
      else total.recordedIncome+=amountMinor;
    }else{
      if(kind==='expense')total.estimatedExpense+=amountMinor;
      else total.estimatedIncome+=amountMinor;
    }
    totals.set(currency,total);
  }
  return [...totals.values()].sort((a,b)=>a.currency.localeCompare(b.currency));
}

export function ledgerExpenseCategories(entries:LedgerEntry[]):CategoryTotals[] {
  const totals=new Map<string,CategoryTotals>();
  for(const {currency,kind,basis,category,amountMinor} of entries){
    if(kind!=='expense')continue;
    const key=JSON.stringify([currency,category]);
    const total=totals.get(key)??{currency,category,recordedExpense:0,estimatedExpense:0};
    if(basis==='recorded')total.recordedExpense+=amountMinor;
    else total.estimatedExpense+=amountMinor;
    totals.set(key,total);
  }
  return [...totals.values()].sort((a,b)=>a.currency.localeCompare(b.currency)||
    b.recordedExpense-a.recordedExpense||b.estimatedExpense-a.estimatedExpense||a.category.localeCompare(b.category));
}
