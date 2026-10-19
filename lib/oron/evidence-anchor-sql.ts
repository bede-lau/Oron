/**
 * SQL scope that must hold for a learned-memory evidence anchor row (alias `a`) in the
 * same statement as a write or receipt check. Raw equality of the anchor row is compared
 * separately; this adds what the row alone cannot prove:
 * - chat anchors: an owner-authored, delivered user message in a conversation that exists;
 * - source-document anchors: the parent source still exists, is ready/stale, not revoked or
 *   expired, at the anchor's parentRevision and with the same docSyncToken.
 */
export function evidenceAnchorScopeSql(a:string){
 const expiry=`json_extract(${a}_parent.data,'$.expiresAt')`;
 return `(${a}.kind<>'message' OR (json_extract(${a}.data,'$.role')='user' AND COALESCE(json_extract(${a}.data,'$.generatedPrompt'),0)<>1 AND COALESCE(json_extract(${a}.data,'$.memoryPendingDelivery'),0)<>1
   AND EXISTS (SELECT 1 FROM records ${a}_chat WHERE ${a}_chat.owner=${a}.owner AND ${a}_chat.kind='conversation' AND ${a}_chat.id=json_extract(${a}.data,'$.conversationId'))))
  AND (${a}.kind<>'source-document' OR EXISTS (SELECT 1 FROM records ${a}_parent WHERE ${a}_parent.owner=${a}.owner AND ${a}_parent.kind='source' AND ${a}_parent.id=json_extract(${a}.data,'$.sourceId')
   AND json_extract(${a}_parent.data,'$.status') IN ('ready','stale')
   AND COALESCE(json_extract(${a}_parent.data,'$.accessStatus'),'') NOT IN ('revoked','denied','disconnected','forgotten')
   AND CAST(json_extract(${a}_parent.data,'$.revision') AS REAL)=CAST(json_extract(${a}.data,'$.parentRevision') AS REAL)
   AND json_extract(${a}_parent.data,'$.docSyncToken') IS json_extract(${a}.data,'$.syncToken')
   AND (${expiry} IS NULL OR COALESCE(CASE WHEN json_type(${a}_parent.data,'$.expiresAt') IN ('integer','real') THEN ${expiry} ELSE COALESCE(CAST(strftime('%s',${expiry}) AS INTEGER)*1000,CAST(${expiry} AS REAL)) END,0)>(julianday('now')-2440587.5)*86400000)))`;
}
