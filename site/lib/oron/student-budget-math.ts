import type {LedgerCurrency,LedgerEntry} from './spending-ledger';
import {parseLedgerMinor} from './spending-ledger-summary';

export type StudentBudgetTarget={
 month:string;
 currency:LedgerCurrency;
 category:string;
 limitMinor:number;
 bufferMinor:number;
};

export type StudentBudgetComparison={
 recordedMinor:number;
 estimatedMinor:number;
 recordedCount:number;
 estimatedCount:number;
 remainingRecordedMinor:number;
 remainingIncludingEstimatesMinor:number;
 remainingIncludingBufferMinor:number;
};

export function budgetCategoryKey(category:string):string{
 return category.normalize('NFC').trim().replace(/\s+/gu,' ').toLocaleLowerCase('en-GB');
}

export function parseBudgetSetAside(value:unknown,scale:number):number|null{
 if(typeof value!=='string')return null;
 if(value==='')return 0;
 const zero=/^0{1,8}(?:\.0{1,3})?$/.test(value);
 if(zero&&(value.split('.')[1]?.length??0)<=scale)return 0;
 return parseLedgerMinor(value,scale);
}

export function studentBudgetComparison(
 entries:readonly LedgerEntry[],
 target:StudentBudgetTarget,
):StudentBudgetComparison{
 const wantedCategory=budgetCategoryKey(target.category);
 let recordedMinor=0,estimatedMinor=0,recordedCount=0,estimatedCount=0;
 for(const entry of entries){
  if(entry.date.slice(0,7)!==target.month||entry.currency!==target.currency||entry.kind!=='expense')continue;
  if(wantedCategory&&budgetCategoryKey(entry.category)!==wantedCategory)continue;
  if(!Number.isSafeInteger(entry.amountMinor)||entry.amountMinor<=0)continue;
  if(entry.basis==='recorded'){recordedMinor+=entry.amountMinor;recordedCount++;}
  else if(entry.basis==='estimated'){estimatedMinor+=entry.amountMinor;estimatedCount++;}
 }
 return {
  recordedMinor,estimatedMinor,recordedCount,estimatedCount,
  remainingRecordedMinor:target.limitMinor-recordedMinor,
  remainingIncludingEstimatesMinor:target.limitMinor-recordedMinor-estimatedMinor,
  remainingIncludingBufferMinor:target.limitMinor-recordedMinor-estimatedMinor-target.bufferMinor,
 };
}
