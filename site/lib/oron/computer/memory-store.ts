// In-memory JobStore for the executor service and tests. Records are copied on the way in and out.
// Single instance only: nothing is shared between processes and everything is lost on restart, which is why the
// service reconciles against the provider on start. Retention is bounded by age and by count.
import { ComputerError, type ComputerJob, type ComputerLease, type JobStore } from './contracts.ts';

export type MemoryStoreOptions = { maxJobs?: number; retentionMs?: number; now?: () => number };

const copy = <T>(value: T): T => structuredClone(value);
export function memoryJobStore(options: MemoryStoreOptions = {}): JobStore {
  const jobs = new Map<string, ComputerJob>(), leases = new Map<string, ComputerLease>();
  const maxJobs = options.maxJobs ?? 200, retentionMs = options.retentionMs ?? 24 * 60 * 60_000, now = options.now ?? Date.now;
  const active = (job: ComputerJob) => job.status === 'queued' || job.status === 'running' || job.status === 'awaiting_owner';
  /** A finished job can be forgotten only once its sandbox is known to be gone; a failed cleanup is kept until reconciled. */
  const removable = (job: ComputerJob) => { const lease = job.leaseId ? leases.get(job.leaseId) : undefined; return !active(job) && (!lease || lease.status === 'released' || !lease.externalId); };
  const drop = (job: ComputerJob) => { jobs.delete(job.id); if (job.leaseId) leases.delete(job.leaseId); };
  function prune(room: number) {
    const finished = [...jobs.values()].filter(removable).sort((a, b) => (a.finishedAt ?? a.createdAt) - (b.finishedAt ?? b.createdAt));
    for (const job of finished) if ((job.finishedAt ?? job.createdAt) + retentionMs < now()) drop(job);
    for (const job of finished) { if (jobs.size + room <= maxJobs) break; if (jobs.has(job.id)) drop(job); }
  }
  return {
    async getJob(id) { const job = jobs.get(id); return job ? copy(job) : null; },
    async putJob(job) {
      if (!jobs.has(job.id)) { prune(1); if (jobs.size >= maxJobs) throw new ComputerError(429, 'The cloud computer has too many tasks stored. Try again later.', 'busy'); }
      jobs.set(job.id, copy(job));
    },
    async findJobByKey(owner, key) { for (const job of jobs.values()) if (job.owner === owner && job.key === key) return copy(job); return null; },
    async listJobs(owner, limit) { return [...jobs.values()].filter(job => job.owner === owner).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit).map(copy); },
    async activeJobs(owner) { return [...jobs.values()].filter(job => active(job) && (!owner || job.owner === owner)).map(copy); },
    async insertLease(lease) { if (leases.has(lease.id)) return false; leases.set(lease.id, copy(lease)); return true; },
    async getLease(id) { const lease = leases.get(id); return lease ? copy(lease) : null; },
    async putLease(lease) { leases.set(lease.id, copy(lease)); },
    async openLeases() { return [...leases.values()].filter(lease => lease.status !== 'released').map(copy); },
  };
}
