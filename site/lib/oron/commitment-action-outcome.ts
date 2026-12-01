import { ownerActions } from './actions';
import { directActionCompletions, directActionTargets, isDirectActionTarget, type DirectActionTarget } from './commitment-action-contract';
import type { CompletionDirectAction, SavedCompletionDirectAction } from './commitment-outcome-store';
import { forgottenContextGuard } from './private-context-guard';
import { sourceContextGuard } from './source-context-guard';
import { db, get, type RecordItem } from './store';
import { contextMessagesGuard, currentPrivacyRevisionSql } from './turn-guard';
import { currentPrivacyRevision } from './workflow-store';

type ProofGuard = { sql: string; bindings: (string | number)[] };

const privacyGuard = (owner: string, revision: number): ProofGuard => ({
  sql: ` AND ?=${currentPrivacyRevisionSql('?')}`, bindings: [revision, owner],
});
const combined = (...guards: ProofGuard[]): ProofGuard => ({
  sql: guards.map(guard => guard.sql).join(' '), bindings: guards.flatMap(guard => guard.bindings),
});
const eligible = (guard: ProofGuard) => db().prepare('SELECT 1 AS ok WHERE 1=1'+guard.sql).bind(...guard.bindings).first();

async function reviewedActions(owner: string, conversationId: string, target: DirectActionTarget, name: string) {
  // Anchor to the first committed review for each action, rather than a later
  // status reply or button reissue which also happens to point at that draft.
  const { kind, nameField } = directActionCompletions[target];
  const result = await db().prepare(`SELECT action.id,
    (SELECT review.id FROM records review JOIN records origin
      ON origin.owner=review.owner AND origin.kind='message' AND origin.created_at=review.created_at-1
      AND json_extract(origin.data,'$.conversationId')=? AND json_extract(origin.data,'$.role')='user'
      AND COALESCE(json_extract(origin.data,'$.generatedPrompt'),0)=0
    WHERE review.owner=action.owner AND review.kind='message' AND json_extract(review.data,'$.role')='assistant'
      AND json_extract(review.data,'$.conversationId')=?
      AND json_extract(review.data,'$.actionIntent.status')='drafted'
      AND EXISTS (SELECT 1 FROM json_each(review.data,'$.actionIds') ids WHERE ids.value=action.id)
    ORDER BY review.created_at,review.id LIMIT 1) AS reviewId
    FROM records action WHERE action.owner=? AND action.kind='action'
      AND CASE WHEN json_valid(action.data) THEN
        json_extract(action.data,'$.conversationId')=? AND json_extract(action.data,'$.payload.kind')=?
        AND json_extract(action.data,?)=? COLLATE NOCASE
        AND json_extract(action.data,'$.workflowRunId') IS NULL
        AND json_extract(action.data,'$.inviteCommitment') IS NULL
        AND json_extract(action.data,'$.whatsAppMeeting') IS NULL ELSE 0 END
      AND reviewId IS NOT NULL ORDER BY action.created_at DESC,action.id DESC LIMIT 2`)
    .bind(conversationId,conversationId,owner,conversationId,kind,'$.payload.'+nameField,name).all<{id:string;reviewId:string}>();
  return result.results ?? [];
}

function referencedMessages(owner: string, conversationId: string, ids: string[], now = Date.now()) {
  const contextMessageRefs = [...new Set(ids)].map(id => ({ id, conversationId }));
  const evidence = contextMessageRefs.map(ref => ({kind:'message',id:ref.id}));
  return { contextMessageRefs, guard: combined(contextMessagesGuard(owner, contextMessageRefs),
    forgottenContextGuard(owner, evidence), sourceContextGuard(owner, evidence, now)) };
}

export async function bindDirectCompletion(
  owner: string, conversationId: string, commitmentTitle: string, target: DirectActionTarget, name: string, captureIds: string[],
) {
  const contract = directActionCompletions[target];
  const matches = await reviewedActions(owner, conversationId, target, name);
  if (matches.length !== 1) return { error: matches.length ? contract.duplicate : contract.missing };
  const {id,reviewId} = matches[0]!;
  const origin = await db().prepare(`SELECT origin.id FROM records review JOIN records origin
    ON origin.owner=review.owner AND origin.kind='message' AND origin.created_at=review.created_at-1
    WHERE review.owner=? AND review.kind='message' AND review.id=? AND json_extract(review.data,'$.conversationId')=?
    AND json_extract(origin.data,'$.conversationId')=? AND json_extract(origin.data,'$.role')='user'
    AND COALESCE(json_extract(origin.data,'$.generatedPrompt'),0)=0`)
    .bind(owner,reviewId,conversationId,conversationId).first<{id:string}>();
  const evidence = origin && await ownerActions().directCompletionEvidence(owner, conversationId, id, target);
  const savedName = evidence && Object.getOwnPropertyDescriptor(evidence.action.payload, contract.nameField)?.value;
  const unavailable = { error: `I can’t verify that ${contract.draft} for this commitment` };
  if (!evidence || typeof savedName !== 'string' || savedName.toLowerCase() !== name.toLowerCase() || !['draft','approved','executing','unknown','succeeded'].includes(evidence.action.status)
    || evidence.action.status === 'succeeded' && !evidence.verified) {
    return unavailable;
  }
  const privacyRevision = await currentPrivacyRevision(owner);
  const evidenceMessageIds = [...captureIds,reviewId,origin!.id];
  const context = referencedMessages(owner,conversationId,evidenceMessageIds);
  const plan: CompletionDirectAction = { target, actionId:id, payloadHash:evidence.hash,
    commitmentTitle, privacyRevision, evidenceMessageIds };
  const proofGuard = combined(evidence.guard,context.guard,privacyGuard(owner,privacyRevision));
  if (!await eligible(proofGuard)) return unavailable;
  return { plan, contextMessageRefs:context.contextMessageRefs, proofGuard };
}

