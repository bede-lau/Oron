/** Storage predicates shared by scheduler discovery and its sparse indexes. */
export const verifiedWebReceipt = (data: string) => `json_extract(${data},'$.status')='succeeded'
  AND json_extract(${data},'$.executionSurface')='web'
  AND json_extract(${data},'$.receipt.verified')=1`;
export const trackableCommitment = (data: string) => `(json_extract(${data},'$.status') IN ('active','snoozed')
  AND json_extract(${data},'$.commitment.completionPlan.state')='tracking')
  OR (json_extract(${data},'$.status')='completed' AND json_extract(${data},'$.commitment.completionPlan.state')='verified')`;

export const workflowRecoveryStarted = (data: string, created: string) => `CASE WHEN json_valid(${data}) THEN
  CASE WHEN json_extract(${data},'$.workflowRunId') IS NOT NULL AND json_type(${data},'$.executionId')='text'
    AND (json_extract(${data},'$.status') IN ('unknown','executing') OR (${verifiedWebReceipt(data)}))
  THEN COALESCE(json_extract(${data},'$.executionStartedAt'),${created}) END
END`;

export const pendingWorkflowRecovery = (kind = 'kind', data = 'data', created = 'created_at') =>
  `${kind}='action' AND (${workflowRecoveryStarted(data, created)}) IS NOT NULL`;

export const commitmentRecoveryLink = (data: string) => `CASE WHEN json_valid(${data}) THEN
  json_extract(${data},'$.commitment.completionPlan.actionId') IS NOT NULL AND (${trackableCommitment(data)}) ELSE 0 END`;

export const pendingCommitmentRecovery = (kind = 'kind', data = 'data') =>
  `${kind}='followup' AND (${commitmentRecoveryLink(data)})=1`;
