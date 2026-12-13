import { actionIntentFor } from './action-continuation';
import { ownerActions } from './actions';
import { actionHash, ActionError } from './actions-store';
import type { ActionRecord, TaskAction } from './action-types';
import { commitmentDocumentCitation, readCommitmentDocument } from './commitment-document-source';
import { currentCommitmentSelection, selectedCommitment } from './commitment-inventory';
import { commitmentSnapshotGuard, type CommitmentReplyPair, type CompletionDirectAction } from './commitment-outcome-store';
import { redactCredentials } from './credential-guard';
import { gmailCommitmentCitation, readGmailCommitmentSource } from './gmail-commitment-source';
import { googleTasksScope } from './google';
import { forgottenContextGuard } from './private-context-guard';
import { sourceContextGuard } from './source-context-guard';
import { db, settings, type Data, type RecordItem } from './store';
import { contextMessagesGuard, currentPrivacyRevisionSql, type TurnFence } from './turn-guard';
import { googleConnection } from './workflow-lineage';
import { currentPrivacyRevision } from './workflow-store';

type Guard = {sql:string; bindings:(string|number)[]};
const combine = (...guards:Guard[]):Guard => ({
  sql:guards.map(g=>g.sql).join(''), bindings:guards.flatMap(g=>g.bindings),
});
const valid = (guard:Guard)=>db().prepare('SELECT 1 WHERE 1=1'+guard.sql).bind(...guard.bindings).first();
const stale = 'That commitment changed. Open it again so I can check';
const unavailable = 'I couldn’t verify the original source. Check access or send the link again';

