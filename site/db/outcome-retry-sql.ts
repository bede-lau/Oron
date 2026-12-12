// A coarse filter only. Keep noncanonical rows for the original eligibility check,
// so an old unreadable row still fails discovery and never becomes a silent skip.
export const outcomeRetryCandidates = "kind='outcome-outbox' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.status')='retryable' ELSE 1 END";
