// In-memory JobStore for the executor service and tests. Records are copied on the way in and out.
import type { ComputerJob, ComputerLease, JobStore } from './contracts.ts';

const copy = <T>(value: T): T => structuredClone(value);
export function memoryJobStore(): JobStore {
  const jobs = new Map<string, ComputerJob>(), leases = new Map<string, ComputerLease>();
  const active = (job: ComputerJob) => job.status === 'queued' || job.status === 'running';
  return {
    async getJob(id) { const job = jobs.get(id); return job ? copy(job) : null; },
    async putJob(job) { jobs.set(job.id, copy(job)); },
    async findJobByKey(owner, key) { for (const job of jobs.values()) if (job.owner === owner && job.key === key) return copy(job); return null; },
    async listJobs(owner, limit) { return [...jobs.values()].filter(job => job.owner === owner).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit).map(copy); },
    async activeJobs(owner) { return [...jobs.values()].filter(job => active(job) && (!owner || job.owner === owner)).map(copy); },
    async insertLease(lease) { if (leases.has(lease.id)) return false; leases.set(lease.id, copy(lease)); return true; },
    async getLease(id) { const lease = leases.get(id); return lease ? copy(lease) : null; },
    async putLease(lease) { leases.set(lease.id, copy(lease)); },
    async openLeases() { return [...leases.values()].filter(lease => lease.status !== 'released').map(copy); },
  };
}
