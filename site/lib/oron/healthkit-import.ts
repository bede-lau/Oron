import { HttpError } from './auth';
import { db, keyGet, seal, unseal } from './store';
import { studentHealthEnabled, studentMutationGuard, type StudentGrant } from './student-workspace';
import { readStepSnapshot, type HealthImportView } from './healthkit-snapshot';

type Stored = { enabled: boolean; revision: string | null; sealed: string | null; importedFrom?: string };
const key = (owner: string) => 'healthkit-reviewed-steps:' + owner;
const scope = (owner: string) => owner + ':healthkit-reviewed-steps';
const changed = () => new HttpError(409, 'Your Health import settings changed. Refresh and review again.');

function checkScope(owner: string, grant?: StudentGrant) {
  if (grant && (grant.scope !== owner || !studentHealthEnabled(grant.actor))) {
    throw new HttpError(404, 'Student Health import unavailable.');
  }
}

async function stored(owner: string): Promise<Stored> {
  const raw = await keyGet(key(owner));
  return raw ? JSON.parse(raw) : {enabled: false, revision: null, sealed: null};
}

async function reviewRevision(state: Stored, grant?: StudentGrant) {
  if (!grant) return state.revision;
  const input = JSON.stringify([grant.scope, grant.generation, state.revision]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function view(owner: string, state: Stored, grant?: StudentGrant): Promise<HealthImportView> {
  const snapshot = state.enabled && state.sealed ? JSON.parse(await unseal(state.sealed, scope(owner))) : null;
  return {enabled: state.enabled, revision: await reviewRevision(state, grant), snapshot};
}

export async function readHealthImport(owner: string, grant?: StudentGrant) {
  checkScope(owner, grant);
  return view(owner, await stored(owner), grant);
}

export async function updateHealthImport(owner: string, input: unknown, now = Date.now(), grant?: StudentGrant) {
  checkScope(owner, grant);
  if (!input || typeof input !== 'object' || !('operation' in input) || !('revision' in input)) {
    throw new HttpError(400, 'Choose a Health import action.');
  }
  const state = await stored(owner);
  const currentReview = await reviewRevision(state, grant);
  const retry = input.revision !== currentReview;
  if (retry && !(input.operation === 'import' && state.importedFrom && state.enabled && state.sealed &&
    await reviewRevision({...state, revision: state.importedFrom}, grant) === input.revision)) throw changed();
  const next: Stored = {enabled: state.enabled, sealed: state.sealed, revision: crypto.randomUUID()};
  switch (input.operation) {
    case 'enable': next.enabled = true; break;
    case 'disconnect': next.enabled = false; next.sealed = null; break;
    case 'delete': next.sealed = null; break;
    case 'import': {
      if (!state.enabled) throw new HttpError(409, 'Enable Apple Health imports first.');
      if (!('reviewed' in input) || input.reviewed !== true || !('snapshot' in input)) {
        throw new HttpError(400, 'Review the totals before saving them.');
      }
      let snapshot;
      try { snapshot = readStepSnapshot(input.snapshot, now); }
      catch { throw new HttpError(400, 'This file does not match the Oron Health export format.'); }
      const current = await view(owner, state, grant);
      const prior = current.snapshot;
      if (JSON.stringify(prior) === JSON.stringify(snapshot)) return current;
      if (retry) throw changed();
      if (prior && prior.generatedAt >= snapshot.generatedAt) throw new HttpError(409, 'Choose a more recent export to replace your saved totals.');
      if (state.revision) next.importedFrom = state.revision;
      next.sealed = await seal(JSON.stringify(snapshot), scope(owner));
      break;
    }
    default: throw new HttpError(400, 'Choose a Health import action.');
  }
  checkScope(owner, grant);
  const guard = studentMutationGuard(grant);
  const result = state.revision === null
    ? await db().prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) SELECT ?,?,? WHERE 1=1' + guard.sql).bind(key(owner), JSON.stringify(next), now, ...guard.bindings).run()
    : await db().prepare("UPDATE keys SET value=?, updated_at=? WHERE key=? AND json_extract(value,'$.revision')=?" + guard.sql).bind(JSON.stringify(next), now, key(owner), state.revision, ...guard.bindings).run();
  if (!result.meta.changes) throw changed();
  return view(owner, next, grant);
}
