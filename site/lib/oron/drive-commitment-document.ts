import { observationConnectionGuard } from './commitment-action-observers';
import type { CommitmentDocumentAdapter } from './commitment-document-contract';
import { googleToken } from './google';
import { assertOperation } from './integration-operations';
import { GoogleClient } from './providers';
import { normalizeSourceSelection } from './source-selection';
import { settings } from './store';
import { googleConnection } from './workflow-lineage';

const readScope = 'https://www.googleapis.com/auth/drive.readonly';
const driveId = /^[A-Za-z0-9_-]{5,200}$/;

async function connection(owner: string) {
  const config = await settings(owner);
  if (!config.googleAccessToken || !Array.isArray(config.googleScopes) || !config.googleScopes.includes(readScope)) return null;
  const current = await googleConnection(owner);
  const guard = current && await observationConnectionGuard(owner, current.ref);
  if (!current || !guard) return null;
  return {
    fingerprint: current.ref.fingerprint,
    guard: {
      sql: guard.sql + " AND EXISTS (SELECT 1 FROM keys k,json_each(k.value,'$.googleScopes') s WHERE k.key=? AND s.value=?)",
      bindings: [...guard.bindings, 'settings:' + owner, readScope],
    },
  };
}

export const driveCommitmentDocument: CommitmentDocumentAdapter = {
  label: 'Drive',
  idFromLink(link) {
    try {
      const url = new URL(link);
      if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
      const id = url.hostname === 'docs.google.com'
        ? /^\/document\/(?:u\/\d+\/)?d\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1]
        : url.hostname === 'drive.google.com'
          ? (url.pathname === '/open' && url.searchParams.getAll('id').length === 1 ? url.searchParams.get('id')
            : /^\/file\/d\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1])
          : null;
      return id && driveId.test(id) ? id : null;
    } catch { return null; }
  },
  citationUrl: id => 'https://drive.google.com/open?id=' + encodeURIComponent(id),
  connection,
  scope(source, _id, observation) {
    try {
      const {folderId, mimeTypes = []} = normalizeSourceSelection('drive', source.selection ?? {});
      if (observation && (!observation.mimeType || !mimeTypes.includes(observation.mimeType)
        || folderId && !observation.parents?.includes(folderId))) return null;
      return JSON.stringify([folderId ?? null, [...mimeTypes].sort()]);
    } catch { return null; }
  },
  async read(owner, id, signal, fingerprint) {
    const token = await googleToken(owner, signal);
    if ((await connection(owner))?.fingerprint !== fingerprint) return null;
    assertOperation('drive.read', {kind:'read', provider:'drive'});
    return new GoogleClient(token,{signal,timeoutMs:5000,maxResponseBytes:128_000}).readDriveMetadata(id);
  },
  async readBody(owner, id, observation, signal, fingerprint) {
    const token = await googleToken(owner, signal);
    if ((await connection(owner))?.fingerprint !== fingerprint) return null;
    assertOperation('drive.read', {kind:'read', provider:'drive'});
    return new GoogleClient(token,{signal,timeoutMs:5000,maxResponseBytes:8192}).readDriveCommitmentText(id,observation.mimeType);
  },
};
