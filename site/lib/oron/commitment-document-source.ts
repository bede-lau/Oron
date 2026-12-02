import type { CommitmentDocumentAdapter, CommitmentDocumentProvider, CommitmentDocumentSource } from './commitment-document-contract';
import { redactCredentials } from './credential-guard';
import { driveCommitmentDocument } from './drive-commitment-document';
import { isSourceEligible } from './knowledge';
import { notionCommitmentDocument } from './notion-commitment-document';
import { db, type RecordItem } from './store';
import { sha256Hex } from './workflow-contracts';

const adapters: Record<CommitmentDocumentProvider, CommitmentDocumentAdapter> = {
  notion: notionCommitmentDocument,
  drive: driveCommitmentDocument,
};
const providerName = (value: string): CommitmentDocumentProvider => value.toLowerCase() === 'notion' ? 'notion' : 'drive';

export function directCommitmentDocumentId(provider:CommitmentDocumentProvider,link:string):string|null {
  return adapters[provider].idFromLink(link);
}

export function documentCommitmentRequest(message: string) {
  const body = /^(?:please\s+)?draft (?:a |my )?commitment from (?:this )?(notion|(?:google )?drive)(?: (?:page|file|document))?\s*:\s*<?([^\s<>]+)>?\s*$/i.exec(message.trim());
  if (body) {
    const provider = providerName(body[1]);
    const adapter = adapters[provider];
    return { mode:'body' as const, provider, id:directCommitmentDocumentId(provider,body[2].replace(/[.,!?]+$/, '')), label:adapter.label };
  }
  const match = /^(\s*(?:please\s+)?(?:capture|track|save|log|record) (?:a |an |this |my )?(?:unfinished )?commitment\s*[:–-][\s\S]*?)(?:[.;]\s*|\n\s*)from (notion|(?:google )?drive):\s*<?([^\s<>]+)>?\s*$/i.exec(message);
  if (!match) return null;
  const provider = providerName(match[2]);
  const id = directCommitmentDocumentId(provider,match[3].replace(/[.,!?]+$/, ''));
  return { mode:'typed' as const, capture:match[1].trim(), provider, id, label:adapters[provider].label };
}

export function commitmentDocumentCitation(source: CommitmentDocumentSource) {
  return {title:source.title, url:adapters[source.provider].citationUrl(source.id)};
}

export function commitmentDocumentLabel(provider: CommitmentDocumentProvider) {
  return adapters[provider].label;
}

// The exact authorization fields cross D1. Captured page bodies and imported
// file data do not enter document commitment discovery or its atomic guard.
const scopeKeys = ['provider','status','accessStatus','expiresAt','connectionMode','internalOnly','selection','pageId','reference'];
const scopeProjection = 'json_object(' + scopeKeys.map(key => `'${key}',json_extract(data,'$.${key}')`).join(',') + ')';
type ScopeRow = {id: string; snapshot: string; created_at: number; updated_at: number};

export async function readCommitmentDocument(
  owner: string, provider: CommitmentDocumentProvider, id: string, expected?: CommitmentDocumentSource,
  mode: 'metadata' | 'body' = 'metadata',
) {
  const adapter = adapters[provider];
  if (!adapter) return null;
  try {
    const connection = await adapter.connection(owner);
    if (!connection || expected && (expected.id !== id || expected.provider !== provider
      || expected.connection !== connection.fingerprint)) return null;
    const {results = []} = await db().prepare(`SELECT id,${scopeProjection} AS snapshot,created_at,updated_at FROM records
      WHERE owner=? AND kind='source' AND json_extract(data,'$.provider')=?
        AND COALESCE(json_extract(data,'$.internalOnly'),0)<>1
        AND COALESCE(json_extract(data,'$.connectionMode'),'')<>'sites'
        AND (? IS NULL OR id=?)
      ORDER BY updated_at DESC,id LIMIT 200`).bind(owner,provider,expected?.anchor ?? null,expected?.anchor ?? null).all<ScopeRow>();
    const choices = results.flatMap(row => {
      const record: RecordItem = {...JSON.parse(row.snapshot),id:row.id,createdAt:row.created_at,updatedAt:row.updated_at};
      const scope = isSourceEligible(record) && adapter.scope(record,id);
      return scope ? [{row,record,scope}] : [];
    });
    if (!choices.length) return null;
    const signal = AbortSignal.timeout(6500);
    const observation = await adapter.read(owner,id,signal,connection.fingerprint);
    if (!observation) return null;
    const anchor = choices.find(choice => adapter.scope(choice.record,id,observation) === choice.scope);
    if (!anchor || !isSourceEligible(anchor.record)) return null;
    const scope = await sha256Hex(anchor.scope);
    const title = redactCredentials(observation.title).replace(/[\p{Cc}\p{Cf}]/gu,' ')
      .replace(/(?:https?:\/\/|www\.)\S+/gi,'').trim().slice(0,160) || adapter.label + ' document';
    const witness = await sha256Hex(JSON.stringify([id,title,observation.version]));
    if (expected && (expected.witness !== witness || expected.scope !== scope || expected.title !== title)) return null;
    const {row} = anchor;
    const expiry = anchor.record.expiresAt;
    const expiresAt = expiry ? (typeof expiry === 'number' ? expiry : Date.parse(String(expiry))) : 0;
    const guard = {
      sql: connection.guard.sql + ` AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='source' AND id=? AND updated_at=?
        AND ${scopeProjection}=? AND (?=0 OR ? > unixepoch('subsec')*1000))`,
      bindings: [...connection.guard.bindings,owner,row.id,row.updated_at,row.snapshot,expiresAt,expiresAt],
    };
    const currentScope = () => db().prepare('SELECT 1 WHERE 1=1'+guard.sql).bind(...guard.bindings).first();
    let body: string | undefined;
    let bodyWitness: string | undefined;
    if (mode === 'body' || expected?.bodyWitness) {
      if (!await currentScope()) return null;
      const text = await adapter.readBody(owner,id,observation,signal,connection.fingerprint);
      if (!text?.trim() || new TextEncoder().encode(text).length > 6000) return null;
      const after = await adapter.read(owner,id,signal,connection.fingerprint);
      if (!after || after.version !== observation.version || after.title !== observation.title || after.mimeType !== observation.mimeType
        || adapter.scope(anchor.record,id,after) !== anchor.scope) return null;
      bodyWitness = await sha256Hex(text);
      if (expected && expected.bodyWitness !== bodyWitness) return null;
      if (!await currentScope()) return null;
      if (mode === 'body') body = text;
    }
    const current = await adapter.connection(owner);
    if (!current || current.fingerprint !== connection.fingerprint) return null;
    const source: CommitmentDocumentSource = {provider,id,title,witness,connection:current.fingerprint,anchor:row.id,scope,...(bodyWitness?{bodyWitness}:{})};
    return {source,guard,body};
  } catch { return null; }
}
