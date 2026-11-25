import { HttpError } from './auth';
import { db, keyGet, seal, unseal } from './store';
import { readStepSnapshot, type HealthImportView } from './healthkit-snapshot';

type Stored = { enabled: boolean; revision: string | null; sealed: string | null };
const key = (owner: string) => 'healthkit-reviewed-steps:' + owner;
const scope = (owner: string) => owner + ':healthkit-reviewed-steps';
const changed = () => new HttpError(409, 'Your Health import settings changed. Refresh and review again.');

async function stored(owner: string): Promise<Stored> {
  const raw = await keyGet(key(owner));
  return raw ? JSON.parse(raw) : {enabled: false, revision: null, sealed: null};
}

async function view(owner: string, state: Stored): Promise<HealthImportView> {
  const snapshot = state.enabled && state.sealed ? JSON.parse(await unseal(state.sealed, scope(owner))) : null;
  return {enabled: state.enabled, revision: state.revision, snapshot};
}

export async function readHealthImport(owner: string) {
  return view(owner, await stored(owner));
}

export async function updateHealthImport(owner: string, input: unknown, now = Date.now()) {
  if (!input || typeof input !== 'object' || !('operation' in input) || !('revision' in input)) {
    throw new HttpError(400, 'Choose a Health import action.');
  }
  const state = await stored(owner);
  if (state.revision !== input.revision) throw changed();
  const next: Stored = {...state, revision: crypto.randomUUID()};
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
      const prior = (await view(owner, state)).snapshot;
      if (JSON.stringify(prior) === JSON.stringify(snapshot)) return {enabled: state.enabled, revision: state.revision, snapshot: prior};
      if (prior && prior.generatedAt >= snapshot.generatedAt) throw new HttpError(409, 'Choose a more recent export to replace your saved totals.');
      next.sealed = await seal(JSON.stringify(snapshot), scope(owner));
      break;
    }
    default: throw new HttpError(400, 'Choose a Health import action.');
  }
  const result = state.revision === null
    ? await db().prepare('INSERT OR IGNORE INTO keys(key,value,updated_at) VALUES(?,?,?)').bind(key(owner), JSON.stringify(next), now).run()
    : await db().prepare("UPDATE keys SET value=?, updated_at=? WHERE key=? AND json_extract(value,'$.revision')=?").bind(JSON.stringify(next), now, key(owner), state.revision).run();
  if (!result.meta.changes) throw changed();
  return view(owner, next);
}
