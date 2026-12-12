/** Exact expressions shared by the partial indexes and their storage queries. */
export const messageConversation = (data = 'data') => `(${data} ->> '$.conversationId')`;
export const workflowRequestMarker = (data = 'data') => `json_extract(${data},'$.workflowRequestId')`;
export const workflowRunMarker = (data = 'data') => `CAST(json_extract(${data},'$.workflowRunId') AS TEXT)`;

export const isWorkflowResponse = (data = 'data') =>
  `json_extract(${data},'$.role')='assistant' AND ${workflowRequestMarker(data)} IS NOT NULL`;

// The run ID is a TEXT column, so the original equality coerced numeric markers to text.
export const hasWorkflowReceipt = (data = 'data') => `json_extract(${data},'$.workflowRunId') IS NOT NULL`;