// The selector can request a draft. It cannot supply its text, authorize a
// different task or silently start a completion watch.
function authorized(message:string,args:Data) {
  if (Object.keys(args).length!==1 || typeof args.trackCompletion!=='boolean') return false;
  const text=message.trim().replace(/[.!?]+$/,'');
  if (!/\b(?:create|add|draft|prepare|make|turn|put|save|set up)\b/i.test(text)
    || !/\bgoogle tasks?\b/i.test(text) || !/\b(?:it|this|that|the commitment|the promise)\b/i.test(text)
    || /[\d"“”‘`\n:]|\b(?:no|never|not|don['’]t|dont|cancel|stop|skip|avoid|instead|without|if|unless|other|different|another|first|second|third|called|named|titled|list|notes?|due|tomorrow|tmr|today|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|send|email|share|assign)\b/i.test(text)) return false;
  const watch=/\b(?:track|watch|follow up on) (?:it|this|that|the task|the commitment) (?:until|till) (?:I (?:finish|complete) (?:it|the task)|(?:it|the task)(?: is|['’]s) (?:marked )?(?:done|complete|completed))$/i;
  return args.trackCompletion ? watch.test(text) : !/\b(?:watch|track|until|follow up|when|once|after|complete|done)\b/i.test(text);
}

async function checkSource(owner:string,item:RecordItem) {
  const {gmailSource:g,documentSource:d}=item.commitment;
  if (g && d) return null;
  if (g) {
    const checked=await readGmailCommitmentSource(owner,g.id,g);
    return checked && {guard:checked.guard,sources:[gmailCommitmentCitation(checked.source)]};
  }
  if (d) {
    const checked=await readCommitmentDocument(owner,d.provider,d.id,d);
    return checked && {guard:checked.guard,sources:[commitmentDocumentCitation(checked.source)]};
  }
  return {guard:{sql:'',bindings:[]},sources:[]};
}

function commitmentGuard(owner:string,item:RecordItem,revision:number) {
  const origin=item.commitment.conversationId;
  return combine(commitmentSnapshotGuard(owner,origin,{id:item.id,updatedAt:item.updatedAt,status:item.status}),{
    sql:` AND ?=${currentPrivacyRevisionSql('?')} AND EXISTS (SELECT 1 FROM records f WHERE f.owner=? AND f.kind='followup' AND f.id=?
      AND json_extract(f.data,'$.title')=? AND json_extract(f.data,'$.commitment')=json(?))`,
    bindings:[revision,owner,owner,item.id,item.title,JSON.stringify(item.commitment)],
  });
}

export async function prepareCommitmentTask(owner:string,turn:TurnFence,previousId:string,selection:unknown,
  message:string,args:Data,telegram?:CommitmentReplyPair) {
  const choice=currentCommitmentSelection(selection);
  if(!choice||!authorized(message,args))return {error:'Should I use the saved title and deadline for a Google Task?'};
  const item=await selectedCommitment(owner,choice);
  if(!item||item.updatedAt!==choice.updatedAt||!['active','snoozed'].includes(item.status))return {error:stale};
  const {deadline,reviewMessageId,conversationId:origin,completionPlan}=item.commitment;
  let retry=false;
  if(completionPlan){
    const linked='That commitment already has a linked action. Want to check it?';
    if(completionPlan.target!=='google-task-complete'||completionPlan.privacyRevision!==await currentPrivacyRevision(owner))return {error:linked};
    const previous=await ownerActions().directCompletionEvidence(owner,completionPlan.actionScope?.conversationId??origin,
      completionPlan.actionId,completionPlan.target,completionPlan.payloadHash);
    if(!previous||previous.action.commitmentTask?.id!==item.id||previous.action.commitmentTask.confirmationId!==choice.confirmationId
      ||!await valid(previous.guard))return {error:linked};
    // Only a never-executed cancellation frees the commitment for a fresh review.
    // A retry of the same request reuses the draft without changing watch consent.
    retry=previous.action.status==='draft'&&previous.action.conversationId===turn.conversationId
      &&completionPlan.state===(args.trackCompletion?'tracking':'review');
    if(!retry&&(previous.action.status!=='cancelled'||previous.action.executionId))return {error:linked};
  }
  if(!reviewMessageId||!item.title?.trim()||item.title.length>200||redactCredentials(item.title)!==item.title)
    return {error:'I need a shorter, safe title for this task'};
  const current=await settings(owner);
  if(!current.googleAccessToken||!current.googleScopes?.includes(googleTasksScope))return {error:'Enable Google Tasks in Settings first'};
  const revision=await currentPrivacyRevision(owner);
  const conversationId=turn.conversationId;
  const refs=[choice.confirmationId,reviewMessageId].map(id=>({id,conversationId:origin}));
  if(previousId!==choice.confirmationId)refs.push({id:previousId,conversationId});
  const evidence=refs.map(({id})=>({kind:'message',id}));
  const base=combine(commitmentGuard(owner,item,revision),contextMessagesGuard(owner,refs),
    forgottenContextGuard(owner,evidence),sourceContextGuard(owner,evidence,Date.now()));
  if(!await valid(base))return {error:stale};
  const source=await checkSource(owner,item);
  if(!source)return {error:unavailable};
  const connection=await googleConnection(owner);
  if(!connection||!currentCommitmentSelection(choice))return {error:stale};
  const proof=combine(commitmentGuard(owner,item,revision),source.guard,{
    sql:" AND EXISTS (SELECT 1 FROM keys k,json_each(k.value,'$.googleScopes') s WHERE k.key=? AND s.value=?)",
    bindings:['settings:'+owner,googleTasksScope],
  });
  const payload:TaskAction={kind:'task',title:item.title,taskListId:'@default',notes:'',due:deadline??null};
  const ref={id:item.id,confirmationId:choice.confirmationId,revision};
  const duplicate:Guard={
    sql:` AND NOT EXISTS (SELECT 1 FROM records a WHERE a.owner=? AND a.kind='action'
      AND json_extract(a.data,'$.commitmentTask.id')=? AND json_extract(a.data,'$.status') NOT IN ('cancelled','failed'))`,
    bindings:[owner,item.id],
  };
  const generation=await ownerActions().cancelledGeneration(owner,conversationId,payload);
  const key=await actionHash(['commitment-task',ref,generation]);
  let action:ActionRecord;
  try {
    action=await ownerActions().create(owner,payload,{conversationId,turn,contextMessageRefs:refs,
      lookupConnectionGuard:connection.guard,commitmentTask:ref,idempotencyKey:key,extraGuard:combine(proof,duplicate)});
  }catch(error){
    if(error instanceof ActionError&&error.status===409)return {error:'Check your existing task draft or reopen the commitment'};
    throw error;
  }
  if(action.status!=='draft')return {error:'There’s already a task for this commitment. Check its status first'};
  const crossChat=origin!==conversationId;
  const captureIds=[choice.confirmationId,reviewMessageId];
  if(retry&&action.id!==completionPlan.actionId)return {error:stale};
  const plan:CompletionDirectAction|undefined=retry?undefined:{
    target:'google-task-complete',actionId:action.id,payloadHash:await actionHash(action.payload),commitmentTitle:item.title,
    privacyRevision:revision,evidenceMessageIds:crossChat?[previousId]:[...new Set([...captureIds,previousId])],
    ...(crossChat?{actionScope:{conversationId,commitmentMessageIds:captureIds}}:{}),
    ...(args.trackCompletion?{observation:{checkAfter:0,...(telegram?{telegram}:{})}}:{reviewOnly:true}),
  };
  const details={
    actionIntent:actionIntentFor(message,'drafted',action.id),commitmentProofGuard:proof,commitmentSourcePair:telegram,
    actionGuards:[{id:action.id,revision:action.revision,status:action.status}],ownerCommitmentSelection:choice,
    ...(plan?{commitmentCompletionPlan:plan,commitmentSnapshot:{id:item.id,status:item.status,updatedAt:item.updatedAt,originConversationId:origin}}:{}),
  };
  return {details,actionId:action.id,guard:connection.guard,refs,sources:source.sources,
    summary:retry?'Here’s the existing task draft':args.trackCompletion?'Task drafted. After approval, I’ll check until Google Tasks shows it’s done':'Google Task drafted. Take a look before approving'};
}

/** Require the original promise, source and a committed draft before an external write. */
export async function commitmentTaskExecutionGuard(owner:string,action:ActionRecord) {
  const ref=action.commitmentTask;
  if(!ref||action.payload.kind!=='task'||action.payload.taskListId!=='@default'||action.payload.notes!==''||!action.conversationId)return null;
  const item=await selectedCommitment(owner,ref);
  if(!item||!['active','snoozed'].includes(item.status)||item.title!==action.payload.title
    ||item.commitment.completionPlan?.actionId!==action.id
    ||(item.commitment.deadline??null)!==action.payload.due)return null;
  const source=await checkSource(owner,item);
  if(!source)return null;
  return combine(commitmentGuard(owner,item,ref.revision),source.guard,commitmentTaskReviewGuard(owner,action));
}

export function commitmentTaskReviewGuard(owner:string,action:ActionRecord):Guard {
  const ref=action.commitmentTask;
  if(!ref||!action.conversationId)return {sql:' AND 0',bindings:[]};
  return {
    sql:` AND EXISTS (SELECT 1 FROM records m WHERE m.owner=? AND m.kind='message'
      AND json_extract(m.data,'$.conversationId')=? AND json_extract(m.data,'$.role')='assistant'
      AND json_extract(m.data,'$.actionIntent.status')='drafted' AND json_extract(m.data,'$.actionIntent.actionId')=?
      AND EXISTS (SELECT 1 FROM json_each(m.data,'$.actionIds') review WHERE review.value=?)
      AND json_extract(m.data,'$.ownerCommitmentSelection.confirmationId')=?)`,
    bindings:[owner,action.conversationId,action.id,action.id,ref.confirmationId],
  };
}
