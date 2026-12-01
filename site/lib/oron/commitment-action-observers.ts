import { readReviewedGmailReply, readReviewedTaskCompletion } from './action-providers';
import { actionHash } from './actions-store';
import type { ActionRecord } from './action-types';
import { googleToken } from './google';
import { settings } from './store';
import { googleConnection } from './workflow-lineage';

type GoogleRef = NonNullable<Awaited<ReturnType<typeof googleConnection>>>['ref'];
export type ObservationProof = {
  id: string;
  url?: string;
  connection: Pick<GoogleRef, 'field' | 'fingerprint'> & { approvalHash?: string };
};

export async function observationConnectionGuard(owner: string, ref: ObservationProof['connection']) {
  const current = await googleConnection(owner);
  if (!current || current.ref.fingerprint !== ref.fingerprint || current.ref.field !== ref.field) return null;
  const sql = " AND EXISTS (SELECT 1 FROM keys WHERE key=? AND COALESCE(json_extract(value,'$.googleAccessToken'),'')<>'' AND json_extract(value,?)=?";
  const bindings = ['settings:' + owner, '$.' + ref.field, current.guard.value];
  if (ref.approvalHash) {
    const saved = await settings(owner);
    const field = saved.googleConnectionId ? 'googleConnectionId' : saved.googleRefreshToken ? 'googleRefreshToken' : 'googleAccessToken';
    const identity = saved[field];
    const scopes = saved.googleScopes;
    if (!identity || !Array.isArray(scopes) || await actionHash({identity, scopes}) !== ref.approvalHash) return null;
    return { sql: sql + " AND json_extract(value,?)=? AND json_extract(value,'$.googleScopes')=?)",
      bindings: [...bindings, '$.' + field, identity, JSON.stringify(scopes)] };
  }
  return {
    sql: sql + ')', bindings,
  };
}

async function observeGmailReply(owner: string, action: ActionRecord): Promise<ObservationProof | null> {
  if (action.payload.kind !== 'email' || action.receipt?.provider !== 'gmail' || !action.executionId
    || action.target?.type !== 'account' || !action.target.id) return null;
  const connection = await googleConnection(owner);
  if (!connection) return null;
  const token = await googleToken(owner);
  const current = await googleConnection(owner);
  if (!current || current.ref.field !== connection.ref.field || current.ref.fingerprint !== connection.ref.fingerprint) return null;
  const id = await readReviewedGmailReply({
    token, sentId: action.receipt.externalId, executionId: action.executionId,
    sender: action.target.id, recipient: action.payload.to,
  });
  return id ? { id, connection: { field: current.ref.field, fingerprint: current.ref.fingerprint } } : null;
}

async function observeTaskCompletion(owner: string, action: ActionRecord): Promise<ObservationProof | null> {
  if (action.payload.kind !== 'task' || action.receipt?.provider !== 'tasks' || !action.executionId
    || !action.approval?.connectionHash || action.target?.type !== 'account' || !action.target.id) return null;
  const original = await googleConnection(owner);
  if (!original) return null;
  const connection = { field: original.ref.field, fingerprint: original.ref.fingerprint, approvalHash: action.approval.connectionHash };
  if (!await observationConnectionGuard(owner, connection)) return null;
  const token = await googleToken(owner);
  if (!await observationConnectionGuard(owner, connection)) return null;
  const proof = await readReviewedTaskCompletion({
    action: action.payload, listId: action.target.id, id: action.receipt.externalId, executionId: action.executionId,
    since: action.executionStartedAt ?? action.createdAt, token,
  });
  return proof ? { ...proof, connection } : null;
}

/** Register another provider observation without changing the commitment scheduler. */
export const commitmentObservers = {
  'gmail-thread-reply': {
    read: observeGmailReply,
    source: (proof: ObservationProof) => 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(proof.id),
    notice: (title: string) => `Gmail shows a reply. I marked “${title}” done`,
  },
  'google-task-complete': {
    read: observeTaskCompletion,
    source: (proof: ObservationProof) => proof.url,
    notice: (title: string) => `Google Tasks shows it’s complete. I marked “${title}” done`,
  },
};
