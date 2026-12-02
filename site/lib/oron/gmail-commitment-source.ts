import { redactCredentials } from './credential-guard';
import { decisionGmailGuard, type DecisionConnection } from './decision-watch-gmail';
import { googleToken } from './google';
import { assertOperation } from './integration-operations';
import { GoogleClient } from './providers';
import { sha256Hex } from './workflow-contracts';
import type { Data } from './store';
import { googleConnection } from './workflow-lineage';

export type GmailCommitmentSource = {
  id: string;
  title: string;
  witness: string;
  bodyWitness?: string;
  connection: DecisionConnection;
};

const safeId = /^[A-Za-z0-9_-]{1,200}$/;

export function directGmailMessageId(value:string) {
  try {
    const link = new URL(value.replace(/[.,!?]+$/, ''));
    if (link.origin === 'https://mail.google.com' && !link.username && !link.password && !link.search
      && /^\/mail\/u\/(?:0|me)\/$/.test(link.pathname)) {
      return /^#(?:all|inbox|sent)\/([A-Za-z0-9_-]{1,200})$/.exec(link.hash)?.[1] ?? null;
    }
  } catch { /* A malformed link is handled by the owning review. */ }
  return null;
}

export function gmailCommitmentRequest(message: string) {
  const selected = /^(?:please\s+)?(?:draft|find|extract|review|capture) (?:a |one |the |my )?(?:personal )?commitment from (?:this )?gmail(?: message)?\s*:\s*<?([^\s<>]+)>?\s*$/i.exec(message.trim());
  if (selected) return { mode:'body' as const, id:directGmailMessageId(selected[1]) };
  const typed = /^(\s*(?:please\s+)?(?:capture|track|save|log|record) (?:a |an |this |my )?(?:unfinished )?commitment\s*[:–-][\s\S]*?)(?:[.;]\s*|\n\s*)from gmail:\s*([^\s<>]+)\s*$/i.exec(message);
  return typed ? { mode:'metadata' as const, capture:typed[1].trim(), id:directGmailMessageId(typed[2]) } : null;
}

export function gmailCommitmentCitation(source: GmailCommitmentSource) {
  return { title: source.title, url: 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(source.id) };
}

export async function gmailCommitmentGuard(owner: string, source: GmailCommitmentSource) {
  return decisionGmailGuard(owner, source.connection);
}

function header(message:Data, name:string) {
  const headers:Data[]=Array.isArray(message.payload?.headers)?message.payload.headers:[];
  const found=headers.filter(entry=>typeof entry?.name==='string'&&entry.name.toLowerCase()===name);
  return found.length===1&&typeof found[0].value==='string'?found[0].value:'';
}

const directMailbox = (input:string) => /^(?:[^<>\r\n]*<([^<>\s]+)>|([^<>\s,]+))$/.exec(input.trim())?.slice(1).find(Boolean)?.toLowerCase() ?? '';

/** Verify one owner-selected message. Read its inline body only when explicitly requested or revalidating a body review. */
export async function readGmailCommitmentSource(owner: string, id: string, expected?: GmailCommitmentSource, mode:'metadata'|'body'='metadata') {
  if (!safeId.test(id)) return null;
  const connection = expected?.connection ?? (await googleConnection(owner))?.ref;
  if (!connection || !await decisionGmailGuard(owner, connection)) return null;
  const signal = AbortSignal.timeout(6500);
  try {
    const token = await googleToken(owner, signal);
    if (!await decisionGmailGuard(owner, connection)) return null;
    assertOperation('gmail.read', { kind:'read', provider:'gmail' });
    const client = new GoogleClient(token, { signal, timeoutMs:5500, maxResponseBytes:256_000 });
    const full=mode==='body'||expected?.bodyWitness ? await client.readGmailInlineMessage(id) : null;
    const message=full?.message??(await client.readGmailHeaders('messages',id,['Subject','Message-ID']))[0];
    const internalDate = Number(message.internalDate);
    if (message.id !== id || !safeId.test(message.threadId ?? '') || !Number.isSafeInteger(internalDate) || internalDate <= 0
      || !Array.isArray(message.labelIds) || message.labelIds.some((label: unknown) => ['SPAM','TRASH','DRAFT'].includes(String(label)))) return null;
    const title = redactCredentials(header(message,'subject')).replace(/[\p{Cc}\p{Cf}]/gu,' ')
      .replace(/(?:https?:\/\/|www\.)\S+/gi,'').trim().slice(0,160) || 'Gmail message';
    const witness = await sha256Hex(JSON.stringify([id,message.threadId,internalDate,message.payload?.headers ?? []]));
    const source:GmailCommitmentSource={id,title,witness,connection};
    let selectedBody:{text:string; direction:'sent'|'received'; at:number}|undefined;
    if (full) {
      if (!full.body?.trim() || !await decisionGmailGuard(owner,connection)) return null;
      const sent=message.labelIds.includes('SENT');
      if (!sent) {
        const recipient=directMailbox(header(message,'to'));
        if (!recipient || directMailbox((await client.getGmailProfile()).emailAddress)!==recipient) return null;
      }
      selectedBody={text:full.body,direction:sent?'sent':'received',at:internalDate};
      source.bodyWitness=await sha256Hex(JSON.stringify([full.body,selectedBody.direction]));
    }
    if (expected && (expected.id !== id || expected.witness !== witness || expected.title !== title
      || expected.bodyWitness !== source.bodyWitness)) return null;
    const guard = await decisionGmailGuard(owner, connection);
    return guard ? { source,guard,...(selectedBody?{selectedBody}:{}) } : null;
  } catch { return null; }
}
