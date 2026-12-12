// The event range remains authoritative. This prefix only narrows the index search.
export const mailEventRow = "key GLOB 'proactive-email:*:event:*'";
export const mailBucket = "substr(key,1,instr(key,':event:')+6)";
export const mailStatus = "CASE WHEN json_valid(value) THEN json_extract(value,'$.status') END";
