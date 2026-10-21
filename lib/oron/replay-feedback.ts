import {db} from './store';
import {learningStore} from './learning';
import {observeAndProposeBehavior} from './behavior-learning-store';

export type ReplayPair={messageId:string;userMessageId:string;conversationId:string};
type Observer=(owner:string,input:{messageId:string;outcomeId:string})=>Promise<unknown>;

/**
 * Replay recovery for correction feedback, shared by every validated terminal replay
 * (transport turn receipts and workflow same-ID replays). The outcome is reconciled
 * through the stable guarded protocol (exact committed pair + original capture,
 * revisions and forget fences; stable outcome ID). The observer then runs for ANY
 * recorded outcome, because a crash may have happened after the outcome but before
 * observation; it is idempotent and opt-out/forget guarded. No task, planner, model
 * or provider work is replayed and the immutable answer is never changed.
 */
export async function reconcileReplayFeedback(owner:string,pair:ReplayPair,observe:Observer=observeAndProposeBehavior){
  try{
    const reconciled=await learningStore(db()).reconcileAnswerOutcome(owner,pair);
    if(reconciled.status==='recorded')await observe(owner,{messageId:pair.userMessageId,outcomeId:reconciled.outcome.id}).catch(()=>undefined);
    return reconciled;
  }catch{return null;/* Feedback reconciliation never replaces the immutable replay. */}
}
