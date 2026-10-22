/**
 * Synthetic QA records are identified only by durable machine-authored
 * metadata (`syntheticQa: true`), never by words such as "test", "QA" or
 * "example" in their content. Legacy records without the flag are treated as
 * ordinary production data; they are never inferred to be synthetic or deleted.
 */
export function isSyntheticQaRecord(record:unknown):boolean{
 return !!record&&typeof record==='object'&&(record as {syntheticQa?:unknown}).syntheticQa===true;
}
export const SYNTHETIC_QA_SQL_EXCLUSION=(alias:string)=>`COALESCE(json_extract(${alias}.data,'$.syntheticQa'),0)<>1`;
