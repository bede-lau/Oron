import { constantTimeEqual, HttpError } from './auth';
import { db, keyGet } from './store';
import { sha256Hex } from './workflow-contracts';

const accessKey = (owner: string) => 'vault-sync-access:' + owner;

export async function requireVaultSyncAccess(owner: string, request: Request) {
 const secret = request.headers.get('X-Oron-Vault-Token') ?? '';
 if(!/^[A-Za-z0-9_-]{43}$/.test(secret))throw new HttpError(401,'Pair this Mac with Oron to sync the vault.');
 const digest = await sha256Hex(secret);
 const registered = await keyGet(accessKey(owner));
 if(!registered || !constantTimeEqual(digest,registered))throw new HttpError(401,'Pair this Mac with Oron to sync the vault.');
 return digest;
}

export async function vaultSyncAccessStatus(owner: string) {
 const [paired,current]=await Promise.all([keyGet(accessKey(owner)),db().prepare('SELECT updated_at FROM keys WHERE key=?')
  .bind('vault-snapshot-current:'+owner).first<{updated_at:number}>()]);
 return { paired:!!paired,lastSyncAt:current?.updated_at??null };
}

export async function setVaultSyncAccess(owner: string, digest: unknown) {
 if(digest!==null&&(typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)))
  throw new HttpError(400,'Enter the pairing fingerprint printed on the Mac.');
 const database=db();
 await database.batch([
  digest===null
   ? database.prepare('DELETE FROM keys WHERE key=?').bind(accessKey(owner))
   : database.prepare('INSERT INTO keys(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at')
    .bind(accessKey(owner),digest,Date.now()),
  database.prepare('DELETE FROM keys WHERE key=?').bind('vault-snapshot-lease:'+owner),
  database.prepare("DELETE FROM records WHERE owner=? AND kind='vault-snapshot-stage'").bind(owner),
 ]);
 return {paired:digest!==null};
}
