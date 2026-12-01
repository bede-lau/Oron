import { readReviewedGmailReply } from './action-providers';
import type { ActionRecord } from './action-types';
import { googleToken } from './google';
import { googleConnection } from './workflow-lineage';

type GoogleRef = NonNullable<Awaited<ReturnType<typeof googleConnection>>>['ref'];
export type ObservationProof = { id: string; connection: Pick<GoogleRef, 'field' | 'fingerprint'> };

export async function observationConnectionGuard(owner: string, ref: ObservationProof['connection']) {
  const current = await googleConnection(owner);
  if (!current || current.ref.fingerprint !== ref.fingerprint || current.ref.field !== ref.field) return null;
  return {
    sql: " AND EXISTS (SELECT 1 FROM keys WHERE key=? AND COALESCE(json_extract(value,'$.googleAccessToken'),'')<>'' AND json_extract(value,?)=?)",
    bindings: ['settings:' + owner, '$.' + ref.field, current.guard.value],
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

/** Register another provider observation without changing the commitment scheduler. */
export const commitmentObservers = { 'gmail-thread-reply': observeGmailReply };
