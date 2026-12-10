import { HttpError } from './auth';
import { db, keyGet } from './store';
import { invalidateSource, referenceTombstoneKey } from './sources';
import { sha256Hex } from './workflow-contracts';

const PREFIX = 'vault:Desktop/2nd Brain/';
const STAGE = 'vault-snapshot-stage';
const MAX_NOTES = 200;
const LEASE_MS = 10 * 60_000;
const digestPattern = /^[a-f0-9]{64}$/;
const idPattern = /^[a-f0-9-]{36}$/;

type RequestBody = Record<string, unknown>;
type Inventory = { scanId: string; digest: string; count: number };
type Lease = Inventory & { expiresAt: number };
type StageNote = { id: string; reference: string; sourceId: string; title: string; content: string; digest: string; tombstone: string };

const leaseKey = (owner: string) => 'vault-snapshot-lease:' + owner;
const currentKey = (owner: string) => 'vault-snapshot-current:' + owner;
const isVault = (alias: string) => `
 ${alias}.kind='source' AND ${alias}.data->>'$.provider'='note' AND ${alias}.data->>'$.origin'='vault'
 AND substr(${alias}.data->>'$.reference',1,${PREFIX.length})='${PREFIX}'
 AND COALESCE(${alias}.data->>'$.internalOnly',0)=0`;
const stagedFor = `staged.owner=? AND staged.kind='${STAGE}' AND staged.data->>'$.scanId'=?`;

function validReference(value: unknown): value is string {
 if(typeof value!=='string'||!value.startsWith(PREFIX)||value.length>1024||/[\\:\x00-\x1f]/.test(value.slice(PREFIX.length)))return false;
 const parts=value.slice(PREFIX.length).split('/');
 return parts.every(part=>part&&!part.startsWith('.')&&part!=='Oron'&&part!=='AGENTS.md')&&parts.at(-1)!.endsWith('.md');
}

async function receipt(owner: string): Promise<Inventory|null> {
 const saved=await keyGet(currentKey(owner));
 return saved ? JSON.parse(saved) as Inventory : null;
}

async function begin(owner: string, credential: string, body: RequestBody) {
 const {digest,count}=body;
 if(typeof digest!=='string'||!digestPattern.test(digest)||typeof count!=='number'||!Number.isInteger(count)||count<0||count>MAX_NOTES)
  throw new HttpError(400,'Provide a complete bounded vault inventory.');
 const current=await receipt(owner);
 const now=Date.now();
 if(current?.digest===digest&&current.count===count){
  const verified=await db().prepare(`UPDATE keys SET updated_at=? WHERE key=? AND value->>'$.scanId'=?
   AND EXISTS(SELECT 1 FROM keys AS access WHERE access.key=? AND access.value=?)`)
   .bind(now,currentKey(owner),current.scanId,'vault-sync-access:'+owner,credential).run();
  if(verified.meta.changes)return {status:'unchanged',count};
  throw new HttpError(409,'The vault changed during the check. Run a fresh scan.');
 }
 const lease:Lease={scanId:crypto.randomUUID(),digest,count,expiresAt:now+LEASE_MS};
 const saved=await db().prepare(`
  INSERT INTO keys(key,value,updated_at) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM keys WHERE key=? AND value=?)
  ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at
  WHERE COALESCE(keys.value->>'$.expiresAt',0)<=?
 `).bind(leaseKey(owner),JSON.stringify(lease),now,'vault-sync-access:'+owner,credential,now).run();
 if(!saved.meta.changes)throw new HttpError(409,'Another vault scan is still running.');
 // At most one lease is active. Drop only past scan rows after atomically taking the lease.
 await db().prepare(`DELETE FROM records WHERE owner=? AND kind=? AND data->>'$.scanId'<>? AND created_at<=?`)
  .bind(owner,STAGE,lease.scanId,now).run();
 return {status:'staging',scanId:lease.scanId};
}

async function activeLease(owner: string, scanId: string): Promise<Lease> {
 const raw=await keyGet(leaseKey(owner));
 const lease=raw ? JSON.parse(raw) as Lease : null;
 if(!lease||lease.scanId!==scanId||lease.expiresAt<=Date.now())throw new HttpError(409,'Vault scan expired or was replaced. Run a fresh scan.');
 return lease;
}

