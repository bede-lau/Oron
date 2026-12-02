/**
 * The write fence: storage bindings that let a write through only under a durable admission, and the request
 * scope that holds one admission for a request and the background work it hands off.
 *
 * The fence is at the storage binding and at outbound `fetch`, so it does not depend on any route knowing
 * whether it writes. A read passes untouched. The first storage write or mutating outbound request in a scope
 * takes the admission, before it is dispatched; a refused admission refuses it.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { admit, markBackground, release, type AdmissionKind } from "./admission";

export const RETRY_AFTER_SECONDS = 30;
// Chosen on first use: a Worker may not generate random values while its modules load.
let processInstance: string | null = null;
const instanceId = () => (processInstance ??= crypto.randomUUID());

class Scope {
  readonly id = crypto.randomUUID();
  /** The foreground handler is the first holder; each handed-off task is another. */
  private holders = 1;
  private admission: Promise<void> | null = null;
  private closing: Promise<void> | null = null;
  refused = false;
  background = false;
  private readonly db: D1Database;
  readonly kind: AdmissionKind;
  private readonly instance: string;
  constructor(db: D1Database, kind: AdmissionKind, instance: string) { this.db = db; this.kind = kind; this.instance = instance; }
  get open() { return this.holders > 0; }
  admit() {
    this.admission ??= inside(() => admit(this.db, { id: this.id, instance: this.instance, kind: this.kind, admittedAt: Date.now(), background: this.background }))
      .catch(error => { this.refused = true; throw error; });
    return this.admission;
  }
  retain() { this.holders += 1; }
  /** Drops one holder. The admission row is removed only when the last holder is gone. */
  drop(): Promise<void> {
    this.holders -= 1;
    if (this.holders > 0) return Promise.resolve();
    this.closing ??= (async () => {
      if (!this.admission) return;
      try { await this.admission; } catch { return; }
      // A row that cannot be removed stays, and the next drain fails closed on it.
      try { await inside(() => release(this.db, this.id)); } catch { console.error("Oron cutover: an admission could not be released."); }
    })();
    return this.closing;
  }
  /** Admits, then records that the admission carries handed-off work. Rejects when the admission is refused. */
  async handOff() {
    this.background = true;
    await this.admit();
    try { await inside(() => markBackground(this.db, this.id)); } catch { /* informational only */ }
  }
}

const scopes = new AsyncLocalStorage<Scope>();
/** Set while the fence runs its own statements or an already admitted storage call, whose transport must not ask for admission again. */
const admitted = new AsyncLocalStorage<true>();
const inside = <T>(work: () => Promise<T>) => admitted.run(true, work);

export type Fence = ReturnType<typeof createFence>;
/** A host's extra condition on a mutating outbound request. It throws to refuse. */
export type OutboundCondition = (input: RequestInfo | URL, init?: RequestInit) => Promise<void> | void;
/** One fence per database binding. `db` is the unfenced binding; the fence's own rows go through it. */
export function createFence(db: D1Database, named?: string) {
  const instance = () => named ?? instanceId();
  /** Runs one write under the current scope's admission, or under an admission of its own when there is no open scope. */
  async function write<T>(operation: () => Promise<T>): Promise<T> {
    if (admitted.getStore()) return operation();
    const scope = scopes.getStore();
    if (scope?.open) { await scope.admit(); return inside(operation); }
    const single = new Scope(db, "operation", instance());
    try { await single.admit(); return await inside(operation); }
    finally { await single.drop(); }
  }

  /**
   * Outbound `fetch` behind the fence. A request that can change something at a provider (any method but GET
   * and HEAD) is dispatched only under an admission, taken first. Reads pass.
   */
  function outbound(dispatch: typeof fetch, condition?: OutboundCondition): typeof fetch {
    return ((input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (method === "GET" || method === "HEAD" || admitted.getStore()) return dispatch(input, init);
      const scope = scopes.getStore();
      // The host's own condition (the production host: the store is active) is read under the admission, so a
      // request held by a freeze sees the state the store was left in. A refusal counts as a refused write.
      const allowed = (held: Scope) => held.admit().then(() => condition?.(input, init)).catch(error => { held.refused = true; throw error; });
      // Unlike a storage call, the dispatch is not marked as inside: what the caller does with the answer is its own work.
      if (scope?.open) return allowed(scope).then(() => dispatch(input, init));
      const single = new Scope(db, "operation", instance());
      return allowed(single).then(() => dispatch(input, init)).finally(() => single.drop());
    }) as typeof fetch;
  }

  /**
   * Runs a request in a scope. A refused write anywhere inside, even one the handler caught, makes the answer
   * `refusedResponse`: a request that tried to write and could not must not report success.
   */
  async function scoped(kind: AdmissionKind, handler: () => Promise<Response>, refusedResponse: () => Response, options: { admitFirst?: boolean } = {}): Promise<Response> {
    const scope = new Scope(db, kind, instance());
    let response: Response;
    try {
      response = await scopes.run(scope, async () => {
        if (options.admitFirst) await scope.admit();
        return handler();
      });
    } catch (error) {
      await scope.drop();
      if (scope.refused) return refusedResponse();
      throw error;
    }
    if (scope.refused) { await scope.drop(); return refusedResponse(); }
    // An event stream may still write as it is produced, so its scope is held until the body ends or is cancelled.
    // Any other body is already complete; holding the scope for it would tie the admission to the client reading it.
    if (!response.body || !/^text\/event-stream\b/i.test(response.headers.get("content-type") ?? "")) { await scope.drop(); return response; }
    const reader = response.body.getReader();
    let dropped = false;
    const done = () => { if (!dropped) { dropped = true; return scope.drop(); } return Promise.resolve(); };
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const next = await reader.read();
          if (next.done) { await done(); controller.close(); } else controller.enqueue(next.value);
        } catch (error) { await done(); controller.error(error); }
      },
      async cancel(reason) { try { await reader.cancel(reason); } finally { await done(); } },
    });
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  }

  /**
   * Hands off work that will outlive the request. The scope gains a holder now, synchronously, before the
   * request lets go. `start` is called only after the admission is held, so nothing in the work, not even its
   * first provider call, begins without one; a refused admission rejects without calling it. The scope keeps
   * the admission until the work settles. Outside a scope the work gets a scope of its own.
   */
  function handOff<T>(start: () => Promise<T>): Promise<T> {
    const current = scopes.getStore();
    const scope = current?.open ? current : new Scope(db, "background", instance());
    if (scope === current) scope.retain();
    const work = scope.handOff().then(() => scopes.run(scope, start));
    const settle = () => { void scope.drop(); };
    work.then(settle, settle);
    return work;
  }

  /**
   * For a caller that can only pass a promise that is already running. It is retained and admitted like a
   * hand-off; what it did before the admission is bounded by the other two fences (no storage write and no
   * mutating outbound request without one).
   */
  function retainStarted<T>(work: Promise<T>): Promise<T> {
    const scope = scopes.getStore();
    if (!scope?.open) return work;
    scope.retain();
    scope.handOff().catch(() => undefined);
    const settle = () => { void scope.drop(); };
    work.then(settle, settle);
    return work;
  }

  return { write, scoped, handOff, retainStarted, outbound };
}

