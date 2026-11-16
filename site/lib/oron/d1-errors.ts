/** D1's throttle: "DB is overloaded. Too many resources consumed within a 10 second window". Nothing else is retried on this signal. */
export function isOverloadError(error:unknown){const text=error instanceof Error?error.message:typeof error==='string'?error:'';return /(?:^|\b)(?:D1_ERROR|D1_EXEC_ERROR|SQLITE_[A-Z_]+|D1 DB)\b/i.test(text)&&/overloaded|too many resources consumed/i.test(text);}
