import { pendingCommitmentRecovery } from '../../db/action-recovery-sql';
import { ownerActions } from './actions';
import { directActionContract, directActionTargets, isDirectActionTarget, type DirectActionTarget } from './commitment-action-contract';
import { commitmentSnapshotGuard, type CommitmentReplyPair, type CompletionDirectAction, type SavedCompletionDirectAction } from './commitment-outcome-store';
import { approvedObservationConnectionGuard, commitmentObservers } from './commitment-action-observers';
import { forgottenContextGuard } from './private-context-guard';
import { sourceContextGuard } from './source-context-guard';
import { db, get, type RecordItem } from './store';
import { contextMessagesGuard, currentPrivacyRevisionSql, type ContextMessageRef } from './turn-guard';
import { currentPrivacyRevision } from './workflow-store';

type ProofGuard = { sql: string; bindings: (string | number)[] };

const privacyGuard = (owner: string, revision: number): ProofGuard => ({
  sql: ` AND ?=${currentPrivacyRevisionSql('?')}`, bindings: [revision, owner],
});
const combined = (...guards: ProofGuard[]): ProofGuard => ({
  sql: guards.map(guard => guard.sql).join(' '), bindings: guards.flatMap(guard => guard.bindings),
});
const eligible = (guard: ProofGuard) => db().prepare('SELECT 1 AS ok WHERE 1=1'+guard.sql).bind(...guard.bindings).first();
const observationTargets = directActionTargets.filter(target => directActionContract(target).observation);
const actionEffectTargets = directActionTargets.filter(target => !directActionContract(target).observation);
const nextObservationMs = 30 * 60_000;
const batchSize = 4;

const telegramPairGuard = (owner: string, pair: CommitmentReplyPair): ProofGuard => ({
  sql: " AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.telegramChatId')=? AND json_extract(value,'$.telegramUserId')=?)",
  bindings: ['settings:' + owner, pair.chatId, pair.userId],
});

function planGuard(owner: string, item: RecordItem, plan: SavedCompletionDirectAction, statusSql: string) {
  return {
    sql: ` WHERE owner=? AND kind='followup' AND id=? AND updated_at=?
      AND json_extract(data,'$.status') IN (${statusSql}) AND json_extract(data,'$.commitment.completionPlan')=json(?)`,
    bindings: [owner,item.id,item.updatedAt,JSON.stringify(plan)],
  };
}

function authorizeObservation(owner:string, conversationId:string, item:RecordItem, evidence:ProofGuard) {
  const snapshot = commitmentSnapshotGuard(owner, conversationId, {id:item.id,updatedAt:item.updatedAt,status:String(item.status)});
  return async (connection: ProofGuard) => !!await eligible(combined(snapshot, connection, evidence));
}

