/**
 * Workflow lineage checks shared by the runner adapters, chat append, and the
 * learning lifecycle (qualification revalidates every contributing run).
 */
import { db, get, settings, type RecordItem } from './store';
import { HttpError } from './auth';
import { isSourceEligible } from './knowledge';
import { filterEligibleAutoMemories } from './auto-memory';
import type { GoogleConnectionGuard } from './conversations';
import { sha256Hex, type WorkflowRun } from './workflow-contracts';
import { sourceRevisionMatches } from './source-revision-proof';
import { inheritedSourceGuard } from './inherited-source-proof';
import { wikiRevisionMatches } from './wiki-revision';
import { currentPrivacyRevision } from './workflow-store';

/** Current Google connection. The guard value stays transient; only its fingerprint is ever persisted. */
export async function googleConnection(owner: string): Promise<{ guard: GoogleConnectionGuard; ref: { provider: 'google'; field: GoogleConnectionGuard['field']; fingerprint: string } } | null> {
  const current = await settings(owner);
  const guard: GoogleConnectionGuard | null = current.googleRefreshToken ? { field: 'googleRefreshToken', value: String(current.googleRefreshToken) } : current.googleAccessToken ? { field: 'googleAccessToken', value: String(current.googleAccessToken) } : null;
  if (!guard) return null;
  return { guard, ref: { provider: 'google', field: guard.field, fingerprint: await sha256Hex(`oron-workflow-connection\u0000${owner}\u0000${guard.field}\u0000${guard.value}`) } };
}

/** The original-identity atomic guard for dependent drafts/appends, only while the connection is unchanged. */
export async function connectionGuardFor(owner: string, lineage: WorkflowRun['lineage']): Promise<GoogleConnectionGuard | undefined> {
  const used = (lineage.connections ?? []).find(item => item.provider === 'google');
  if (!used) return undefined;
  const current = await googleConnection(owner);
  if (!current || current.ref.fingerprint !== used.fingerprint || current.ref.field !== used.field) throw new HttpError(409, 'The connected Google account changed. Ask again using the current connection.');
  return current.guard;
}

/** Re-read privacy revision, conversation, fresh/recalled source revisions and expiry, messages, reviewed memories, wiki and connections. */
export async function lineageCurrent(owner: string, run: WorkflowRun) {
  if (await currentPrivacyRevision(owner) !== run.privacyRevision || !await get(owner, 'conversation', run.conversationId)) return false;
  const memoryRefs = run.lineage.memoryRevisions ?? [];
  if (memoryRefs.length) {
    const rows = await Promise.all(memoryRefs.map(ref => get(owner, 'memory', ref.id)));
    if (rows.some((row, index) => !row || row.updatedAt !== memoryRefs[index]!.updatedAt)) return false;
    if ((await filterEligibleAutoMemories(owner, rows as RecordItem[])).length !== rows.length) return false;
  }
  for (const ref of run.lineage.wikiRevisions ?? []) {
    const page = await get(owner, 'wiki-page', ref.id);
    if (!page || !wikiRevisionMatches(page, ref)) return false;
  }
  const inherited = inheritedSourceGuard(owner, run.lineage.inheritedSourceProof);
  if (inherited.sql && !await db().prepare('SELECT 1 WHERE 1=1' + inherited.sql).bind(...inherited.bindings).first()) return false;
  for (const used of run.lineage.connections ?? []) { const current = await googleConnection(owner); if (!current || current.ref.fingerprint !== used.fingerprint || current.ref.field !== used.field) return false; }
  const gmailGeneration = run.lineage.sourceRevisions.some(ref => ref.gmailProof) ? (await settings(owner)).googleConnectionId ?? null : null;
  for (const ref of run.lineage.sourceRevisions) {
    const source = await get(owner, 'source', ref.id);
    if (!source || !isSourceEligible(source) || !sourceRevisionMatches(source, ref) || (ref.gmailProof && (source.gmailDocumentConnectionId ?? null) !== gmailGeneration) || (typeof ref.expiresAt === 'number' && ref.expiresAt <= Date.now())) return false;
  }
  for (const ref of run.lineage.contextMessageRefs) {
    const message = await get(owner, 'message', ref.id);
    if (!message || message.conversationId !== ref.conversationId) return false;
  }
  return true;
}
