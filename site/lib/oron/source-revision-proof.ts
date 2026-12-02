import type { SourceDocument } from './providers';
import { sha256Hex } from './workflow-contracts';

// Use identical bounds for the saved Gmail import and workflow proof reads.
export const GMAIL_PROOF_CONTENT_CHARS = 20_000;
export function gmailDocumentDigest(document: SourceDocument) {
  const { threadId, from, date, bodyCoverage, labels } = document.metadata;
  if (!/^gmail:[A-Za-z0-9_-]{1,200}$/.test(document.id) || !document.content
    || !threadId || document.metadata.truncated === true
    || (Array.isArray(labels) && labels.some(label => ['SPAM','TRASH','DRAFT'].includes(label)))) return undefined;
  return sha256Hex(JSON.stringify([document.id, document.title, document.url, document.content, document.updatedAt,
    threadId, from, date, bodyCoverage]));
}

/** Provenance for an exact authorized snapshot or a bounded set of indexed Gmail messages. */
export type GmailDocumentProof = { grant: string; documents: { id: string; digest: string }[] };
export type SourceRevisionRef = {
  id: string;
  revision?: string | number;
  expiresAt?: number | null;
  fence?: 'access';
  gmailProof?: GmailDocumentProof;
};

type SourceSnapshot = {
  provider?: unknown; revision?: unknown; syncedAt?: unknown; updatedAt?: unknown;
  gmailDocumentGrant?: unknown; documents?: unknown; forgetRequested?: unknown;
};

export function sourceRevisionMatches(source: SourceSnapshot, ref: SourceRevisionRef) {
  if (ref.gmailProof !== undefined) {
    const proof = ref.gmailProof;
    if (source.provider !== 'gmail' || source.forgetRequested === true || source.forgetRequested === 1 || !proof?.grant || proof.grant !== source.gmailDocumentGrant
      || !Array.isArray(proof.documents) || !proof.documents.length || !Array.isArray(source.documents)) return false;
    const current = new Map(source.documents.map(document => [document?.id, document?.metadata?.workflowEvidenceDigest]));
    return proof.documents.every(document => !!document?.id && !!document.digest && current.get(document.id) === document.digest);
  }
  return ref.revision === undefined || String(source.revision ?? source.syncedAt ?? source.updatedAt) === String(ref.revision);
}

/** Same comparison evaluated in the atomic mutation or disclosure statement. Inputs are SQL expressions owned by callers. */
export function sourceRevisionSql(source: string, ref: string, revision: string, calendarAccess = false) {
  const ordinary = `(${revision} IS NULL
    ${calendarAccess ? `OR (json_extract(${ref},'$.fence')='access' AND json_extract(${source}.data,'$.provider')='calendar')` : ''}
    OR CAST(COALESCE(json_extract(${source}.data,'$.revision'),json_extract(${source}.data,'$.syncedAt'),${source}.updated_at) AS TEXT)=CAST(${revision} AS TEXT))`;
  return `COALESCE(CASE WHEN json_type(${ref},'$.gmailProof') IS NULL THEN ${ordinary} ELSE (
    json_extract(${source}.data,'$.provider')='gmail'
    AND json_extract(${source}.data,'$.gmailDocumentGrant')=json_extract(${ref},'$.gmailProof.grant')
    AND COALESCE(json_extract(${ref},'$.gmailProof.grant'),'')<>''
    AND COALESCE(json_extract(${source}.data,'$.forgetRequested'),0)<>1
    AND EXISTS (SELECT 1 FROM keys gmail_settings WHERE gmail_settings.key='settings:'||${source}.owner
      AND COALESCE(json_extract(gmail_settings.value,'$.googleAccessToken'),'')<>''
      AND json_extract(gmail_settings.value,'$.googleConnectionId') IS json_extract(${source}.data,'$.gmailDocumentConnectionId'))
    AND json_type(${ref},'$.gmailProof.documents')='array'
    AND json_array_length(${ref},'$.gmailProof.documents')>0
    AND NOT EXISTS (
      SELECT 1 FROM json_each(${ref},'$.gmailProof.documents') expected
      WHERE NOT EXISTS (SELECT 1 FROM json_each(${source}.data,'$.documents') saved
        WHERE json_extract(saved.value,'$.id')=json_extract(expected.value,'$.id')
         AND json_extract(saved.value,'$.metadata.workflowEvidenceDigest')=json_extract(expected.value,'$.digest')
         AND COALESCE(json_extract(expected.value,'$.digest'),'')<>'' ))
  ) END,0)`;
}
