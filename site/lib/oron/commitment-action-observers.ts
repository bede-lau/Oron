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
  gmailDomainVerified?: true;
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

export async function approvedObservationConnectionGuard(owner: string, action: ActionRecord, ref?: ObservationProof['connection']) {
  const approvalHash = action.approval?.connectionHash;
  if (!approvalHash) return null;
  const connection = ref ?? (await googleConnection(owner))?.ref;
  return connection ? observationConnectionGuard(owner, { ...connection, approvalHash }) : null;
}

type ObservationAuthorization = (guard: NonNullable<Awaited<ReturnType<typeof approvedObservationConnectionGuard>>>) => Promise<boolean>;

async function approvedObservationAccess(owner: string, action: ActionRecord, authorize: ObservationAuthorization) {
  const original = await googleConnection(owner);
  if (!original) return null;
  const stillApproved = async () => {
    const connection = await approvedObservationConnectionGuard(owner, action, original.ref);
    return !!connection && await authorize(connection);
  };
  if (!await stillApproved()) return null;
  const token = await googleToken(owner);
  const { field, fingerprint } = original.ref;
  return { token, stillApproved, connection: { field, fingerprint, approvalHash: action.approval?.connectionHash } };
}

async function observeGmailReply(owner: string, action: ActionRecord, authorize: ObservationAuthorization): Promise<ObservationProof | null> {
  if (action.payload.kind !== 'email' || action.receipt?.provider !== 'gmail' || !action.executionId
    || action.target?.type !== 'account' || !action.target.id) return null;
  const access = await approvedObservationAccess(owner, action, authorize);
  if (!access) return null;
  const id = await readReviewedGmailReply({
    token: access.token, sentId: action.receipt.externalId, executionId: action.executionId,
    sender: action.target.id, recipient: action.payload.to, stillApproved: access.stillApproved,
  });
  return id ? { id, connection: access.connection, gmailDomainVerified: true } : null;
}

async function observeTaskCompletion(owner: string, action: ActionRecord, authorize: ObservationAuthorization): Promise<ObservationProof | null> {
  if (action.payload.kind !== 'task' || action.receipt?.provider !== 'tasks' || !action.executionId
    || action.target?.type !== 'account' || !action.target.id) return null;
  const access = await approvedObservationAccess(owner, action, authorize);
  if (!access || !await access.stillApproved()) return null;
  const proof = await readReviewedTaskCompletion({
    action: action.payload, listId: action.target.id, id: action.receipt.externalId, executionId: action.executionId,
    since: action.executionStartedAt ?? action.createdAt, token: access.token,
  });
  return proof ? { ...proof, connection: access.connection } : null;
}

/** Register another provider observation without changing the commitment scheduler. */
export const commitmentObservers = {
  'gmail-thread-reply': {
    read: observeGmailReply,
    verified: (proof: ObservationProof) => proof.gmailDomainVerified === true,
    source: (proof: ObservationProof) => 'https://mail.google.com/mail/u/0/#all/' + encodeURIComponent(proof.id),
    notice: (title: string) => `Gmail shows a reply. I marked “${title}” done`,
  },
  'google-task-complete': {
    read: observeTaskCompletion,
    verified: () => true,
    source: (proof: ObservationProof) => proof.url,
    notice: (title: string) => `Google Tasks shows it’s complete. I marked “${title}” done`,
  },
};
