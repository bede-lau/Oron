import {HttpError} from './auth';
import {directSourceTitleKey} from './direct-source-identity';
import {isSourceEligible} from './knowledge';
import {GoogleClient, ProviderApiError, type ProviderFailureCode, type SourceDocument} from './providers';
import {googleToken} from './google';
import {get, keyGet, runtime, settings, type Data, type RecordItem} from './store';
import {normalizeSourceSelection} from './source-selection';
import type {GoogleConnectionGuard} from './conversations';

const MAX_ANCHORS = 3;
const MAX_LIVE_CONTENT = 60_000;
const LIVE_TIMEOUT_MS = 8_000;
const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

export type LiveDriveDocument = {
  id: string; sourceId: string; title: string; url: string; content: string;
  provider: 'drive'; capturedAt: string; updatedAt: string | null; partial: false;
  parentRevision: number;
};
type SourceSnapshot = {sourceId: string; revision: number; docSyncToken: string; expiresAt: string | number | null; selectionKey: string};
type SourceInput = {id: string; revision?: unknown; docSyncToken?: unknown; expiresAt?: unknown; selection?: unknown};
export type LiveDriveResult = {
  status: 'resolved' | 'missing' | 'ambiguous' | 'unavailable' | 'skipped';
  documents: LiveDriveDocument[];
};
type LiveDriveDependencies = {
  getToken?: (owner: string) => Promise<string>;
  getSettings?: (owner: string) => Promise<Data>;
  getSource?: (owner: string, id: string) => Promise<RecordItem | null>;
  keyGet?: (key: string) => Promise<string | null>;
  createClient?: (token: string) => Pick<GoogleClient, 'searchDriveByName' | 'readDrive'>;
  now?: () => number;
  clientId?: () => string | undefined;
};
const defaultClient = (token: string) => new GoogleClient(token, {timeoutMs: LIVE_TIMEOUT_MS, maxContentChars: MAX_LIVE_CONTENT});
const connectionGuards = new WeakMap<LiveDriveResult, {sources: SourceSnapshot[]; fingerprint: string; connection: GoogleConnectionGuard}>();