/** A statement that cannot change the database. Anything else, including `WITH`, counts as a write. */
export const isReadStatement = (sql: string) => /^\s*SELECT\b/i.test(sql) && !/;\s*\S/.test(sql);

type Inner = { statement: D1PreparedStatement; sql: string };
/** The database binding behind the fence. Reads pass through; every write waits for an admission. */
export function fencedD1(db: D1Database, fence: Fence): D1Database {
  const inner = new WeakMap<object, Inner>();
  const wrap = (statement: D1PreparedStatement, sql: string): D1PreparedStatement => {
    const read = isReadStatement(sql);
    const guarded = <T>(operation: () => Promise<T>) => read ? operation() : fence.write(operation);
    const wrapped = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values), sql),
      first: (...args: unknown[]) => guarded(() => (statement.first as (...values: unknown[]) => Promise<unknown>)(...args)),
      all: () => guarded(() => statement.all()),
      run: () => guarded(() => statement.run()),
      raw: (...args: unknown[]) => guarded(() => (statement.raw as (...values: unknown[]) => Promise<unknown>)(...args)),
    } as unknown as D1PreparedStatement;
    inner.set(wrapped, { statement, sql });
    return wrapped;
  };
  const session = (target: { prepare(sql: string): D1PreparedStatement; batch(statements: D1PreparedStatement[]): Promise<D1Result[]> }) => ({
    prepare: (sql: string) => wrap(target.prepare(sql), sql),
    batch: (statements: D1PreparedStatement[]) => {
      const items = statements.map(statement => {
        const item = inner.get(statement);
        if (!item) throw new Error("A batch statement was not prepared by this database.");
        return item;
      });
      const run = () => target.batch(items.map(item => item.statement));
      return items.every(item => isReadStatement(item.sql)) ? run() : fence.write(run);
    },
  });
  return {
    ...session(db),
    exec: (sql: string) => fence.write(() => db.exec(sql)),
    dump: () => db.dump(),
    withSession: (...args: unknown[]) => {
      const opened = (db.withSession as (...values: unknown[]) => D1DatabaseSession)(...args);
      return { ...session(opened), getBookmark: () => opened.getBookmark() };
    },
  } as unknown as D1Database;
}

/** The object binding behind the fence. `put` and `delete` wait for an admission. */
export function fencedR2(bucket: R2Bucket, fence: Fence): R2Bucket {
  return {
    put: (...args: unknown[]) => fence.write(() => (bucket.put as (...values: unknown[]) => Promise<unknown>)(...args)),
    delete: (...args: unknown[]) => fence.write(() => (bucket.delete as (...values: unknown[]) => Promise<unknown>)(...args)),
    get: (...args: unknown[]) => (bucket.get as (...values: unknown[]) => Promise<unknown>)(...args),
    head: (key: string) => bucket.head(key),
    list: (options?: R2ListOptions) => bucket.list(options),
  } as unknown as R2Bucket;
}