async function currentDirectEvidence(owner:string, conversationId:string, plan:SavedCompletionDirectAction, now:number) {
  if (await currentPrivacyRevision(owner) !== plan.privacyRevision) return null;
  const evidence = await ownerActions().directCompletionEvidence(owner,conversationId,plan.actionId,plan.target,plan.payloadHash);
  if (!evidence) return null;
  const context = referencedMessages(owner,conversationId,[...plan.evidenceMessageIds,plan.instructionMessageId],now);
  const guard = combined(evidence.guard,context.guard,privacyGuard(owner,plan.privacyRevision));
  return { ...evidence, guard, contextMessageRefs:context.contextMessageRefs };
}

export async function readDirectCompletion(owner:string, conversationId:string, item:RecordItem, plan:SavedCompletionDirectAction) {
  const evidence = await currentDirectEvidence(owner,conversationId,plan,Date.now());
  if (!evidence || !await eligible(evidence.guard)) return null;
  const { action, guard:proofGuard, contextMessageRefs } = evidence;
  const contract = directActionCompletions[plan.target];
  const receipt = item.status === 'completed' && plan.state === 'verified' && evidence.verified ? action.receipt : undefined;
  const summary = receipt ? contract.verified
    : item.status === 'completed' ? 'That commitment is marked done'
    : !['active','snoozed'].includes(item.status) ? 'That commitment is closed'
    : ['cancelled','failed'].includes(action.status) ? `Still open. The ${contract.draft} stopped before I could verify it`
    : ['unknown','executing'].includes(action.status) ? `Still open. I couldn’t confirm the ${contract.service} result yet`
    : action.status === 'draft' ? `Still open. The ${contract.draft} is waiting for your approval`
    : action.status === 'approved' ? `Still open. The approved ${contract.draft} hasn’t run yet`
    : `Still open. I’ll check the ${contract.service} result before marking it done`;
  return { summary, sources:receipt ? [{title:contract.sourceLabel,url:receipt.url}] : [], proofGuard, contextMessageRefs };
}

/** The signed approval and scheduled repair both use the same readback-only settlement. */
export async function settleDirectCommitmentOutcomes(owner:string, now = Date.now(), actionId?:string) {
  const database = db();
  const result = await database.prepare(`SELECT f.id FROM records f JOIN records a ON a.owner=f.owner AND a.kind='action'
    AND a.id=CASE WHEN json_valid(f.data) THEN json_extract(f.data,'$.commitment.completionPlan.actionId') END
    WHERE f.owner=? AND f.kind='followup'
      AND CASE WHEN json_valid(f.data) THEN json_extract(f.data,'$.status') IN ('active','snoozed')
        AND json_extract(f.data,'$.commitment.completionPlan.target') IN (SELECT value FROM json_each(?))
        AND json_extract(f.data,'$.commitment.completionPlan.state')='tracking' ELSE 0 END
      AND CASE WHEN json_valid(a.data) THEN json_extract(a.data,'$.status')='succeeded' ELSE 0 END
      AND (? IS NULL OR a.id=?) ORDER BY f.updated_at,f.id LIMIT 4`)
    .bind(owner, JSON.stringify(directActionTargets), actionId??null, actionId??null).all<{id:string}>();
  for (const {id} of result.results ?? []) {
    const item = await get(owner, 'followup', id);
    const plan = item?.commitment?.completionPlan as SavedCompletionDirectAction | undefined;
    if (!item || !plan || !isDirectActionTarget(plan.target) || plan.state !== 'tracking') continue;
    const evidence = item.title === plan.commitmentTitle
      ? await currentDirectEvidence(owner,String(item.commitment.conversationId),plan,now) : null;
    const where = ` WHERE owner=? AND kind='followup' AND id=? AND updated_at=?
      AND json_extract(data,'$.status') IN ('active','snoozed') AND json_extract(data,'$.commitment.completionPlan')=json(?)`;
    const bindings = [now,owner,id,item.updatedAt,JSON.stringify(plan)];
    if (!evidence?.verified) {
      // Transient read errors throw. Definite lost provenance or a different
      // payload stays open and must not occupy every future repair batch.
      await database.prepare(`UPDATE records SET data=json_set(data,'$.commitment.completionPlan.state','unavailable'),
        updated_at=MAX(updated_at+1,?)`+where).bind(...bindings).run();
      continue;
    }
    const settled = await database.prepare(`UPDATE records SET data=json_set(data,'$.status','completed','$.completedAt',?,
      '$.commitment.completionPlan.state','verified'),updated_at=MAX(updated_at+1,?)`+where+evidence.guard.sql)
      .bind(now,...bindings,...evidence.guard.bindings).run();
    if (!settled.meta.changes) {
      // A stale snapshot can also be a concurrent receipt update. Only
      // terminal lost chat context should remove it from the retry queue.
      const refs = referencedMessages(owner,String(item.commitment.conversationId),
        [...plan.evidenceMessageIds,plan.instructionMessageId],now).guard;
      await database.prepare(`UPDATE records SET data=json_set(data,'$.commitment.completionPlan.state','unavailable'),
        updated_at=MAX(updated_at+1,?)`+where+` AND NOT (1=1${refs.sql})`).bind(...bindings,...refs.bindings).run();
    }
  }
}
