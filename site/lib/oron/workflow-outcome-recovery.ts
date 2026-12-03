import { actionHash } from './actions-store';
import type { ActionRecord } from './action-types';
import { WORKFLOW_MODULES } from './workflow-contracts';
import { lineageCurrent } from './workflow-lineage';
import { getRun, ownWorkflowResponse } from './workflow-store';

export type WorkflowReceiptScope = {
  planHash: string;
  stepId: string;
  executionId: string;
  reviewId: string;
};

/** A receipt belongs to the exact approved step of a committed, current plan. */
export function workflowReceiptIsCurrent(watch: string) {
  const data = `${watch}.data`;
  return `EXISTS (
    SELECT 1 FROM records run JOIN records review ON review.owner=run.owner AND review.kind='message'
      AND review.id=json_extract(${data},'$.workflowReceipt.reviewId')
    JOIN records origin ON origin.owner=run.owner AND origin.kind='message' AND origin.created_at=review.created_at-1
    JOIN records action ON action.owner=run.owner AND action.kind='action' AND action.id=json_extract(${data},'$.actionId')
    WHERE run.owner=${watch}.owner AND run.kind='workflow-run' AND run.id=json_extract(${data},'$.workflowRunId')
      AND CASE WHEN json_valid(run.data) AND json_valid(review.data) AND json_valid(origin.data) AND json_valid(action.data) THEN
        json_extract(run.data,'$.realWorld')=1
        AND json_extract(run.data,'$.conversationId')=json_extract(${data},'$.conversationId')
        AND json_extract(run.data,'$.privacyRevision')=json_extract(${data},'$.privacyRevision')
        AND json_extract(run.data,'$.planHash')=json_extract(${data},'$.workflowReceipt.planHash')
        AND json_extract(run.data,'$.telegramOutcomePair') IS json_extract(${data},'$.telegram')
        AND json_extract(run.data,'$.status') IN ('running','awaiting_approval','paused_unknown','succeeded')
        AND json_extract(review.data,'$.conversationId')=json_extract(${data},'$.conversationId')
        AND json_extract(review.data,'$.role')='assistant' AND json_extract(review.data,'$.workflowRunId')=run.id
        AND json_extract(review.data,'$.workflowRequestId')=json_extract(run.data,'$.requestId')
        AND json_extract(origin.data,'$.conversationId')=json_extract(${data},'$.conversationId')
        AND json_extract(origin.data,'$.role')='user' AND COALESCE(json_extract(origin.data,'$.generatedPrompt'),0)=0
        AND json_extract(action.data,'$.workflowRunId')=run.id
        AND json_extract(action.data,'$.conversationId')=json_extract(${data},'$.conversationId')
        AND json_extract(action.data,'$.executionId')=json_extract(${data},'$.workflowReceipt.executionId')
        AND json_extract(action.data,'$.approval.hash')=json_extract(${data},'$.payloadHash')
        AND EXISTS (SELECT 1 FROM json_each(run.data,'$.steps') step
          WHERE step.key=json_extract(${data},'$.workflowReceipt.stepId') AND json_extract(step.value,'$.actionId')=action.id
            AND json_extract(step.value,'$.status') IN ('awaiting_approval','paused_unknown','succeeded'))
        ELSE 0 END
  )`;
}

/** Called before enrolling or consuming a receipt. Source lineage is checked without provider reads. */
export async function workflowReceiptProof(owner: string, action: ActionRecord, expected?: WorkflowReceiptScope, stopped = false) {
  if (!action.workflowRunId || !action.conversationId || !action.executionId || !action.approval || !action.target) return null;
  if (!['executing','unknown','succeeded'].includes(action.status)
    || JSON.stringify(action.approval.target) !== JSON.stringify(action.target)) return null;
  const hash = await actionHash(action.payload);
  if (hash !== action.approval.hash) return null;
  const run = await getRun(owner, action.workflowRunId);
  if (!run?.realWorld || run.conversationId !== action.conversationId || !run.actionIds.includes(action.id)
    || (stopped ? run.status !== 'cancelled' : !['running','awaiting_approval','paused_unknown','succeeded'].includes(run.status))) return null;
  const matched = run.plan.steps.filter(step => run.steps[step.id]?.actionId === action.id
    && WORKFLOW_MODULES[step.module]?.actionKind === action.payload.kind);
  const step = matched.length === 1 ? matched[0] : null;
  if (!step || !['awaiting_approval','paused_unknown','succeeded'].includes(run.steps[step.id]!.status)) return null;
  const review = await ownWorkflowResponse(owner, run.conversationId, run.requestId);
  if (!review || review.workflowRunId !== run.id || !await lineageCurrent(owner, run)) return null;
  const scope = { planHash:run.planHash, stepId:step.id, executionId:action.executionId, reviewId:review.id };
  if (expected && (expected.planHash !== scope.planHash || expected.stepId !== scope.stepId
    || expected.executionId !== scope.executionId || expected.reviewId !== scope.reviewId)) return null;
  return { scope, hash, telegram:run.telegramOutcomePair };
}