async function stage(owner: string, scanId: string, body: RequestBody) {
 if(!Array.isArray(body.sources)||!body.sources.length||body.sources.length>20)
  throw new HttpError(400,'Stage 1 to 20 vault notes at a time.');
 const lease=await activeLease(owner,scanId);
 const notes: StageNote[]=await Promise.all(body.sources.map(async (source: RequestBody) => {
  if(!source||!validReference(source.reference)||typeof source.title!=='string'||!source.title.trim()||source.title.length>160
    ||typeof source.content!=='string'||!source.content.trim()||source.content.length>60_000)
   throw new HttpError(400,'A vault note has an invalid path, title or body.');
  const {reference,title,content}=source;
  return {id:scanId+':'+await sha256Hex(reference),reference,title,content,sourceId:crypto.randomUUID(),
   digest:await sha256Hex(JSON.stringify([title,content])),tombstone:await referenceTombstoneKey(owner,reference)};
 }));
 if(new Set(notes.map(note=>note.id)).size!==notes.length)throw new HttpError(400,'Vault paths must be unique.');
 const now=Date.now();
 await db().prepare(`
  INSERT INTO records (id,owner,kind,data,created_at,updated_at)
  SELECT value->>'$.id',?,'${STAGE}',json_set(value,'$.scanId',?),?,? FROM json_each(?)
  WHERE EXISTS(SELECT 1 FROM keys WHERE key=? AND value->>'$.scanId'=? AND value->>'$.expiresAt'>?)
  AND (SELECT count(*) FROM records staged WHERE ${stagedFor}) +
      (SELECT count(*) FROM json_each(?) incoming WHERE NOT EXISTS(SELECT 1 FROM records WHERE id=incoming.value->>'$.id'))<=?
  ON CONFLICT(id) DO NOTHING
 `).bind(owner,scanId,now,now,JSON.stringify(notes),leaseKey(owner),scanId,now,owner,scanId,
   JSON.stringify(notes.map(({id})=>({id}))),lease.count).run();
 await activeLease(owner,scanId);
 return {ok:true};
}

