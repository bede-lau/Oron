import {db} from './store';

type SqlPredicate={sql:string;bindings:(string|null)[]};

/** The existing student extraction and Gmail suggestion allowance is eight per quarter hour. */
export async function claimStudentModelSlot(key:string,now:number,...guards:SqlPredicate[]){
 const slot=Math.floor(now/900_000);
 const result=await db().prepare(`INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1${guards.map(guard=>guard.sql).join('')}
  ON CONFLICT(key) DO UPDATE SET value=CASE WHEN json_extract(value,'$.slot')=? THEN json_set(value,'$.count',json_extract(value,'$.count')+1) ELSE excluded.value END,updated_at=excluded.updated_at
  WHERE json_extract(value,'$.slot')<>? OR json_extract(value,'$.count')<8`).bind(key,JSON.stringify({slot,count:1}),now,...guards.flatMap(guard=>guard.bindings),slot,slot).run();
 return Boolean(result.meta.changes);
}
