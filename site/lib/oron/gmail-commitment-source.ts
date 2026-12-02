import { redactCredentials } from './credential-guard';
import { decisionGmailGuard, type DecisionConnection } from './decision-watch-gmail';
import { googleToken } from './google';
import { assertOperation } from './integration-operations';
import { GoogleClient } from './providers';
import { sha256Hex } from './workflow-contracts';
import { googleConnection } from './workflow-lineage';

export type GmailCommitmentSource = {
  id: string;
  title: string;
  witness: string;
  connection: DecisionConnection;
};

const safeId = /^[A-Za-z0-9_-]{1,200}$/;

export function gmailCommitmentRequest(message: string) {
  const match = /^(\s*(?:please\s+)?(?:capture|track|save|log|record) (?:a |an |this |my )?(?:unfinished )?commitment\s*[:–-][\s\S]*?)(?:[.;]\s*|\n\s*)from gmail:\s*([^\s<>]+)\s*$/i.exec(message);
  if (!match) return null;
  let id: string | null = null;
  try {
    const link = new URL(match[2].replace(/[.,!?]+$/, ''));
    if (link.origin === 'https://mail.google.com' && !link.username && !link.password && !link.search
      && /^\/mail\/u\/(?:0|me)\/$/.test(link.pathname)) {
      id = /^#(?:all|inbox|sent)\/([A-Za-z0-9_-]{1,200})$/.exec(link.hash)?.[1] ?? null;
    }
  } catch { /* A malformed link is handled by the owning review. */ }
  return { capture: match[1].trim(), id };
}

export function gmailCommitmentCitation(source: GmailCommitmentSource) {
  return { title: source.title, url: 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(source.id) };
}

export async function gmailCommitmentGuard(owner: string, source: GmailCommitmentSource) {
  return decisionGmailGuard(owner, source.connection);
}

/** Verify the precise owner-selected message; email text never goes to a model. */
export async function readGmailCommitmentSource(owner: string, id: string, expected?: GmailCommitmentSource) {
  if (!safeId.test(id)) return null;
  const connection = expected?.connection ?? (await googleConnection(owner))?.ref;
  if (!connection || !await decisionGmailGuard(owner, connection)) return null;
  const signal = AbortSignal.timeout(6500);
  try {
    const token = await googleToken(owner, signal);
    if (!await decisionGmailGuard(owner, connection)) return null;
    assertOperation('gmail.read', { kind:'read', provider:'gmail' });
    const client = new GoogleClient(token, { signal, timeoutMs:5500, maxResponseBytes:128_000 });
    const [message] = await client.readGmailHeaders('messages',id,['Subject','Message-ID']);
    const subjects = (Array.isArray(message.payload?.headers) ? message.payload.headers : [])
      .filter((header: {name?:unknown;value?:unknown}) => typeof header.name === 'string' && header.name.toLowerCase() === 'subject');
    const rawSubject = subjects.length === 1 && typeof subjects[0].value === 'string' ? subjects[0].value : '';
    const internalDate = Number(message.internalDate);
    if (message.id !== id || !safeId.test(message.threadId ?? '') || !Number.isSafeInteger(internalDate) || internalDate <= 0
      || !Array.isArray(message.labelIds) || message.labelIds.some((label: unknown) => ['SPAM','TRASH','DRAFT'].includes(String(label)))) return null;
    const title = redactCredentials(rawSubject).replace(/[\p{Cc}\p{Cf}]/gu,' ')
      .replace(/(?:https?:\/\/|www\.)\S+/gi,'').trim().slice(0,160) || 'Gmail message';
    const witness = await sha256Hex(JSON.stringify([id,message.threadId,internalDate,message.payload?.headers ?? []]));
    if (expected && (expected.id !== id || expected.witness !== witness || expected.title !== title)) return null;
    const guard = await decisionGmailGuard(owner, connection);
    return guard ? { source:{ id,title,witness,connection },guard } : null;
  } catch { return null; }
}