async function commit(owner: string, scanId: string) {
 const previous=await receipt(owner);
 if(previous?.scanId===scanId)return {status:'current',count:previous.count};
 const lease=await activeLease(owner,scanId);
 const inventory=(await db().prepare(`SELECT data->>'$.reference' AS reference,data->>'$.digest' AS digest FROM records staged WHERE ${stagedFor}`)
  .bind(owner,scanId).all<{reference:string;digest:string}>()).results;
 const manifest=inventory.map(note=>[note.reference,note.digest]).sort(([a],[b])=>a<b?-1:a>b?1:0);
 if(manifest.length!==lease.count||await sha256Hex(JSON.stringify(manifest))!==lease.digest)
  throw new HttpError(409,'The staged vault does not match the full scan.');
 const now=Date.now();
 const published:Inventory={scanId,digest:lease.digest,count:lease.count};
 const didPublish=`EXISTS(SELECT 1 FROM keys WHERE key=? AND value->>'$.scanId'=?)`;
 const existing=`SELECT found.id FROM records found WHERE found.owner=staged.owner AND ${isVault('found')}
  AND found.data->>'$.reference'=staged.data->>'$.reference' ORDER BY found.created_at,found.id LIMIT 1`;
 const [saved]=await db().batch([
  db().prepare(`INSERT INTO keys(key,value,updated_at)
   SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM keys WHERE key=? AND value->>'$.scanId'=? AND value->>'$.expiresAt'>?)
    AND (SELECT count(*) FROM records staged WHERE ${stagedFor})=?
   ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`)
   .bind(currentKey(owner),JSON.stringify(published),now,leaseKey(owner),scanId,now,owner,scanId,lease.count),
  db().prepare(`UPDATE records AS old SET data=json_set(json_remove(old.data,'$.content','$.captureKey','$.links','$.documents'),
    '$.status','revoking','$.accessStatus','revoked','$.internalOnly',1,'$.vaultSyncRetired',1,
    '$.revision',COALESCE(old.data->>'$.revision',0)+1,'$.revokedConnectionId',NULL,
    '$.error','This path is no longer in the synced vault.'),updated_at=?
   WHERE old.owner=? AND ${isVault('old')} AND COALESCE(old.data->>'$.forgetRequested',0)<>1
    AND old.data->>'$.status' NOT IN ('revoking','revoked') AND ${didPublish}
    AND NOT EXISTS(SELECT 1 FROM records staged WHERE ${stagedFor} AND (${existing})=old.id)`)
   .bind(now,owner,currentKey(owner),scanId,owner,scanId),
  db().prepare(`INSERT INTO records(id,owner,kind,data,created_at,updated_at)
   SELECT COALESCE((${existing}),staged.data->>'$.sourceId'),?,'source',
     json_object('provider','note','origin','vault','reference',staged.data->>'$.reference',
       'title',staged.data->>'$.title','content',staged.data->>'$.content',
       'vaultDigest',staged.data->>'$.digest','status','ready','accessStatus','available',
       'revision',1,'url','','syncMode','manual','syncedAt',?),?,?
   FROM records staged WHERE ${stagedFor} AND ${didPublish}
     AND NOT EXISTS(SELECT 1 FROM keys WHERE key=staged.data->>'$.tombstone')
   ON CONFLICT(id) DO UPDATE SET data=json_set(excluded.data,'$.revision',COALESCE(records.data->>'$.revision',0)+1),updated_at=excluded.updated_at
   WHERE records.owner=excluded.owner AND records.kind='source'
    AND records.data->>'$.status' IN ('ready','stale') AND COALESCE(records.data->>'$.forgetRequested',0)<>1
    AND (records.data->>'$.status'<>'ready' OR records.data->>'$.content' IS NOT excluded.data->>'$.content'
      OR records.data->>'$.title' IS NOT excluded.data->>'$.title')`)
   .bind(owner,now,now,now,owner,scanId,currentKey(owner),scanId),
  db().prepare(`DELETE FROM records AS staged WHERE ${stagedFor} AND ${didPublish}`)
   .bind(owner,scanId,currentKey(owner),scanId),
  db().prepare(`DELETE FROM keys WHERE key=? AND value->>'$.scanId'=? AND ${didPublish}`)
   .bind(leaseKey(owner),scanId,currentKey(owner),scanId),
 ]);
 if(!saved.meta.changes && (await receipt(owner))?.scanId!==scanId)
  throw new HttpError(409,'The vault snapshot changed before it could be published.');
 return {status:'current',count:lease.count};
}

async function cleanup(owner: string) {
 const database=db();
 const {results}=await database.prepare(`SELECT id FROM records WHERE owner=? AND kind='source'
  AND data->>'$.vaultSyncRetired'=1 ORDER BY id LIMIT 5`).bind(owner).all<{id:string}>();
 for(const {id} of results.slice(0,4)){
  await invalidateSource(owner,id);
  await database.prepare(`DELETE FROM records WHERE owner=? AND kind='source' AND id=?
   AND data->>'$.vaultSyncRetired'=1 AND data->>'$.status'='revoked'`).bind(owner,id).run();
 }
 return {remaining:results.length>4};
}

export async function vaultSnapshotRequest(owner: string, credential: string, operation: string, body: RequestBody) {
 if(!body||typeof body!=='object'||Array.isArray(body))throw new HttpError(400,'Provide a vault sync request.');
 if(operation==='begin')return begin(owner,credential,body);
 if(operation==='cleanup')return cleanup(owner);
 if(operation!=='stage'&&operation!=='commit'&&operation!=='abort')throw new HttpError(404,'Unknown vault sync operation.');
 const {scanId}=body;
 if(typeof scanId!=='string'||!idPattern.test(scanId))throw new HttpError(400,'Provide the current vault scan identifier.');
 if(operation==='stage')return stage(owner,scanId,body);
 if(operation==='commit')return commit(owner,scanId);
 const database=db();
 await database.batch([
  database.prepare(`DELETE FROM records WHERE owner=? AND kind=? AND data->>'$.scanId'=?`).bind(owner,STAGE,scanId),
  database.prepare(`DELETE FROM keys WHERE key=? AND value->>'$.scanId'=?`).bind(leaseKey(owner),scanId),
 ]);
 return {ok:true};
}
