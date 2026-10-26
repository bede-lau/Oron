import { env } from 'cloudflare:workers';
import { MEMORY_INDEX_BACKFILL_BATCH, backfillMemoryIndex, memoryIndexEnabled, memoryIndexFreshness, memoryIndexReadiness } from './memory-index';
import { CARD_FORMATION_BATCH, evidenceCardFreshness, formEvidenceCards, temporalCardsEnabled } from './evidence-cards';

/**
 * Internal bounded maintenance lane for the derived memory structures (Pilot A index, Pilot B cards).
 * One state row per owner in `keys`; `serviceTick` drains it in bounded resumable runs. Independent of
 * owner-authored jobs: no Telegram pairing, quiet hours, run quota or notification is involved, and
 * nothing user-visible is created. Progress is resumable through the per-structure cursors.
 */
export const MEMORY_MAINTENANCE_LIMITS = { maxBatchesPerRun: 40, budgetMs: 20_000, leaseMs: 90_000 } as const;
export type MemoryMaintenanceStatus = 'idle' | 'queued' | 'running' | 'complete' | 'blocked';
export type MemoryMaintenanceState = {
  status: MemoryMaintenanceStatus;
  queuedAt: number | null;
  leaseUntil: number | null;
  finishedAt: number | null;
  runs: number;
  progress: { indexBatches: number; indexed: number; cardBatches: number; cards: number; ms: number };
  reason?: string;
};
export type MemoryMaintenanceRun = { ran: boolean; state: MemoryMaintenanceState; batches: number; ms: number };
type Runtime = { DB?: D1Database };
const runtime = () => env as unknown as Runtime;
const database = () => runtime().DB as D1Database;
const stateKey = (owner: string) => `pilot:memory-maintenance:${owner}`;
const idle = (): MemoryMaintenanceState => ({ status: 'idle', queuedAt: null, leaseUntil: null, finishedAt: null, runs: 0, progress: { indexBatches: 0, indexed: 0, cardBatches: 0, cards: 0, ms: 0 } });

export function memoryMaintenanceEnabled(): boolean { return memoryIndexEnabled() || temporalCardsEnabled(); }

export async function memoryMaintenanceState(owner: string, db: D1Database = database()): Promise<MemoryMaintenanceState> {
  const row = await db.prepare('SELECT value FROM keys WHERE key=?').bind(stateKey(owner)).first<{ value: string }>();
  if (!row) return idle();
  try { return { ...idle(), ...(JSON.parse(row.value) as Partial<MemoryMaintenanceState>) }; } catch { return idle(); }
}
async function writeState(owner: string, state: MemoryMaintenanceState, db: D1Database, expected?: string): Promise<boolean> {
  const value = JSON.stringify(state);
  if (expected === undefined) {
    await db.prepare('INSERT INTO keys (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').bind(stateKey(owner), value, Date.now()).run();
    return true;
  }
  const result = await db.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(value, Date.now(), stateKey(owner), expected).run();
  return Number(result.meta?.changes ?? 0) > 0;
}

/** Idempotent: a queued or leased run is left alone, anything else becomes queued. */
export async function enqueueMemoryMaintenance(owner: string, db: D1Database = database()): Promise<MemoryMaintenanceState> {
  const state = await memoryMaintenanceState(owner, db);
  if (state.status === 'queued' || (state.status === 'running' && (state.leaseUntil ?? 0) > Date.now())) return state;
  const queued: MemoryMaintenanceState = { ...state, status: 'queued', queuedAt: Date.now(), leaseUntil: null };
  await writeState(owner, queued, db);
  return queued;
}

async function pending(owner: string, db: D1Database): Promise<{ index: boolean; cards: boolean; blocked?: string }> {
  let index = false;
  let blocked: string | undefined;
  if (memoryIndexEnabled()) {
    const ready = await memoryIndexReadiness(db);
    if (ready.ready) index = !(await memoryIndexFreshness(owner, db)).fresh; else blocked = ready.reason;
  }
  const cards = temporalCardsEnabled() ? !(await evidenceCardFreshness(owner, db)).fresh : false;
  return { index, cards, blocked };
}

