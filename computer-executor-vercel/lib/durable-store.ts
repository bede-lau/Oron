// Durable job, lease and replay state for the executor on a host with no shared process memory.
//
// It replaces `memoryJobStore` behind the same `JobStore` contract, and adds what a single process got for
// free: one runner per job. A runner holds a claim (a random token and a generation number) that expires on
// the store's clock unless it is renewed. Every job write a runner makes names its generation and token, so
// a runner that was paused, superseded or restarted cannot change a job any more.
//
// Time is the database's, never the caller's. The store is a D1-shaped port (prepare, bind, run/first/all)
// over the executor's own database; nothing here knows a provider, a model or HTTP.
import { ComputerError, TERMINAL, leaseIdFor, type ComputerJob, type ComputerLease, type JobStore, type Limits } from '../../site/lib/oron/computer/contracts.ts';

export type Statement = { run(): Promise<{ meta: { changes: number } }>; first<T = Record<string, unknown>>(): Promise<T | null>; all<T = Record<string, unknown>>(): Promise<{ results: T[] }> };
export type SqlPort = { prepare(sql: string): { bind(...values: unknown[]): Statement } };

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS computer_jobs (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, key TEXT NOT NULL, status TEXT NOT NULL,
    created_at INTEGER NOT NULL, finished_at INTEGER, cancel_requested INTEGER NOT NULL DEFAULT 0, lease_id TEXT,
    error TEXT, generation INTEGER NOT NULL DEFAULT 0, claim TEXT, claimed_until INTEGER, record TEXT NOT NULL,
    UNIQUE (owner, key))`,
  `CREATE TABLE IF NOT EXISTS computer_leases (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL, external_id TEXT, expires_at INTEGER NOT NULL, record TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS computer_replay (signature TEXT PRIMARY KEY, seen_at INTEGER NOT NULL)`,
] as const;
/** Milliseconds on the store's clock. */
export const STORE_NOW = "CAST(unixepoch('subsec')*1000 AS INTEGER)";
export const MAX_JOBS = 200;
export const RETENTION_MS = 24 * 60 * 60_000;
/** How long a claim lives without renewal, and therefore how long a dead runner blocks its job. */
export const CLAIM_TTL_MS = 30_000;

const ACTIVE = "('queued','running')";
type JobRow = { id: string; status: string; finished_at: number | null; cancel_requested: number; lease_id: string | null; error: string | null; generation: number; claim: string | null; claimed_until: number | null; record: string };
type LeaseRow = { record: string; status: string; external_id: string | null };
/** The stored record with the columns the store itself may change laid over it. */
const job = (row: JobRow): ComputerJob => {
  const record = JSON.parse(row.record) as ComputerJob;
  return { ...record, status: row.status as ComputerJob['status'], finishedAt: row.finished_at ?? record.finishedAt, cancelRequested: row.cancel_requested === 1 || record.cancelRequested, leaseId: row.lease_id ?? record.leaseId, error: row.error ?? record.error };
};
const lease = (row: LeaseRow): ComputerLease => ({ ...(JSON.parse(row.record) as ComputerLease), status: row.status as ComputerLease['status'], externalId: row.external_id });
const stale = () => new ComputerError(409, 'This run no longer holds the task.', 'stale_generation');
const foreign = () => new ComputerError(409, 'That handle belongs to another task.', 'cross_job');

export type Claim = { jobId: string; generation: number; token: string };

export function durableStore(db: SqlPort, options: { now?: string; claimTtlMs?: number } = {}) {
  const NOW = options.now ?? STORE_NOW, ttl = options.claimTtlMs ?? CLAIM_TTL_MS;
  const run = (sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values).run().then(result => result.meta.changes);
  const first = <T>(sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values).first<T>();
  const all = <T>(sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values).all<T>().then(result => result.results);
  const JOB = 'id,status,finished_at,cancel_requested,lease_id,error,generation,claim,claimed_until,record';

  const getJob = async (id: string) => { const row = await first<JobRow>(`SELECT ${JOB} FROM computer_jobs WHERE id=?`, id); return row ? job(row) : null; };
  const getLease = async (id: string) => { const row = await first<LeaseRow>('SELECT record,status,external_id FROM computer_leases WHERE id=?', id); return row ? lease(row) : null; };
  const now = async () => (await first<{ at: number }>(`SELECT ${NOW} AS at`))!.at;

  /** Reads shared by every caller. */
  const reads = {
    getJob, getLease,
    async findJobByKey(owner: string, key: string) { const row = await first<JobRow>(`SELECT ${JOB} FROM computer_jobs WHERE owner=? AND key=?`, owner, key); return row ? job(row) : null; },
    async listJobs(owner: string, limit: number) { return (await all<JobRow>(`SELECT ${JOB} FROM computer_jobs WHERE owner=? ORDER BY created_at DESC, id DESC LIMIT ?`, owner, limit)).map(job); },
    async activeJobs(owner?: string) { return (await (owner ? all<JobRow>(`SELECT ${JOB} FROM computer_jobs WHERE status IN ${ACTIVE} AND owner=?`, owner) : all<JobRow>(`SELECT ${JOB} FROM computer_jobs WHERE status IN ${ACTIVE}`))).map(job); },
    async openLeases() { return (await all<LeaseRow>("SELECT record,status,external_id FROM computer_leases WHERE status<>'released'")).map(lease); },
  };

  /**
   * The store a submission sees. `putJob` is the admission: one statement inserts the job only while the
   * owner's and the global active counts and the stored total are under their limits, so two instances
   * cannot both admit past a cap, and the same owner and key can never produce two jobs.
   */
  function submissions(limits: Limits): JobStore {
    return {
      ...reads,
      async putJob(next) {
        if (next.status !== 'queued') throw new ComputerError(500, 'Only a new task can be submitted.', 'internal');
        const inserted = await run(
          `INSERT INTO computer_jobs (id,owner,key,status,created_at,record)
           SELECT ?,?,?,'queued',?,? WHERE
             (SELECT COUNT(*) FROM computer_jobs WHERE status IN ${ACTIVE} AND owner=?) < ?
             AND (SELECT COUNT(*) FROM computer_jobs WHERE status IN ${ACTIVE}) < ?
             AND (SELECT COUNT(*) FROM computer_jobs) < ?
           ON CONFLICT DO NOTHING`,
          next.id, next.owner, next.key, next.createdAt, JSON.stringify(next), next.owner, limits.maxConcurrentPerOwner, limits.maxConcurrent, MAX_JOBS);
        if (inserted === 1) return;
        if (await reads.findJobByKey(next.owner, next.key)) throw new ComputerError(409, 'That request was already submitted.', 'duplicate_key');
        if ((await reads.activeJobs(next.owner)).length >= limits.maxConcurrentPerOwner) throw new ComputerError(429, 'A cloud computer task is already running for you. Wait for it or cancel it.', 'busy');
        if ((await reads.activeJobs()).length >= limits.maxConcurrent) throw new ComputerError(429, 'The cloud computer is busy. Try again shortly.', 'busy');
        throw new ComputerError(429, 'The cloud computer has too many tasks stored. Try again later.', 'busy');
      },
      async insertLease() { throw new ComputerError(500, 'A submission cannot lease a cloud computer.', 'internal'); },
      async putLease() { throw new ComputerError(500, 'A submission cannot lease a cloud computer.', 'internal'); },
    };
  }

  /** Takes the run of a queued job that nobody holds. Null when it is not queued, is cancelled, or is held by a live claim. */
  async function claim(jobId: string, token: string): Promise<Claim | null> {
    const taken = await run(
      `UPDATE computer_jobs SET generation=generation+1, claim=?, claimed_until=${NOW}+? WHERE id=? AND status='queued' AND cancel_requested=0 AND (claim IS NULL OR claimed_until<=${NOW})`,
      token, ttl, jobId);
    if (taken !== 1) return null;
    const row = await first<{ generation: number }>('SELECT generation FROM computer_jobs WHERE id=? AND claim=?', jobId, token);
    return row ? { jobId, generation: row.generation, token } : null;
  }
  /** Renews a claim. `held` is false once the claim was lost; `cancel` reports the owner's request. */
  async function heartbeat(held: Claim) {
    const renewed = await run(`UPDATE computer_jobs SET claimed_until=${NOW}+? WHERE id=? AND generation=? AND claim=? AND claimed_until>${NOW}`, ttl, held.jobId, held.generation, held.token);
    const row = await first<{ cancel_requested: number }>('SELECT cancel_requested FROM computer_jobs WHERE id=?', held.jobId);
    return { held: renewed === 1, cancel: row?.cancel_requested === 1 };
  }
  const holds = async (held: Claim) => (await first<{ ok: number }>(`SELECT 1 AS ok FROM computer_jobs WHERE id=? AND generation=? AND claim=? AND claimed_until>${NOW}`, held.jobId, held.generation, held.token)) !== null;
  const release = (held: Claim) => run('UPDATE computer_jobs SET claim=NULL, claimed_until=NULL WHERE id=? AND generation=? AND claim=?', held.jobId, held.generation, held.token);

  /**
   * The store one run sees. It can read and write its own job and its own lease only, and a job write needs
   * the live claim. Lease writes are bound to the job but not to the generation: a runner that lost its claim
   * while a VM was being created must still be able to record that VM's id, or nobody could destroy it by id.
   */
  function runner(held: Claim): JobStore {
    const leaseId = leaseIdFor(held.jobId);
    const own = (id: string) => { if (id !== held.jobId) throw foreign(); };
    const ownLease = (id: string) => { if (id !== leaseId) throw foreign(); };
    return {
      ...reads,
      async getJob(id) { own(id); return getJob(id); },
      async putJob(next) {
        own(next.id);
        // A terminal job is never reopened, and the owner's cancel request is never cleared.
        const written = await run(
          `UPDATE computer_jobs SET record=?, status=?, finished_at=?, lease_id=?, error=NULL, cancel_requested=MAX(cancel_requested,?)
           WHERE id=? AND generation=? AND claim=? AND claimed_until>${NOW} AND status IN ${ACTIVE}`,
          JSON.stringify(next), next.status, next.finishedAt, next.leaseId, next.cancelRequested ? 1 : 0, held.jobId, held.generation, held.token);
        if (written !== 1) throw stale();
      },
      async insertLease(next) {
        ownLease(next.id);
        if (next.jobId !== held.jobId) throw foreign();
        // One lease per job, ever, and only for the runner that holds the job now.
        const inserted = await run(
          `INSERT INTO computer_leases (id,job_id,status,external_id,expires_at,record)
           SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM computer_jobs WHERE id=? AND generation=? AND claim=? AND claimed_until>${NOW})
           ON CONFLICT DO NOTHING`,
          next.id, next.jobId, next.status, next.externalId, next.expiresAt, JSON.stringify(next), held.jobId, held.generation, held.token);
        if (inserted === 1) return true;
        if (!await holds(held)) throw stale();
        return false;
      },
      async getLease(id) { ownLease(id); return getLease(id); },
      async putLease(next) { ownLease(next.id); if (next.jobId !== held.jobId) throw foreign(); await writeLease(next); },
    };
  }
  /** A released lease whose VM id is known is final. Otherwise the newest facts win, and a known VM id is never forgotten. */
  async function writeLease(next: ComputerLease) {
    await run(
      `UPDATE computer_leases SET record=?, status=?, external_id=COALESCE(?, external_id), expires_at=?
       WHERE id=? AND job_id=? AND NOT (status='released' AND external_id IS NOT NULL)`,
      JSON.stringify(next), next.status, next.externalId, next.expiresAt, next.id, next.jobId);
  }

  /** The owner's cancel. A queued job that nobody is running ends here; a running one is told through its runner's heartbeat. */
  async function cancel(owner: string, jobId: string): Promise<ComputerJob | null> {
    await run(`UPDATE computer_jobs SET cancel_requested=1 WHERE id=? AND owner=? AND status IN ${ACTIVE}`, jobId, owner);
    await run(`UPDATE computer_jobs SET status='cancelled', finished_at=${NOW}, generation=generation+1, claim=NULL, claimed_until=NULL WHERE id=? AND owner=? AND status='queued' AND (claim IS NULL OR claimed_until<=${NOW})`, jobId, owner);
    const found = await getJob(jobId);
    return found && found.owner === owner ? found : null;
  }

  /** Jobs whose runner is gone: running ones are failed here (never replayed); queued ones are returned to be started. */
  async function recover(): Promise<{ lost: ComputerJob[]; resumable: string[] }> {
    const rows = await all<JobRow>(`SELECT ${JOB} FROM computer_jobs WHERE status IN ${ACTIVE} AND (claim IS NULL OR claimed_until<=${NOW})`);
    const lost: ComputerJob[] = [], resumable: string[] = [];
    for (const row of rows) {
      if (row.status === 'queued') { if (row.cancel_requested === 1) await run(`UPDATE computer_jobs SET status='cancelled', finished_at=${NOW}, generation=generation+1, claim=NULL, claimed_until=NULL WHERE id=? AND status='queued' AND generation=? AND (claim IS NULL OR claimed_until<=${NOW})`, row.id, row.generation); else resumable.push(row.id); continue; }
      // The generation moves on in the same statement, so the old runner's next write is refused.
      const failed = await run(
        `UPDATE computer_jobs SET status=CASE WHEN cancel_requested=1 THEN 'cancelled' ELSE 'failed' END, error=CASE WHEN cancel_requested=1 THEN NULL ELSE 'The executor stopped while this task was running.' END,
           finished_at=${NOW}, generation=generation+1, claim=NULL, claimed_until=NULL
         WHERE id=? AND status='running' AND generation=? AND (claim IS NULL OR claimed_until<=${NOW})`, row.id, row.generation);
      if (failed === 1) { const after = await getJob(row.id); if (after) lost.push(after); }
    }
    return { lost, resumable };
  }
  /** True while the job is unfinished and a runner holds a live claim on it. */
  const live = async (jobId: string) => (await first<{ ok: number }>(`SELECT 1 AS ok FROM computer_jobs WHERE id=? AND status IN ${ACTIVE} AND claim IS NOT NULL AND claimed_until>${NOW}`, jobId)) !== null;

  /** Bounded housekeeping: old finished jobs whose VM is known to be gone, and replay claims past the signature window. */
  async function prune(replayWindowMs: number) {
    const jobs = await run(
      `DELETE FROM computer_jobs WHERE id IN (SELECT j.id FROM computer_jobs j LEFT JOIN computer_leases l ON l.job_id=j.id
         WHERE j.status NOT IN ${ACTIVE} AND COALESCE(j.finished_at,j.created_at)+?<${NOW} AND (l.id IS NULL OR l.status='released' OR l.external_id IS NULL) LIMIT 50)`, RETENTION_MS);
    await run("DELETE FROM computer_leases WHERE job_id NOT IN (SELECT id FROM computer_jobs) AND (status='released' OR external_id IS NULL)");
    const replays = await run(`DELETE FROM computer_replay WHERE signature IN (SELECT signature FROM computer_replay WHERE seen_at+?<${NOW} LIMIT 500)`, replayWindowMs);
    return { jobs, replays };
  }
  /** True the first time a signature is seen. */
  const claimSignature = async (signature: string) => (await run(`INSERT INTO computer_replay (signature,seen_at) VALUES (?,${NOW}) ON CONFLICT DO NOTHING`, signature)) === 1;

  return { ...reads, now, submissions, claim, heartbeat, holds, release, runner, writeLease, cancel, recover, live, prune, claimSignature, terminal: (found: ComputerJob) => TERMINAL.includes(found.status) };
}
export type DurableStore = ReturnType<typeof durableStore>;
