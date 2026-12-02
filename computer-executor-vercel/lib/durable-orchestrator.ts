// The orchestrator for a host where every request may land in a different process.
//
// The job logic is the existing one: `createOrchestrator` from the Site's computer modules decides dispatch,
// the single lease, caps inside a run, teardown and the job's final state, unchanged. This module supplies
// what that orchestrator assumed from being the only process:
//   - who runs a job: one claim per run, with a generation, renewed by a heartbeat on the store's clock;
//   - cancellation that reaches a run in another process, through that heartbeat;
//   - reconciliation that judges "is this job alive" by its claim, never by this process's memory.
// It returns the same shape, so the existing signed HTTP service (`createService`) is used as it is.
import { ComputerError, TERMINAL, leaseIdFor, type ComputerJob, type ComputerLease, type SandboxDriver, type SandboxProvider } from '../../site/lib/oron/computer/contracts.ts';
import { createOrchestrator, type Orchestrator, type OrchestratorDeps } from '../../site/lib/oron/computer/orchestrator.ts';
import { createProviderRegistry, type ProviderRegistry } from '../../site/lib/oron/computer/registry.ts';
import type { ResponsesClient } from '../../site/lib/oron/computer/responses-loop.ts';
import type { Claim, DurableStore } from './durable-store.ts';

export type DurableDeps = Omit<OrchestratorDeps, 'store'> & {
  store: DurableStore;
  /** How often a run renews its claim and looks for a cancel request. Must be well under the claim's lifetime. */
  heartbeatMs?: number;
  /** Starts a queued job found by reconciliation, after the response. Without it such jobs wait for the next call. */
  resume?: (work: Promise<unknown>) => void;
  /** The signature window, for pruning replay claims. */
  replayWindowMs?: number;
};
const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);
const lostClaim = () => new ComputerError(409, 'This run no longer holds the task.', 'stale_generation');

