import type { CommitmentDocumentAdapter } from './commitment-document-contract';
import { assertOperation } from './integration-operations';
import { notionPageIdFromUrl } from './notion-page-reference';
import { NotionClient } from './providers';
import { normalizeNotionReference } from './source-selection';
import { settings, unseal } from './store';
import { sha256Hex } from './workflow-contracts';

const connectionHash = (owner: string, sealedToken: string) =>
  sha256Hex(JSON.stringify([owner, 'notion', sealedToken]));

async function client(owner: string, signal: AbortSignal, fingerprint: string) {
  assertOperation('notion.read', {kind:'read', provider:'notion'});
  const { notionToken } = await settings(owner);
  if (typeof notionToken !== 'string' || !notionToken || await connectionHash(owner, notionToken) !== fingerprint) return null;
  const token = await unseal(notionToken, owner);
  return new NotionClient(token,{signal,timeoutMs:5000,maxResponseBytes:128_000});
}

export const notionCommitmentDocument: CommitmentDocumentAdapter = {
  label: 'Notion',
  idFromLink: notionPageIdFromUrl,
  citationUrl: id => 'https://www.notion.so/' + id,
  async connection(owner) {
    const { notionToken } = await settings(owner);
    if (typeof notionToken !== 'string' || !notionToken) return null;
    return {
      fingerprint: await connectionHash(owner, notionToken),
      guard: {
        sql: " AND EXISTS (SELECT 1 FROM keys WHERE key=? AND json_extract(value,'$.notionToken')=?)",
        bindings: ['settings:' + owner, notionToken],
      },
    };
  },
  scope(source, id) {
    try {
      return normalizeNotionReference(source.pageId ?? source.reference).replace(/-/g,'').toLowerCase() === id ? id : null;
    } catch { return null; }
  },
  async read(owner, id, signal, fingerprint) {
    return await (await client(owner,signal,fingerprint))?.readNotionPageMetadata(id) ?? null;
  },
  async readBody(owner, id, _observation, signal, fingerprint) {
    return await (await client(owner,signal,fingerprint))?.readNotionCommitmentText(id) ?? null;
  },
};