async function reviewedActions(owner: string, conversationId: string, target: DirectActionTarget, name: string) {
  // Anchor to the first committed review for each action, rather than a later
  // status reply or button reissue which also happens to point at that draft.
  const { kind, name: selector } = directActionContract(target);
  const named = selector.startsWith ? "instr(json_extract(action.data,?),?)=1" : "json_extract(action.data,?)=? COLLATE NOCASE";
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
        AND ${named}
        AND json_extract(action.data,'$.workflowRunId') IS NULL
        AND json_extract(action.data,'$.inviteCommitment') IS NULL
        AND json_extract(action.data,'$.whatsAppMeeting') IS NULL ELSE 0 END
      AND reviewId IS NOT NULL ORDER BY action.created_at DESC,action.id DESC LIMIT 2`)
    .bind(conversationId,conversationId,owner,conversationId,kind,selector.path,name).all<{id:string;reviewId:string}>();
  return result.results ?? [];
}

function referencedMessages(owner:string, refs:ContextMessageRef[], now=Date.now()) {
  const contextMessageRefs=[...new Map(refs.map(ref=>[JSON.stringify([ref.id,ref.conversationId]),ref])).values()];
  const evidence = contextMessageRefs.map(ref => ({kind:'message',id:ref.id}));
  return { contextMessageRefs, guard: combined(contextMessagesGuard(owner, contextMessageRefs),
    forgottenContextGuard(owner, evidence), sourceContextGuard(owner, evidence, now)) };
}

function directMessageRefs(commitmentConversationId:string, plan:CompletionDirectAction, instruction?:ContextMessageRef):ContextMessageRef[] {
  const actionConversationId=plan.actionScope?.conversationId??commitmentConversationId;
  return [
    ...(plan.actionScope?.commitmentMessageIds??[]).map(id=>({id,conversationId:commitmentConversationId})),
    ...plan.evidenceMessageIds.map(id=>({id,conversationId:actionConversationId})),
    ...(instruction?[instruction]:[]),
  ];
}

function savedDirectMessageRefs(commitmentConversationId:string,plan:SavedCompletionDirectAction) {
  return directMessageRefs(commitmentConversationId,plan,{id:plan.instructionMessageId,
    conversationId:plan.instructionConversationId??plan.actionScope?.conversationId??commitmentConversationId});
}

export async function bindDirectCompletion(
  owner: string, conversationId: string, commitmentTitle: string, target: DirectActionTarget, name: string, captureIds: string[],
  scope: {commitmentConversationId:string; telegram?:CommitmentReplyPair},
) {
  const {commitmentConversationId,telegram}=scope;
  const contract = directActionContract(target);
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
  const savedName = evidence && contract.name.read(evidence.action);
  const unavailable = { error: `I can’t verify that ${contract.draft} for this commitment` };
  const exactName = typeof savedName === 'string' && (contract.name.startsWith
    ? savedName.startsWith(name) : savedName.toLowerCase() === name.toLowerCase());
  if (!evidence || !exactName || !['draft','approved','executing','unknown','succeeded'].includes(evidence.action.status)
    || evidence.action.status === 'succeeded' && !evidence.verified) {
    return unavailable;
  }
  const privacyRevision = await currentPrivacyRevision(owner);
  const crossChat=commitmentConversationId!==conversationId;
  const plan: CompletionDirectAction = { target, actionId:id, payloadHash:evidence.hash,
    commitmentTitle, privacyRevision, evidenceMessageIds:[...(crossChat?[]:captureIds),reviewId,origin!.id],
    ...(crossChat?{actionScope:{conversationId,commitmentMessageIds:captureIds}}:{}),
    ...(contract.observation ? { observation: { checkAfter: 0, ...(telegram ? {telegram} : {}) } }
      : telegram ? { recoveryTelegram: telegram } : {}) };
  const context = referencedMessages(owner,directMessageRefs(commitmentConversationId,plan));
  // Place the nested exact-action proof last in the conjunction to bound D1 expression depth.
  const proofGuard = combined(context.guard,privacyGuard(owner,privacyRevision),
    ...(telegram?[telegramPairGuard(owner,telegram)]:[]),evidence.guard);
  if (!await eligible(proofGuard)) return unavailable;
  // A provider write can prove its own effect, never a later reply or task completion.
  const verified = evidence.verified && !contract.observation;
  const url = verified ? (contract.receiptSource ? contract.receiptSource(evidence.action) : evidence.action.receipt?.url) : undefined;
  return { plan, contextMessageRefs:context.contextMessageRefs, proofGuard, verified,
    sources:url ? [{title:contract.sourceLabel,url}] : [] };
}

async function currentDirectEvidence(owner:string, conversationId:string, plan:SavedCompletionDirectAction, now:number) {
  if (await currentPrivacyRevision(owner) !== plan.privacyRevision) return null;
  const actionConversationId=plan.actionScope?.conversationId??conversationId;
  const evidence = await ownerActions().directCompletionEvidence(owner,actionConversationId,plan.actionId,plan.target,plan.payloadHash);
  if (!evidence) return null;
  const context = referencedMessages(owner,savedDirectMessageRefs(conversationId,plan),now);
  const review = evidence.action.commitmentTask
    ? (await import('./commitment-task')).commitmentTaskReviewGuard(owner,evidence.action) : {sql:'',bindings:[]};
  const guard = combined(context.guard,privacyGuard(owner,plan.privacyRevision),evidence.guard,review);
  return { ...evidence, guard, contextMessageRefs:context.contextMessageRefs };
}

/** Authorize background readback from the original saved instruction and reviewed action. */
export async function linkedActionRecovery(owner: string, context: { id: string; instructionId: string }, now: number, retireStale = false, purpose:'review'|'recovery'='recovery') {
  const item = await get(owner, 'followup', context.id);
  const plan = item?.commitment?.completionPlan as SavedCompletionDirectAction | undefined;
  if (!item || !plan || !isDirectActionTarget(plan.target) || plan.instructionMessageId !== context.instructionId
    || !((plan.state === 'tracking' || purpose==='review' && (plan.state === 'review' || plan.state === 'stopped') && plan.target === 'google-task-complete') && ['active', 'snoozed'].includes(item.status) || plan.state === 'verified' && item.status === 'completed')) return null;
  const evidence = item.title === plan.commitmentTitle
    ? await currentDirectEvidence(owner, String(item.commitment.conversationId), plan, now) : null;
  if (!evidence || !await eligible(evidence.guard)) {
    if (retireStale && plan.state === 'tracking') {
      const where = planGuard(owner, item, plan, "'active','snoozed'");
      await db().prepare("UPDATE records SET data=json_set(data,'$.commitment.completionPlan.state','unavailable'),updated_at=MAX(updated_at+1,?)"
        + where.sql).bind(now, ...where.bindings).run();
    }
    return null;
  }
  return { action: evidence.action, hash: evidence.hash, guard: evidence.guard, contextMessageRefs:evidence.contextMessageRefs,
    verifiedReceipt: evidence.verified, verifiedEffect: evidence.verified && !directActionContract(plan.target).observation,
    telegram: plan.recoveryTelegram ?? plan.observation?.telegram };
}

export async function readDirectCompletion(owner:string, conversationId:string, item:RecordItem, plan:SavedCompletionDirectAction) {
  const evidence = await currentDirectEvidence(owner,conversationId,plan,Date.now());
  if (!evidence || !await eligible(evidence.guard)) return null;
  const { action, guard, contextMessageRefs } = evidence;
  const contract = directActionContract(plan.target);
  const confirmed = item.status === 'completed' && plan.state === 'verified' && evidence.verified;
  const observer = contract.observation ? commitmentObservers[contract.observation] : null;
  const observedProof = confirmed && observer ? plan.observation?.proof : undefined;
  let connectionGuard = observedProof ? await approvedObservationConnectionGuard(owner, action, observedProof.connection) : null;
  if (observer && observedProof && connectionGuard && !observer.verified(observedProof)) {
    const authorize = authorizeObservation(owner, conversationId, item, guard);
    const refreshed = await observer.read(owner, action, authorize).catch(() => null);
    connectionGuard = refreshed?.id === observedProof.id && observer.verified(refreshed)
      ? await approvedObservationConnectionGuard(owner, action, refreshed.connection) : null;
  }
  const proofGuard = connectionGuard ? combined(connectionGuard,guard) : guard;
  const url = observer ? observedProof && connectionGuard ? observer.source(observedProof) : undefined
    : confirmed ? (contract.receiptSource ? contract.receiptSource(action) : action.receipt?.url) : undefined;
  const observationBlocked = observer && plan.state === 'tracking' && evidence.verified
    && !await approvedObservationConnectionGuard(owner, action);
  const summary = (observer ? !!connectionGuard : confirmed) ? contract.verified
    : item.status === 'completed' ? 'That commitment is marked done'
    : !['active','snoozed'].includes(item.status) ? 'That commitment is closed'
    : ['cancelled','failed'].includes(action.status) ? `Still open. The ${contract.draft} stopped before I could verify it`
    : ['unknown','executing'].includes(action.status) ? `Still open. I couldn’t confirm the ${contract.service} result yet`
    : action.status === 'draft' ? `Still open. The ${contract.draft} is waiting for your approval`
    : action.status === 'approved' ? `Still open. The approved ${contract.draft} hasn’t run yet`
    : plan.state === 'review' ? evidence.verified ? 'The task was added. Your commitment is still open' : 'Still open. I couldn’t verify the task'
    : observationBlocked ? 'Still open. I can’t verify this with the current Google connection'
    : contract.awaiting ?? `Still open. I’ll check the ${contract.service} result before marking it done`;
  return { summary, sources:url ? [{title:contract.sourceLabel,url}] : [], proofGuard, contextMessageRefs };
}

/** The signed approval and scheduled repair both use the same readback-only settlement. */
export async function settleDirectCommitmentOutcomes(owner:string, now = Date.now(), actionId?:string) {
  const database = db();
  // Unary + keeps the timestamp value but lets SQLite sort the sparse recovery
  // set instead of walking every follow-up in the owner/time index.
  const result = await database.prepare(`SELECT f.id FROM records f JOIN records a ON a.owner=f.owner AND a.kind='action'
    AND a.id=CASE WHEN json_valid(f.data) THEN json_extract(f.data,'$.commitment.completionPlan.actionId') END
    WHERE f.owner=? AND ${pendingCommitmentRecovery('f.kind','f.data')}
      AND CASE WHEN json_valid(f.data) THEN json_extract(f.data,'$.status') IN ('active','snoozed')
        AND json_extract(f.data,'$.commitment.completionPlan.target') IN (SELECT value FROM json_each(?))
        AND json_extract(f.data,'$.commitment.completionPlan.state')='tracking' ELSE 0 END
      AND CASE WHEN json_valid(a.data) THEN json_extract(a.data,'$.status')='succeeded' ELSE 0 END
      AND (? IS NULL OR a.id=?) ORDER BY +f.updated_at,f.id LIMIT 4`)
    .bind(owner, JSON.stringify(actionEffectTargets), actionId??null, actionId??null).all<{id:string}>();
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
      const refs = referencedMessages(owner,savedDirectMessageRefs(String(item.commitment.conversationId),plan),now).guard;
      await database.prepare(`UPDATE records SET data=json_set(data,'$.commitment.completionPlan.state','unavailable'),
        updated_at=MAX(updated_at+1,?)`+where+` AND NOT (1=1${refs.sql})`).bind(...bindings,...refs.bindings).run();
    }
  }
}

/** A bounded, read-only verification pass. Claim before going to a provider. */
export async function settleObservedCommitmentOutcomes(owner: string, now: number) {
  const database = db();
  const rows = await database.prepare(`SELECT f.id FROM records f JOIN records a ON a.owner=f.owner AND a.kind='action'
    AND a.id=CASE WHEN json_valid(f.data) THEN json_extract(f.data,'$.commitment.completionPlan.actionId') END
    WHERE f.owner=? AND f.kind='followup' AND CASE WHEN json_valid(f.data) THEN
      json_extract(f.data,'$.status') IN ('active','snoozed')
      AND json_extract(f.data,'$.commitment.completionPlan.state')='tracking'
      AND json_extract(f.data,'$.commitment.completionPlan.target') IN (SELECT value FROM json_each(?))
      AND json_extract(f.data,'$.commitment.completionPlan.observation.checkAfter')<=? ELSE 0 END
      AND CASE WHEN json_valid(a.data) THEN json_extract(a.data,'$.status')='succeeded' ELSE 0 END
    ORDER BY json_extract(f.data,'$.commitment.completionPlan.observation.checkAfter'),f.updated_at,f.id LIMIT ?`)
    .bind(owner, JSON.stringify(observationTargets), now, batchSize).all<{ id: string }>();
  await Promise.all((rows.results ?? []).map(async ({ id }) => {
    const item = await get(owner, 'followup', id);
    const plan = item?.commitment?.completionPlan as SavedCompletionDirectAction | undefined;
    if (!item || !plan || !isDirectActionTarget(plan.target) || plan.state !== 'tracking'
      || !plan.observation || plan.observation.checkAfter > now) return;
    const observation = directActionContract(plan.target).observation;
    if (!observation) return;
    const where = planGuard(owner, item, plan, "'active','snoozed'");
    const conversationId = String(item.commitment.conversationId);
    const evidence = item.title === plan.commitmentTitle ? await currentDirectEvidence(owner, conversationId, plan, now) : null;
    if (!evidence?.verified || !await eligible(evidence.guard)) {
      await database.prepare("UPDATE records SET data=json_set(data,'$.commitment.completionPlan.state','unavailable'),updated_at=MAX(updated_at+1,?)" + where.sql)
        .bind(now, ...where.bindings).run();
      return;
    }
    const claimedPlan = { ...plan, observation: { ...plan.observation, checkAfter:now + nextObservationMs } };
    const claim = await database.prepare("UPDATE records SET data=json_set(data,'$.commitment.completionPlan',json(?)),updated_at=MAX(updated_at+1,?)"
      + where.sql + evidence.guard.sql + ' RETURNING updated_at')
      .bind(JSON.stringify(claimedPlan), now, ...where.bindings, ...evidence.guard.bindings).first<{ updated_at: number }>();
    if (!claim) return;
    const claimedItem = { ...item, updatedAt:claim.updated_at };
    const current = planGuard(owner, claimedItem, claimedPlan, "'active','snoozed'");
    // Failed reads and services with no reply remain due on a later tick.
    const authorize = authorizeObservation(owner, conversationId, claimedItem, evidence.guard);
    const proof = await commitmentObservers[observation].read(owner, evidence.action, authorize).catch(() => null);
    if (!proof || !commitmentObservers[observation].verified(proof)) return;
    const connection = await approvedObservationConnectionGuard(owner, evidence.action, proof.connection);
    if (!connection) return;
    const completed = { ...claimedPlan, state:'verified', observation:{ ...claimedPlan.observation, proof } };
    await database.prepare("UPDATE records SET data=json_set(data,'$.status','completed','$.completedAt',?,'$.commitment.completionPlan',json(?)),updated_at=MAX(updated_at+1,?)"
      + current.sql + evidence.guard.sql + connection.sql)
      .bind(now, JSON.stringify(completed), now, ...current.bindings, ...evidence.guard.bindings, ...connection.bindings).run();
  }));
}

/** Claim each private notice once; an ambiguous Telegram response is never replayed. */
export async function deliverObservedCommitmentNotices(owner: string, now: number, send: (text: string, pair: CommitmentReplyPair) => Promise<void>) {
  const database = db();
  const rows = await database.prepare(`SELECT id FROM records WHERE owner=? AND kind='followup'
    AND CASE WHEN json_valid(data) THEN json_extract(data,'$.status')='completed'
      AND json_extract(data,'$.commitment.completionPlan.state')='verified'
      AND json_type(data,'$.commitment.completionPlan.observation.proof')='object'
      AND json_type(data,'$.commitment.completionPlan.observation.telegram')='object'
      AND json_extract(data,'$.commitment.completionPlan.observation.noticeClaimedAt') IS NULL ELSE 0 END
    ORDER BY updated_at,id LIMIT ?`).bind(owner, batchSize).all<{ id: string }>();
  for (const { id } of rows.results ?? []) {
    const item = await get(owner, 'followup', id);
    const plan = item?.commitment?.completionPlan as SavedCompletionDirectAction | undefined;
    const watch = plan?.observation;
    if (!item || !plan || !isDirectActionTarget(plan.target) || plan.state !== 'verified' || !watch?.proof
      || !watch.telegram || watch.noticeClaimedAt !== undefined) continue;
    const observation = directActionContract(plan.target).observation;
    if (!observation) continue;
    const where = planGuard(owner, item, plan, "'completed'");
    const evidence = item.title === plan.commitmentTitle ? await currentDirectEvidence(owner, String(item.commitment.conversationId), plan, now) : null;
    const connection = evidence?.verified && commitmentObservers[observation].verified(watch.proof)
      ? await approvedObservationConnectionGuard(owner, evidence.action, watch.proof.connection) : null;
    const pair = telegramPairGuard(owner,watch.telegram);
    const guard = evidence?.verified && connection ? combined(connection,pair,evidence.guard) : null;
    const claimNotice = (onlyIf: ProofGuard) => database.prepare(
      "UPDATE records SET data=json_set(data,'$.commitment.completionPlan.observation.noticeClaimedAt',?),updated_at=MAX(updated_at+1,?)"
      + where.sql + onlyIf.sql).bind(now, now, ...where.bindings, ...onlyIf.bindings).run();
    if (!guard || !await eligible(guard)) {
      // Disconnected, forgotten, or relinked notices must never wait for a new chat.
      await claimNotice(guard ? { sql: ` AND NOT (1=1${guard.sql})`, bindings:guard.bindings } : {sql:'',bindings:[]});
      continue;
    }
    const claim = await claimNotice(guard);
    if (claim.meta.changes) await send(commitmentObservers[observation].notice(item.title), watch.telegram).catch(() => undefined);
  }
}
