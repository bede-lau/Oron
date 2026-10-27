import { env } from 'cloudflare:workers';
import { MEMORY_INDEX_BACKFILL_BATCH, backfillMemoryIndex, memoryDirtyKey, memoryIndexEnabled, memoryIndexFreshness, memoryIndexReadiness, memoryIndexReconcilePending, reconcileMemoryIndex } from './memory-index';
import { CARD_FORMATION_BATCH, evidenceCardFreshness, evidenceCardReadiness, evidenceCardReconcilePending, formEvidenceCards, reconcileEvidenceCards, temporalCardsEnabled } from './evidence-cards';

/**
 * Internal bounded maintenance lane for the derived memory structures (Pilot A index, Pilot B cards).
 * One state row per owner in `keys`; `serviceTick` drains it in bounded resumable runs. Independent of
 * owner-authored jobs: no Telegram pairing, quiet hours, run quota or notification is involved, and
 * nothing user-visible is created.
 *
 * Concurrency: one authoritative read, then an atomic claim (UPDATE ... WHERE value = the bytes read) that
 * installs a unique lease token; every progress/completion write is a compare-and-set on that token, so a
 * worker whose lease was taken over after expiry loses its final write instead of overwriting the new owner.
 * Enqueue never clobbers a live claim.
 */
export const MEMORY_MAINTENANCE_LIMITS = { maxBatchesPerRun: 40, budgetMs: 20_000, leaseMs: 90_000 } as const;
export type MemoryMaintenanceStatus = 'idle' | 'queued' | 'running' | 'complete' | 'blocked';
export type MemoryMaintenanceState = {
  status: MemoryMaintenanceStatus;
  queuedAt: number | null;
  lease: { token: string; until: number } | null;
  finishedAt: number | null;
  runs: number;
  progress: { indexBatches: number; indexed: number; reconciled: number; cardBatches: number; cards: number; ms: number };
  reason?: string;
};
export type MemoryMaintenanceRun = { ran: boolean; lost?: boolean; state: MemoryMaintenanceState; batches: number; ms: number };
type Runtime = { DB?: D1Database };
const runtime = () => env as unknown as Runtime;
const database = () => runtime().DB as D1Database;
const stateKey = (owner: string) => `pilot:memory-maintenance:${owner}`;
const idle = (): MemoryMaintenanceState => ({ status: 'idle', queuedAt: null, lease: null, finishedAt: null, runs: 0, progress: { indexBatches: 0, indexed: 0, reconciled: 0, cardBatches: 0, cards: 0, ms: 0 } });
const parse = (value: string | undefined | null): MemoryMaintenanceState => { if (!value) return idle(); try { return { ...idle(), ...(JSON.parse(value) as Partial<MemoryMaintenanceState>) }; } catch { return idle(); } };
const live = (state: MemoryMaintenanceState, now: number) => state.status === 'running' && !!state.lease && state.lease.until > now;

export function memoryMaintenanceEnabled(): boolean { return memoryIndexEnabled() || temporalCardsEnabled(); }

async function readRaw(owner: string, db: D1Database): Promise<string | null> {
  return (await db.prepare('SELECT value FROM keys WHERE key=?').bind(stateKey(owner)).first<{ value: string }>())?.value ?? null;
}
export async function memoryMaintenanceState(owner: string, db: D1Database = database()): Promise<MemoryMaintenanceState> { return parse(await readRaw(owner, db)); }

/** Atomic replace of the exact bytes read (or insert when absent); false when another writer got there first. */
async function casWrite(owner: string, next: MemoryMaintenanceState, expectedRaw: string | null, db: D1Database): Promise<boolean> {
  const value = JSON.stringify(next);
  if (expectedRaw === null) {
    const inserted = await db.prepare('INSERT OR IGNORE INTO keys (key,value,updated_at) VALUES (?,?,?)').bind(stateKey(owner), value, Date.now()).run();
    return Number(inserted.meta?.changes ?? 0) > 0;
  }
  const updated = await db.prepare('UPDATE keys SET value=?,updated_at=? WHERE key=? AND value=?').bind(value, Date.now(), stateKey(owner), expectedRaw).run();
  return Number(updated.meta?.changes ?? 0) > 0;
}
/** Write guarded by the lease token: a worker that lost its lease cannot overwrite the new owner's state. */
async function tokenWrite(owner: string, next: MemoryMaintenanceState, token: string, db: D1Database): Promise<boolean> {
  const updated = await db.prepare("UPDATE keys SET value=?,updated_at=? WHERE key=? AND json_extract(value,'$.lease.token')=?").bind(JSON.stringify(next), Date.now(), stateKey(owner), token).run();
  return Number(updated.meta?.changes ?? 0) > 0;
}

/** Idempotent and never clobbers a live claim: queued or leased states are left alone. */
export async function enqueueMemoryMaintenance(owner: string, db: D1Database = database(), now = Date.now()): Promise<MemoryMaintenanceState> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const raw = await readRaw(owner, db);
    const state = parse(raw);
    if (state.status === 'queued' || live(state, now)) return state;
    const queued: MemoryMaintenanceState = { ...state, status: 'queued', queuedAt: now, lease: null };
    if (await casWrite(owner, queued, raw, db)) return queued;
  }
  return memoryMaintenanceState(owner, db);
}