export function createDurableOrchestrator(deps: DurableDeps): Orchestrator {
  const { store, registry, policy } = deps, limits = policy.limits;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const emit = (type: string, jobId?: string, leaseId?: string, detail?: string) => { try { deps.onEvent?.({ type, jobId, leaseId, detail }); } catch { /* observers never affect a job */ } };
  /** Runs in this process, so a cancel that arrives here need not wait for the next heartbeat. */
  const local = new Map<string, () => void>();
  const inner = (over: Pick<OrchestratorDeps, 'store'> & Partial<OrchestratorDeps>) => createOrchestrator({ registry, policy, client: deps.client, provider: deps.provider, now: deps.now, newId: deps.newId, onEvent: deps.onEvent, ...over });
  const withTimeout = async <T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> => {
    const controller = new AbortController(); let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => { timer = setTimeout(() => { const error = new ComputerError(504, 'The operation timed out.', 'timeout'); controller.abort(error); reject(error); }, ms); });
    try { return await Promise.race([work(controller.signal), expired]); } finally { clearTimeout(timer); }
  };

  async function submit(owner: string, raw: unknown) {
    const submission = inner({ store: store.submissions(limits) });
    try { return await submission.submit(owner, raw); }
    catch (error) {
      // Another instance admitted the same owner and key between the lookup and the insert: answer as a repeat.
      if (error instanceof ComputerError && error.code === 'duplicate_key') return submission.submit(owner, raw);
      throw error;
    }
  }

  /**
   * A provider as one run may use it. No VM is requested unless this run still holds the job, and a VM can be
   * destroyed through this handle only if it is the one recorded on this job's lease.
   */
  function fencedRegistry(held: Claim, gone: AbortSignal): ProviderRegistry {
    const base = registry.get(deps.provider), leaseId = leaseIdFor(held.jobId);
    const live = async () => { if (gone.aborted || !await store.holds(held)) throw lostClaim(); };
    const guarded = (driver: SandboxDriver): SandboxDriver => ({
      externalId: driver.externalId,
      async screenshot(signal) { if (gone.aborted) throw lostClaim(); return driver.screenshot(AbortSignal.any([signal, gone])); },
      async act(action, signal) { if (gone.aborted) throw lostClaim(); return driver.act(action, AbortSignal.any([signal, gone])); },
      ...(driver.guard ? { guard: { location: signal => driver.guard!.location(AbortSignal.any([signal, gone])), hitTest: (point, signal) => driver.guard!.hitTest(point, AbortSignal.any([signal, gone])) } } : {}),
    });
    const provider: SandboxProvider = {
      id: base.id,
      async create(spec, signal) {
        if (spec.leaseId !== leaseId) throw new ComputerError(409, 'That handle belongs to another task.', 'cross_job');
        await live();
        return guarded(await base.create(spec, signal));
      },
      async destroy(externalId, signal) {
        const lease = await store.getLease(leaseId);
        if (!lease || lease.externalId !== externalId) throw new ComputerError(409, 'That handle belongs to another task.', 'cross_job');
        // Destroying this job's own VM is always allowed, whoever holds the job now.
        return base.destroy(externalId, signal);
      },
      list: signal => base.list(signal),
    };
    return createProviderRegistry([provider]);
  }

  /** Runs a queued job to a terminal state under one claim. Safe to call from any number of processes: one of them runs it. */
  async function run(jobId: string): Promise<ComputerJob> {
    const held = await store.claim(jobId, newId());
    if (!held) { const current = await store.getJob(jobId); if (!current) throw new ComputerError(404, 'That computer task was not found.', 'not_found'); return current; }
    emit('job_claimed', jobId, undefined, String(held.generation));
    const gone = new AbortController();
    const client: ResponsesClient = { create: (body, signal) => { if (gone.signal.aborted) throw lostClaim(); return deps.client.create(body, AbortSignal.any([signal, gone.signal])); } };
    const runner = inner({ store: store.runner(held), registry: fencedRegistry(held, gone.signal), client });
    let owner = '';
    const lose = () => { if (!gone.signal.aborted) { emit('claim_lost', jobId, undefined, String(held.generation)); gone.abort(lostClaim()); } };
    const cancelNow = () => { if (owner) void runner.cancel(owner, jobId).catch(() => lose()); };
    let beating = false;
    const beat = async () => {
      if (beating) return; beating = true;
      try { const state = await store.heartbeat(held); if (!state.held) lose(); else if (state.cancel) cancelNow(); }
      catch { if (!await store.holds(held).catch(() => false)) lose(); }
      finally { beating = false; }
    };
    const timer = setInterval(() => void beat(), deps.heartbeatMs ?? 5_000);
    local.set(jobId, cancelNow);
    try {
      owner = (await store.getJob(jobId))?.owner ?? '';
      const finished = await runner.run(jobId);
      return (await store.getJob(jobId)) ?? finished;
    } finally {
      clearInterval(timer); local.delete(jobId);
      await store.release(held).catch(() => undefined);
    }
  }

  async function get(owner: string, jobId: string): Promise<ComputerJob> {
    const job = await store.getJob(jobId);
    if (!job || job.owner !== owner) throw new ComputerError(404, 'That computer task was not found.', 'not_found');
    return job;
  }
  async function cancel(owner: string, jobId: string): Promise<ComputerJob> {
    const before = await get(owner, jobId);
    if (TERMINAL.includes(before.status)) return before;
    const after = await store.cancel(owner, jobId);
    if (!after) throw new ComputerError(404, 'That computer task was not found.', 'not_found');
    emit('job_cancel_requested', jobId);
    local.get(jobId)?.();
    return after;
  }

  /** Destroys a lease's VM by its recorded id, on its own clock. A failure is recorded on the lease, never thrown. */
  async function teardown(lease: ComputerLease): Promise<ComputerLease> {
    if (lease.status === 'released') return lease;
    const at = await store.now();
    if (!lease.externalId) { const next: ComputerLease = { ...lease, status: 'released', releasedAt: at }; await store.writeLease(next); return next; }
    try {
      await withTimeout(limits.teardownMs, signal => registry.get(lease.provider).destroy(lease.externalId as string, signal));
      const next: ComputerLease = { ...lease, status: 'released', releasedAt: at, cleanupError: null, cleanupAttempts: lease.cleanupAttempts + 1 };
      await store.writeLease(next); emit('lease_released', lease.jobId, lease.id); return next;
    } catch (error) {
      const next: ComputerLease = { ...lease, status: 'cleanup_failed', cleanupError: message(error), cleanupAttempts: lease.cleanupAttempts + 1 };
      await store.writeLease(next); emit('lease_cleanup_failed', lease.jobId, lease.id, next.cleanupError ?? ''); return next;
    }
  }

  /**
   * After a crash, a lost trigger or a failed cleanup. A job whose runner is gone mid-run is failed, not run
   * again: a second run would mean a second VM and a second model conversation. A queued job that never
   * started is started. VMs are destroyed when their lease is unknown, finished or expired; a live job's
   * VM is never touched.
   */
  async function reconcile(): Promise<{ destroyed: string[]; failed: string[] }> {
    const destroyed: string[] = [], failed: string[] = [];
    const { lost, resumable } = await store.recover();
    for (const job of lost) emit('job_lost', job.id, undefined, job.status);
    const at = await store.now();
    for (const lease of await store.openLeases()) {
      if (await store.live(lease.jobId) && lease.expiresAt > at) continue;
      const after = await teardown(lease);
      if (after.status === 'cleanup_failed') failed.push(lease.id); else if (lease.externalId) destroyed.push(lease.externalId);
    }
    for (const id of registry.ids()) {
      let listed; try { listed = await withTimeout(limits.teardownMs, signal => registry.get(id).list(signal)); } catch (cause) { emit('reconcile_list_failed', undefined, undefined, `${id}: ${message(cause)}`); continue; }
      for (const sandbox of listed) {
        const lease = sandbox.leaseId ? await store.getLease(sandbox.leaseId) : null;
        if (lease && lease.status === 'active' && lease.expiresAt > at && await store.live(lease.jobId)) continue;
        if (lease && lease.status === 'creating' && lease.expiresAt > at && await store.live(lease.jobId)) continue;
        try {
          await withTimeout(limits.teardownMs, signal => registry.get(id).destroy(sandbox.externalId, signal)); destroyed.push(sandbox.externalId);
          if (lease && lease.status !== 'released') await store.writeLease({ ...lease, externalId: sandbox.externalId, status: 'released', releasedAt: at, cleanupError: null });
          emit('orphan_destroyed', lease?.jobId, sandbox.leaseId ?? undefined, sandbox.externalId);
        } catch (cause) { failed.push(sandbox.externalId); emit('orphan_destroy_failed', lease?.jobId, sandbox.leaseId ?? undefined, message(cause)); }
      }
    }
    await store.prune(deps.replayWindowMs ?? 10 * 60_000).catch(() => undefined);
    // Bounded: no more queued jobs are started than may run at once.
    for (const jobId of resumable.slice(0, limits.maxConcurrent)) { emit('job_resumed', jobId); const work = run(jobId).catch(() => undefined); if (deps.resume) deps.resume(work); else void work; }
    return { destroyed: [...new Set(destroyed)], failed };
  }

  const leaseFor = async (job: ComputerJob) => job.leaseId ? store.getLease(job.leaseId) : null;
  return { submit, run, cancel, get, leaseFor, reconcile, list: (owner: string) => store.listJobs(owner, 20) };
}
