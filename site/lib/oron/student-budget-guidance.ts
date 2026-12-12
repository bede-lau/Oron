import type {StudentBudgetComparison} from './student-budget-math';

export type StudentBudgetGuidance = {
 kind:'empty'|'over-recorded'|'over-estimated'|'over-buffer'|'allocated'|'room';
 title:string;
 tip:string;
};

// Identify the first layer that crosses the saved limit. No transaction text is needed.
export function studentBudgetGuidance(value:StudentBudgetComparison):StudentBudgetGuidance{
 if(value.remainingRecordedMinor<0)return {
  kind:'over-recorded',
  title:'Recorded expenses are over the target',
  tip:'Check for duplicate entries first. If a one-off cost like a course book explains the difference, keep it separate when planning a typical month.',
 };
 if(value.remainingIncludingEstimatesMinor<0)return {
  kind:'over-estimated',
  title:'Estimates take the plan over the target',
  tip:'If you’ve paid an estimated bill, update that entry with the actual amount. Adding a second entry could count it twice.',
 };
 if(value.remainingIncludingBufferMinor<0)return {
  kind:'over-buffer',
  title:'The set-aside takes the plan over the target',
  tip:'Check whether the same cost is already in your expenses. For example, a train ticket might be both an estimate and part of your set-aside.',
 };
 if(value.remainingIncludingBufferMinor===0)return {
  kind:'allocated',
  title:'The plan uses the full target',
  tip:'Check for any costs still missing from this month, like a subscription renewal or a trip home.',
 };
 if(value.recordedCount===0&&value.estimatedCount===0)return {
  kind:'empty',
  title:'No matching expenses yet',
  tip:'Start with one cost for this month, like a meal or a bus fare. Mark it as an estimate if you’re still waiting for the exact amount.',
 };
 return {
  kind:'room',
  title:'The plan is below the target',
  tip:'Before planning around the gap, check for one-off costs like course materials or travel home that you haven’t entered yet.',
 };
}
