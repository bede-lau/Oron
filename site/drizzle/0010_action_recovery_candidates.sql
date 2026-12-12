CREATE INDEX records_workflow_action_recovery ON records (owner, (CASE WHEN json_valid(data) THEN
  CASE WHEN json_extract(data,'$.workflowRunId') IS NOT NULL AND json_type(data,'$.executionId')='text'
    AND (json_extract(data,'$.status') IN ('unknown','executing') OR (json_extract(data,'$.status')='succeeded'
  AND json_extract(data,'$.executionSurface')='web'
  AND json_extract(data,'$.receipt.verified')=1))
  THEN COALESCE(json_extract(data,'$.executionStartedAt'),created_at) END
END))
WHERE kind='action' AND (CASE WHEN json_valid(data) THEN
  CASE WHEN json_extract(data,'$.workflowRunId') IS NOT NULL AND json_type(data,'$.executionId')='text'
    AND (json_extract(data,'$.status') IN ('unknown','executing') OR (json_extract(data,'$.status')='succeeded'
  AND json_extract(data,'$.executionSurface')='web'
  AND json_extract(data,'$.receipt.verified')=1))
  THEN COALESCE(json_extract(data,'$.executionStartedAt'),created_at) END
END) IS NOT NULL;
--> statement-breakpoint
CREATE INDEX records_commitment_action_recovery ON records (owner, (CASE WHEN json_valid(data) THEN
  json_extract(data,'$.commitment.completionPlan.actionId') IS NOT NULL AND ((json_extract(data,'$.status') IN ('active','snoozed')
  AND json_extract(data,'$.commitment.completionPlan.state')='tracking')
  OR (json_extract(data,'$.status')='completed' AND json_extract(data,'$.commitment.completionPlan.state')='verified')) ELSE 0 END))
WHERE kind='followup' AND (CASE WHEN json_valid(data) THEN
  json_extract(data,'$.commitment.completionPlan.actionId') IS NOT NULL AND ((json_extract(data,'$.status') IN ('active','snoozed')
  AND json_extract(data,'$.commitment.completionPlan.state')='tracking')
  OR (json_extract(data,'$.status')='completed' AND json_extract(data,'$.commitment.completionPlan.state')='verified')) ELSE 0 END)=1;