/** Recognizes a short, explicit Drive-name reference in a standalone question. */
export function requestedDriveName(question: string): string | null {
  if (typeof question !== 'string' || question.length > 2000 || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(question)) return null;
  const input = question.trim();
  if (!input || (input.match(/\?/g) ?? []).length !== 1 || /https?:\/\//i.test(input)) return null;
  if (/\b(?:gmail|email|inbox|notion|github|calendar|slack)\b/i.test(input)) return null;
  if (/\b(?:send|email|create|edit|delete|remove|move|share|write|update|rename|upload|download)\b/i.test(input)) return null;
  const explicit = input.match(/^From my (?:Google )?Drive file\s+(?:"([^"]{1,120})"|'([^']{1,120})'|“([^”]{1,120})”|([^,?]{1,120})),\s+[^?]*\?\s*(?:Under\s+\d+\s+words?\b[^?]*)?$/i);
  let candidate = explicit?.[1] ?? explicit?.[2] ?? explicit?.[3] ?? explicit?.[4];
  if (!candidate && /\b(?:cite|citation|source)\b.*\bDrive\s+(?:document|file)\b/i.test(input)) {
    const context = input.match(/^In\s+(.{1,100}?)['’]s\s+(?:[^?]{1,120}\b(?:pipeline|workflow|process|project|plan|document|notes?)\b),\s+[^?]*\?\s*(?:Under\s+\d+\s+words?\b[^?]*)?$/i);
    candidate = context?.[1];
  }
  if (!candidate) return null;
  candidate = candidate.normalize('NFKC').trim();
  if (!candidate || candidate.length > 100 || /[\r\n\0]/.test(candidate) || /https?:|\/\/|[<>]/i.test(candidate)) return null;
  if (/\b(?:my|drive|google|document|file|folder)\b/i.test(candidate)) return null;
  return candidate;
}

/** Resolve an explicit Drive title only inside existing selected Drive source scopes. */
export async function searchLiveDrive(owner: string, name: string, sources: RecordItem[], injected: LiveDriveDependencies = {}): Promise<LiveDriveResult> {
  if (typeof name !== 'string' || !name.trim() || name.length > 100 || /[\r\n\0]/.test(name)) return empty('skipped');
  const titleKey = directSourceTitleKey(name);
  if (!titleKey) return empty('skipped');
  const deps = dependencies(injected);
  const anchors = sources.filter(source => source.provider === 'drive' && isSourceEligible(source) && source.connectionMode !== 'sites');
  if (!anchors.length) return empty('skipped');
  if (anchors.length > 200) { diagnostic('search', 'anchor_limit'); return empty('unavailable'); }
  const initialSources = await currentSources(owner, anchors, deps);
  const availableCredentials = await deps.getSettings(owner);
  if (!availableCredentials.googleAccessToken && !availableCredentials.googleRefreshToken) return empty('skipped');
  const initialConnection = await connectionState(owner, deps);
  const token = await deps.getToken(owner);
  const client = deps.createClient(token);
  await assertSnapshot(owner, initialSources, initialConnection.fingerprint, deps);
  const scopes = new Map<string, {source: RecordItem; selection: ReturnType<typeof normalizeSourceSelection>}>();
  try {
    for (const source of anchors) {
      const selection = normalizeSourceSelection('drive', source.selection ?? {});
      const scopeKey = JSON.stringify([selection.folderId ?? null, [...(selection.mimeTypes ?? [])].sort()]);
      if (!scopes.has(scopeKey)) scopes.set(scopeKey, {source, selection});
    }
  } catch { diagnostic('search', 'invalid_scope'); return empty('unavailable'); }
  if (scopes.size > MAX_ANCHORS) { diagnostic('search', 'anchor_limit'); return empty('unavailable'); }

  const candidates = new Map<string, {document: SourceDocument; sourceId: string}>();
  await assertSnapshot(owner, initialSources, initialConnection.fingerprint, deps);
  const searches = await Promise.all([...scopes.values()].map(async ({source, selection}) => {
    try {
      return {source, result: await client.searchDriveByName(name, {folderId: selection.folderId, mimeTypes: selection.mimeTypes})};
    } catch (error) { return {source, error}; }
  }));
  for (const search of searches) {
    if ('error' in search) return providerFailure(search.error, 'search');
    const {source, result} = search;
    if (result.partial) { diagnostic('search', 'partial_listing'); return empty('unavailable'); }
    for (const document of result.documents) {
      if (!titleContainsAlias(document.title, titleKey) || typeof document.metadata.fileId !== 'string') continue;
      const id = document.metadata.fileId;
      const prior = candidates.get(id);
      if (prior && (prior.document.title !== document.title || prior.document.updatedAt !== document.updatedAt)) {
        diagnostic('search', 'conflicting_metadata'); return empty('unavailable');
      }
      if (!prior) candidates.set(id, {document, sourceId: source.id});
    }
  }
  await assertSnapshot(owner, initialSources, initialConnection.fingerprint, deps);
  if (!candidates.size) return empty('missing');
  if (candidates.size !== 1) return empty('ambiguous');
  const [fileId, match] = [...candidates.entries()][0];
  if (!match.document.updatedAt) { diagnostic('search', 'missing_modified_time'); return empty('unavailable'); }
  let read: SourceDocument;
  try { read = await client.readDrive(fileId); }
  catch (error) { return providerFailure(error, 'read'); }
  await assertSnapshot(owner, initialSources, initialConnection.fingerprint, deps);
  if (read.id !== 'drive:' + fileId || read.title !== match.document.title || !titleContainsAlias(read.title, titleKey) || !read.updatedAt || read.updatedAt !== match.document.updatedAt) {
    diagnostic('read', 'conflicting_metadata');
    throw new HttpError(409, 'The Drive document changed during lookup. Retry with current source access.');
  }
  if (read.metadata.partial === true || read.metadata.truncated === true || read.content.length > MAX_LIVE_CONTENT || read.content.includes('…[truncated]')) {
    diagnostic('read', 'body_truncated'); return empty('unavailable');
  }
  const parent = initialSources.find(source => source.sourceId === match.sourceId)!;
  const document: LiveDriveDocument = {
    id: read.id, sourceId: match.sourceId, title: read.title, url: read.url, content: read.content,
    provider: 'drive', capturedAt: new Date(deps.now()).toISOString(), updatedAt: read.updatedAt,
    partial: false, parentRevision: parent.revision,
  };
  const result: LiveDriveResult = {status: 'resolved', documents: [document]};
  connectionGuards.set(result, {sources: initialSources, fingerprint: initialConnection.fingerprint, connection: initialConnection.guard});
  return result;
}

/** Rechecks the parent snapshot, expiry, tombstone and OAuth connection before final use. */
export async function assertLiveDriveConnection(owner: string, result: LiveDriveResult, injected: LiveDriveDependencies = {}): Promise<void> {
  const snapshot = connectionGuards.get(result);
  if (result.status !== 'resolved' || !snapshot) throw new HttpError(409, 'The live Drive document is no longer available. Retry with current source access.');
  const deps = dependencies(injected);
  await assertSnapshot(owner, snapshot.sources, snapshot.fingerprint, deps);
}
/** Supplies the atomic append-time credential check without putting credentials in the result/model context. */
export function liveDriveConnectionGuard(result: LiveDriveResult): GoogleConnectionGuard | undefined {
  return connectionGuards.get(result)?.connection;
}

function empty(status: LiveDriveResult['status']): LiveDriveResult { return {status, documents: []}; }
function dependencies(injected: LiveDriveDependencies) {
  return {
    getToken: injected.getToken ?? googleToken,
    getSettings: injected.getSettings ?? settings,
    getSource: injected.getSource ?? ((owner, id) => get(owner, 'source', id)),
    keyGet: injected.keyGet ?? keyGet,
    createClient: injected.createClient ?? defaultClient,
    now: injected.now ?? Date.now,
    clientId: injected.clientId ?? (() => runtime().GOOGLE_CLIENT_ID),
  };
}
async function connectionState(owner: string, deps: ReturnType<typeof dependencies>): Promise<{fingerprint: string; guard: GoogleConnectionGuard}> {
  const current = await deps.getSettings(owner);
  const scopes = Array.isArray(current.googleScopes) ? current.googleScopes.filter((scope: unknown): scope is string => typeof scope === 'string').sort() : [];
  if (!scopes.includes(DRIVE_READONLY_SCOPE)) throw new HttpError(409, 'Reconnect Google with Drive read access before searching this document.');
  const clientId = deps.clientId() ?? current.googleClientId ?? null;
  const clientSecret = runtime().GOOGLE_CLIENT_SECRET ?? current.googleClientSecret ?? null;
  const credentialIdentity = current.googleRefreshToken
    ? ['refresh', current.googleRefreshToken]
    : ['access', current.googleAccessToken ?? null];
  const fingerprint = JSON.stringify([current.googleConnectionId ?? null, credentialIdentity, scopes, clientId, clientSecret]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fingerprint));
  const guard: GoogleConnectionGuard = current.googleRefreshToken
    ? {field: 'googleRefreshToken', value: String(current.googleRefreshToken)}
    : {field: 'googleAccessToken', value: String(current.googleAccessToken ?? '')};
  return {fingerprint: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join(''), guard};
}
async function currentSources(owner: string, sources: SourceInput[], deps: ReturnType<typeof dependencies>, compareCallerSnapshot = true): Promise<SourceSnapshot[]> {
  const snapshots: SourceSnapshot[] = [];
  for (const source of sources) {
    const current = await deps.getSource(owner, source.id);
    if (!current || !isSourceEligible(current) || current.provider !== 'drive' || current.connectionMode === 'sites' || expired(current.expiresAt, deps.now())) {
      throw new HttpError(409, 'A selected Drive source changed or expired during lookup.');
    }
    const revision = Number(current.revision);
    const docSyncToken = typeof current.docSyncToken === 'string' ? current.docSyncToken : '';
    if (!Number.isSafeInteger(revision) || revision < 1 || !docSyncToken) throw new HttpError(409, 'A selected Drive source changed during lookup.');
    if (typeof current.reference === 'string' && current.reference) {
      const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(current.reference));
      const key = 'forgotten-source-reference:' + owner + ':' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      if (await deps.keyGet(key)) throw new HttpError(409, 'A selected Drive source was forgotten during lookup.');
    }
    let selection: ReturnType<typeof normalizeSourceSelection>;
    try { selection = normalizeSourceSelection('drive', current.selection ?? {}); }
    catch { throw new HttpError(409, 'A selected Drive source changed during lookup.'); }
    const selectionKey = JSON.stringify([selection.folderId ?? null, [...(selection.mimeTypes ?? [])].sort()]);
    // The caller's loaded source determines authorization scope. If that snapshot
    // has gone stale, stop instead of widening or silently changing the query.
    if (compareCallerSnapshot) {
      if (Number(source.revision ?? 0) !== revision || (source.docSyncToken ?? '') !== docSyncToken || (source.expiresAt ?? null) !== (current.expiresAt ?? null)) {
        throw new HttpError(409, 'A selected Drive source changed during lookup.');
      }
      let loadedSelection: ReturnType<typeof normalizeSourceSelection>;
      try { loadedSelection = normalizeSourceSelection('drive', source.selection ?? {}); }
      catch { throw new HttpError(409, 'A selected Drive source changed during lookup.'); }
      const loadedSelectionKey = JSON.stringify([loadedSelection.folderId ?? null, [...(loadedSelection.mimeTypes ?? [])].sort()]);
      if (loadedSelectionKey !== selectionKey) throw new HttpError(409, 'A selected Drive source changed during lookup.');
    }
    snapshots.push({sourceId: current.id, revision, docSyncToken, expiresAt: current.expiresAt ?? null, selectionKey});
  }
  return snapshots;
}
async function assertSnapshot(owner: string, snapshots: SourceSnapshot[], fingerprint: string, deps: ReturnType<typeof dependencies>): Promise<void> {
  const fresh = await currentSources(owner, snapshots.map(snapshot => ({id: snapshot.sourceId})), deps, false);
  if (fresh.length !== snapshots.length || fresh.some((source, index) => source.sourceId !== snapshots[index].sourceId || source.revision !== snapshots[index].revision || source.docSyncToken !== snapshots[index].docSyncToken || source.expiresAt !== snapshots[index].expiresAt || source.selectionKey !== snapshots[index].selectionKey)) {
    throw new HttpError(409, 'A selected Drive source changed during lookup. Retry with current source access.');
  }
  if ((await connectionState(owner, deps)).fingerprint !== fingerprint) throw new HttpError(409, 'Google connection changed during lookup. Retry with current access.');
}
function expired(value: unknown, now: number): boolean {
  if (value === undefined || value === null || value === '') return false;
  const expiry = typeof value === 'number' ? value : typeof value === 'string' ? (Date.parse(value) || Number(value)) : NaN;
  return !Number.isFinite(expiry) || expiry <= now;
}
function titleContainsAlias(title: string, aliasKey: string): boolean {
  const titleKey = directSourceTitleKey(title);
  return (' ' + titleKey + ' ').includes(' ' + aliasKey + ' ');
}
type DiagnosticPhase = 'search' | 'read';
type DiagnosticReason = 'anchor_limit' | 'invalid_scope' | 'partial_listing' | 'conflicting_metadata' | 'missing_modified_time' | 'body_truncated' | 'provider_error';
type DiagnosticKind = 'provider_api_error' | 'type_error' | 'other';
function diagnostic(phase: DiagnosticPhase, reason: DiagnosticReason, status?: number, kind?: DiagnosticKind, code?: ProviderFailureCode) {
  console.info('[oron.live_drive]', {
    event:'unavailable',phase,reason,
    ...(typeof status === 'number' ? {status} : {}),
    ...(kind ? {kind} : {}),
    ...(code ? {code} : {}),
  });
}
function providerFailure(error: unknown, phase: DiagnosticPhase): LiveDriveResult {
  const providerError = error instanceof ProviderApiError;
  diagnostic(
    phase, 'provider_error', providerError ? error.status : 0,
    providerError ? 'provider_api_error' : error instanceof TypeError ? 'type_error' : 'other',
    providerError ? error.safeCode : undefined,
  );
  if (error instanceof ProviderApiError && [401, 403, 404].includes(error.status)) {
    throw new HttpError(409, 'Google Drive access or the selected document changed during lookup.');
  }
  return empty('unavailable');
}
