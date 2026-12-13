import { approvedObservationConnectionGuard } from './commitment-action-observers';
import { linkedActionRecovery } from './commitment-action-outcome';
import { currentCommitmentSelection, selectedCommitment } from './commitment-inventory';
import type { CommitmentReplyPair, CompletionDirectAction, SavedCompletionDirectAction } from './commitment-outcome-store';
import { commitmentTaskExecutionGuard } from './commitment-task';
import { googleTasksScope } from './google';
import { settings, type Data } from './store';

// Validate consent after model dispatch. A quote, condition, different target
// or a second instruction cannot grant background access.
function consent(message:string,args:Data) {
  if(Object.keys(args).length!==1)return false;
  const text=message.toLowerCase().trim().replace(/[.!?]+$/,'').replace(/’/g,"'")
    .replace(/^(?:(?:can|could|would) you )?(?:please |pls )?/,'').replace(/,? (?:please|pls)$/,'');
  const target='(?:it|this|that|(?:this|that|the) (?:google task|task|commitment))';
  if(args.operation==='stop')return new RegExp('^(?:stop|pause) (?:tracking|watching|checking(?: on)?|following up on) '+target+'$').test(text);
  if(args.operation!=='start')return false;
  const until="(?: (?:until|till) (?:(?:it|the task)(?: is|'s) (?:marked )?(?:done|complete|completed)|i (?:finish|complete) it))";
  return new RegExp('^(?:(?:track|watch|follow up on|(?:start|resume|keep) (?:tracking|watching|checking(?: on)?)) '+target+until+'?|keep checking'+until+')$').test(text);
}

const stale='That task changed. Check its status again';
export async function manageSelectedTaskWatch(owner:string,conversationId:string,previousId:string,selection:unknown,
  message:string,args:Data,telegram?:CommitmentReplyPair) {
  const choice=currentCommitmentSelection(selection);
  if(!choice||!consent(message,args))return {error:'Do you want me to start or stop checking this task?'};
  const item=await selectedCommitment(owner,choice);
  if(!item||item.updatedAt!==choice.updatedAt||!['active','snoozed'].includes(item.status))return {error:stale};
  const origin=item.commitment.conversationId;
  const plan=item.commitment.completionPlan as SavedCompletionDirectAction|undefined;
  if(plan?.target!=='google-task-complete'||plan.commitmentTitle!==item.title||!['tracking','review','stopped'].includes(plan.state))
    return {error:'I need a linked Google Task to check'};
  const refs=[{id:previousId,conversationId}];
  const details:Data={ownerCommitmentSelection:choice,commitmentSourcePair:telegram};
  const guard={selectedTaskActionId:plan.actionId,
    sql:` AND EXISTS (SELECT 1 FROM records f WHERE f.owner=? AND f.kind='followup' AND f.id=? AND f.updated_at=?
      AND json_extract(f.data,'$.commitment.completionPlan')=json(?))`,
    bindings:[owner,item.id,item.updatedAt,JSON.stringify(plan)] as (string|number)[]};
  details.commitmentProofGuard=guard;
  const start=args.operation==='start';
  if(!start&&plan.state!=='tracking')return {summary:'I’m not tracking that task',details,refs};
  const binding:CompletionDirectAction={
    target:plan.target,actionId:plan.actionId,payloadHash:plan.payloadHash,commitmentTitle:item.title,
    privacyRevision:plan.privacyRevision,evidenceMessageIds:plan.evidenceMessageIds,
    actionScope:plan.actionScope??{conversationId:origin,commitmentMessageIds:[]},
  };
  let summary='Stopped checking. Your task stays open';
  if(start){
    const proof=await linkedActionRecovery(owner,{id:item.id,instructionId:plan.instructionMessageId},Date.now(),false,'review');
    const action=proof?.action;
    if(!proof||!action||action.commitmentTask?.id!==item.id||action.commitmentTask.confirmationId!==choice.confirmationId
      ||!(action.status==='draft'||action.status==='approved'||proof.verifiedReceipt))
      return {error:'I couldn’t verify that Google Task. Check its status again'};
    const prefs=await settings(owner);
    const connection=action.status==='draft'?null:await approvedObservationConnectionGuard(owner,action);
    if(!prefs.googleAccessToken||!prefs.googleScopes?.includes(googleTasksScope)||action.status!=='draft'&&!connection)
      return {error:'Check the Google Tasks connection in Settings'};
    const review=await commitmentTaskExecutionGuard(owner,action);
    if(!review||!currentCommitmentSelection(choice))return {error:'I couldn’t verify the original task and source. Check them again'};
    for(const check of [proof.guard,review,connection]){
      if(check){guard.sql+=check.sql;guard.bindings.push(...check.bindings);}
    }
    guard.sql+=" AND EXISTS (SELECT 1 FROM keys k,json_each(k.value,'$.googleScopes') s WHERE k.key=? AND s.value=? AND COALESCE(json_extract(k.value,'$.googleAccessToken'),'')<>'')";
    guard.bindings.push('settings:'+owner,googleTasksScope);
    refs.push(...proof.contextMessageRefs);
    if(plan.state==='tracking')return {summary:'I’m already tracking that task',details,refs};
    binding.observation={checkAfter:0,...(telegram?{telegram}:{})};
    summary=action.status==='draft'?'I’ll start checking once you approve the task':'I’ll check until Google Tasks shows it’s done';
  }else binding.stopTracking=true;
  details.commitmentCompletionPlan=binding;
  details.commitmentSnapshot={id:item.id,updatedAt:item.updatedAt,status:item.status,originConversationId:origin};
  return {summary,details,refs};
}