async function pending(owner: string, db: D1Database): Promise<{ index: boolean; reconcile: boolean; cards: boolean; cardsReconcile: boolean; blocked?: string }> {
  let index = false, reconcile = false, cardsReconcile = false, blocked: string | undefined;
  if (memoryIndexEnabled()) {
    const ready = await memoryIndexReadiness(db);
    if (ready.ready) { index = !(await memoryIndexFreshness(owner, db)).fresh; reconcile = !index && await memoryIndexReconcilePending(owner, db); } else blocked = ready.reason;
  }
  let cards = false;
  if (temporalCardsEnabled()) {
    const ready = await evidenceCardReadiness(db);
    if (ready.ready) { cards = !(await evidenceCardFreshness(owner, db)).fresh; cardsReconcile = !cards && await evidenceCardReconcilePending(owner, db); } else blocked = blocked ?? ready.reason;
  }
  return { index, reconcile, cards, cardsReconcile, blocked };
}

/**
 * One bounded, resumable run. Claims the lease atomically, alternates index/reconcile and card batches until
 * both are complete or the batch/time budget is spent, then records `complete` (or `blocked` with the
 * readiness reason) or re-queues itself with the progress so far. All writes are token-guarded.
 */
export async function runMemoryMaintenance(owner: string, options: { maxBatches?: number; budgetMs?: number; db?: D1Database; now?: () => number } = {}): Promise<MemoryMaintenanceRun> {
  const db = options.db ?? database();
  const now = options.now ?? Date.now;
  const maxBatches = options.maxBatches ?? MEMORY_MAINTENANCE_LIMITS.maxBatchesPerRun;
  const budgetMs = options.budgetMs ?? MEMORY_MAINTENANCE_LIMITS.budgetMs;
  const raw = await readRaw(owner, db);
  const before = parse(raw);
  if (!memoryMaintenanceEnabled() || live(before, now())) return { ran: false, state: before, batches: 0, ms: 0 };
  const token = crypto.randomUUID();
  const leased: MemoryMaintenanceState = { ...before, status: 'running', lease: { token, until: now() + MEMORY_MAINTENANCE_LIMITS.leaseMs }, runs: before.runs + 1 };
  if (!await casWrite(owner, leased, raw, db)) return { ran: false, state: await memoryMaintenanceState(owner, db), batches: 0, ms: 0 };
  // Consume the trigger-set dirty flag before scanning: a write during this run sets it again for the next tick.
  await db.prepare('DELETE FROM keys WHERE key=?').bind(memoryDirtyKey(owner)).run();
  const started = now();
  const progress = { ...leased.progress };
  let batches = 0;
  let work = await pending(owner, db);
  while ((work.index || work.reconcile || work.cards || work.cardsReconcile) && batches < maxBatches && now() - started < budgetMs) {
    if (work.index || work.reconcile) {
      const step = work.index ? await backfillMemoryIndex(owner, Math.max(MEMORY_INDEX_BACKFILL_BATCH, 500), db) : await reconcileMemoryIndex(owner, 500, db);
      progress.indexBatches++; batches++;
      if (work.index) progress.indexed += step.indexed; else progress.reconciled += step.indexed;
      if (step.blocked) { work.blocked = step.blocked; work.index = false; work.reconcile = false; }
      else if (step.complete) { if (work.index) work.index = false; else work.reconcile = false; }
    }
    if ((work.cards || work.cardsReconcile) && batches < maxBatches) {
      const step = work.cards ? await formEvidenceCards(owner, Math.max(CARD_FORMATION_BATCH, 500), db) : await reconcileEvidenceCards(owner, 500, db);
      progress.cardBatches++; progress.cards += step.cards; batches++;
      const blockedCards = (step as { blocked?: string }).blocked;
      if (blockedCards) { work.blocked = blockedCards; work.cards = false; work.cardsReconcile = false; }
      else if (step.complete) { if (work.cards) work.cards = false; else work.cardsReconcile = false; }
    }
    if (!work.index && !work.reconcile && !work.cards && !work.cardsReconcile) work = { ...(await pending(owner, db)), blocked: work.blocked };
  }
  const ms = now() - started;
  progress.ms += ms;
  const remaining = work.index || work.reconcile || work.cards || work.cardsReconcile;
  const final: MemoryMaintenanceState = { ...leased, status: remaining ? 'queued' : work.blocked ? 'blocked' : 'complete', lease: null, queuedAt: remaining ? now() : leased.queuedAt, finishedAt: remaining ? leased.finishedAt : now(), progress, ...(work.blocked ? { reason: work.blocked } : {}) };
  const written = await tokenWrite(owner, final, token, db);
  if (!written) return { ran: true, lost: true, state: await memoryMaintenanceState(owner, db), batches, ms };
  return { ran: true, state: final, batches, ms };
}

/** Called by serviceTick: drains a queued owner, or re-claims an expired lease; otherwise reports state. */
export async function memoryMaintenanceTick(owner: string, db: D1Database = database()): Promise<MemoryMaintenanceRun> {
  const state = await memoryMaintenanceState(owner, db);
  if (!memoryMaintenanceEnabled()) return { ran: false, state, batches: 0, ms: 0 };
  const expired = state.status === 'running' && !live(state, Date.now());
  if (state.status === 'queued' || expired) return runMemoryMaintenance(owner, { db });
  if (state.status === 'running') return { ran: false, state, batches: 0, ms: 0 };
  // Complete, blocked or idle: any raw write since the last run left the dirty flag; a cheap pending probe also
  // covers rows written before the triggers existed. Either wakes a run through the normal claim path.
  const dirty = await db.prepare('SELECT 1 AS d FROM keys WHERE key=?').bind(memoryDirtyKey(owner)).first<{ d: number }>();
  if (dirty) return runMemoryMaintenance(owner, { db });
  const work = await pending(owner, db);
  if (work.index || work.reconcile || work.cards || work.cardsReconcile) return runMemoryMaintenance(owner, { db });
  return { ran: false, state, batches: 0, ms: 0 };
}
