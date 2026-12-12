CREATE INDEX `records_workflow_response_request`
ON `records` (`owner`, json_extract(data,'$.workflowRequestId'), (data ->> '$.conversationId'), `created_at`, `id`)
WHERE kind='message' AND json_extract(data,'$.role')='assistant' AND json_extract(data,'$.workflowRequestId') IS NOT NULL;
--> statement-breakpoint
CREATE INDEX `records_workflow_receipt_run`
ON `records` (`owner`, CAST(json_extract(data,'$.workflowRunId') AS TEXT))
WHERE kind='message' AND json_extract(data,'$.workflowRunId') IS NOT NULL;
