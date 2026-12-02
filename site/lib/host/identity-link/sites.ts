/**
 * Binds the account link to the real Oron modules: the Sites side, and the new host's account directory. Nothing imports this yet: a route and
 * its registration belong to the host composition, and a signing key must be provisioned first
 * (docs/vercel-runtime/IDENTITY.md).
 */
import * as host from 'cloudflare:workers';
import { getChatGPTUser } from '@/app/chatgpt-auth';
import { keyGet } from '@/lib/oron/store';
import { studentMutationGuard, studentWorkspace } from '@/lib/oron/student-workspace';
import type { LegacyPorts } from './legacy-host';
import type { AccountDirectory } from './new-host';

export const sitesLegacyPorts: LegacyPorts = {
  // A composition root that supplies its own identity (lib/host/identity.ts) is not Sites and may not issue proofs.
  platformIdentity: () => !('trustedIdentityHeaders' in host),
  userId: async () => (await getChatGPTUser())?.userId ?? null,
  ownerId: () => keyGet('owner'),
  student: actor => studentWorkspace(actor),
  studentGuard: grant => studentMutationGuard(grant),
};

/** The new host reads the owner and the student grant from its own store through the same modules. */
export const storeAccountDirectory: AccountDirectory = {
  ownerId: sitesLegacyPorts.ownerId,
  student: sitesLegacyPorts.student,
  studentGuard: sitesLegacyPorts.studentGuard,
};
