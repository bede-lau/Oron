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

export function documentCommitmentRequest(message: string) {
  const match = /^(\s*(?:please\s+)?(?:capture|track|save|log|record) (?:a |an |this |my )?(?:unfinished )?commitment\s*[:–-][\s\S]*?)(?:[.;]\s*|\n\s*)from (notion|(?:google )?drive):\s*<?([^\s<>]+)>?\s*$/i.exec(message);
  if (!match) return null;
  const provider = providerName(match[2]);
  const id = adapters[provider].idFromLink(match[3].replace(/[.,!?]+$/, ''));
  return { capture:match[1].trim(), provider, id, label:adapters[provider].label };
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
    const observation = await adapter.read(owner,id,AbortSignal.timeout(6500),connection.fingerprint);
    if (!observation) return null;
    const anchor = choices.find(choice => adapter.scope(choice.record,id,observation) === choice.scope);
    if (!anchor || !isSourceEligible(anchor.record)) return null;
    const scope = await sha256Hex(anchor.scope);
    const title = redactCredentials(observation.title).replace(/[\p{Cc}\p{Cf}]/gu,' ')
      .replace(/(?:https?:\/\/|www\.)\S+/gi,'').trim().slice(0,160) || adapter.label + ' document';
    const witness = await sha256Hex(JSON.stringify([id,title,observation.version]));
    if (expected && (expected.witness !== witness || expected.scope !== scope || expected.title !== title)) return null;
    const current = await adapter.connection(owner);
    if (!current || current.fingerprint !== connection.fingerprint) return null;
    const {row} = anchor;
    const expiry = anchor.record.expiresAt;
    const expiresAt = expiry ? (typeof expiry === 'number' ? expiry : Date.parse(String(expiry))) : 0;
    const source: CommitmentDocumentSource = {provider,id,title,witness,connection:current.fingerprint,anchor:row.id,scope};
    const guard = {
      sql: current.guard.sql + ` AND EXISTS (SELECT 1 FROM records WHERE owner=? AND kind='source' AND id=? AND updated_at=?
        AND ${scopeProjection}=? AND (?=0 OR ? > unixepoch('subsec')*1000))`,
      bindings: [...current.guard.bindings,owner,row.id,row.updated_at,row.snapshot,expiresAt,expiresAt],
    };
    return {source,guard};
  } catch { return null; }
}