/**
 * One bounded, resumable run. Claims the lease with a compare-and-set on the serialized state, alternates
 * index and card batches until both are complete or the batch/time budget is spent, then records
 * `complete` or re-queues itself with the progress so far. A blocked index (readiness) is recorded with
 * its reason and never populated.
 */
export async function runMemoryMaintenance(owner: string, options: { maxBatches?: number; budgetMs?: number; db?: D1Database; now?: () => number } = {}): Promise<MemoryMaintenanceRun> {
  const db = options.db ?? database();
  const now = options.now ?? Date.now;
  const maxBatches = options.maxBatches ?? MEMORY_MAINTENANCE_LIMITS.maxBatchesPerRun;
  const budgetMs = options.budgetMs ?? MEMORY_MAINTENANCE_LIMITS.budgetMs;
  const before = await memoryMaintenanceState(owner, db);
  if (!memoryMaintenanceEnabled()) return { ran: false, state: before, batches: 0, ms: 0 };
  if (before.status === 'running' && (before.leaseUntil ?? 0) > now()) return { ran: false, state: before, batches: 0, ms: 0 };
  const expected = (await db.prepare('SELECT value FROM keys WHERE key=?').bind(stateKey(owner)).first<{ value: string }>())?.value;
  const leased: MemoryMaintenanceState = { ...before, status: 'running', leaseUntil: now() + MEMORY_MAINTENANCE_LIMITS.leaseMs, runs: before.runs + 1 };
  if (expected === undefined) await writeState(owner, leased, db);
  else if (!await writeState(owner, leased, db, expected)) return { ran: false, state: before, batches: 0, ms: 0 };
  const started = now();
  const progress = { ...leased.progress };
  let batches = 0;
  let work = await pending(owner, db);
  while ((work.index || work.cards) && batches < maxBatches && now() - started < budgetMs) {
    if (work.index) {
      const step = await backfillMemoryIndex(owner, Math.max(MEMORY_INDEX_BACKFILL_BATCH, 500), db);
      progress.indexBatches++; progress.indexed += step.indexed; batches++;
      if (step.blocked) { work.blocked = step.blocked; work.index = false; }
      else if (step.complete) work.index = false;
    }
    if (work.cards && batches < maxBatches) {
      const step = await formEvidenceCards(owner, Math.max(CARD_FORMATION_BATCH, 500), db);
      progress.cardBatches++; progress.cards += step.cards; batches++;
      if (step.complete) work.cards = false;
    }
    if (!work.index && !work.cards) work = { ...(await pending(owner, db)), blocked: work.blocked };
  }
  const ms = now() - started;
  progress.ms += ms;
  const remaining = work.index || work.cards;
  const state: MemoryMaintenanceState = {
    ...leased,
    status: remaining ? 'queued' : work.blocked ? 'blocked' : 'complete',
    leaseUntil: null,
    queuedAt: remaining ? now() : leased.queuedAt,
    finishedAt: remaining ? leased.finishedAt : now(),
    progress,
    ...(work.blocked ? { reason: work.blocked } : {}),
  };
  await writeState(owner, state, db);
  return { ran: true, state, batches, ms };
}

/** Called by serviceTick: drains a queued owner, or re-claims an expired lease; otherwise reports state. */
export async function memoryMaintenanceTick(owner: string, db: D1Database = database()): Promise<MemoryMaintenanceRun> {
  const state = await memoryMaintenanceState(owner, db);
  const expired = state.status === 'running' && (state.leaseUntil ?? 0) <= Date.now();
  if (!memoryMaintenanceEnabled()) return { ran: false, state, batches: 0, ms: 0 };
  if (state.status === 'queued' || expired) return runMemoryMaintenance(owner, { db });
  return { ran: false, state, batches: 0, ms: 0 };
}
