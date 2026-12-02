/**
 * The hard gate between a hosted store and the application: no statement and no object call reaches the store
 * until `check` has passed. A failed check is thrown to the caller and retried on the next call; it never opens
 * the store and never selects another store.
 */
type Gate = () => Promise<void>;

export function createGate(check: () => Promise<void>): Gate {
  let passed: Promise<void> | undefined;
  return () => {
    const attempt = passed ??= check();
    attempt.catch(() => { if (passed === attempt) passed = undefined; });
    return attempt;
  };
}

class GatedStatement {
  private readonly gate: Gate;
  private readonly database: D1Database;
  private readonly sql: string;
  private readonly values: unknown[] | null;
  constructor(gate: Gate, database: D1Database, sql: string, values: unknown[] | null = null) {
    this.gate = gate;
    this.database = database;
    this.sql = sql;
    this.values = values;
  }
  bind(...values: unknown[]) { return new GatedStatement(this.gate, this.database, this.sql, values); }
  /** The store's own statement. Only reachable after the gate, through `opened` or the gated batch. */
  inner(): D1PreparedStatement {
    const statement = this.database.prepare(this.sql);
    return this.values ? statement.bind(...this.values) : statement;
  }
  private async opened() { await this.gate(); return this.inner(); }
  async first<T>(column?: string) { const statement = await this.opened(); return column === undefined ? statement.first<T>() : statement.first<T>(column); }
  async all<T>() { return (await this.opened()).all<T>(); }
  async run<T>() { return (await this.opened()).run<T>(); }
  async raw<T>(options?: { columnNames?: boolean }) { return (await this.opened()).raw<T>(options as { columnNames: true }); }
}

export function gatedD1(database: D1Database, gate: Gate): D1Database {
  const gated = {
    prepare: (sql: string) => new GatedStatement(gate, database, sql),
    async batch(statements: unknown[]) {
      await gate();
      return database.batch(statements.map(statement => {
        if (!(statement instanceof GatedStatement)) throw new TypeError("A batch accepts statements prepared by this database only.");
        return statement.inner();
      }));
    },
    async exec(sql: string) { await gate(); return database.exec(sql); },
    withSession() { return gated; },
    async dump(): Promise<ArrayBuffer> { throw new Error("Use the export rehearsal; a raw dump is not supported."); },
  };
  return gated as unknown as D1Database;
}

/** `reserved` is a key prefix the application can neither read, write, delete nor list. */
export function gatedR2(bucket: R2Bucket, gate: Gate, reserved: string): R2Bucket {
  const allowed = (key: unknown) => { for (const item of Array.isArray(key) ? key : [key]) if (typeof item !== "string" || item.startsWith(reserved)) throw new Error("That object key is not available."); };
  const keyed = <K extends "put" | "get" | "head" | "delete">(name: K) => async (key: unknown, ...rest: unknown[]) => {
    allowed(key);
    await gate();
    return (bucket[name] as (...values: unknown[]) => unknown)(key, ...rest);
  };
  return {
    put: keyed("put"), get: keyed("get"), head: keyed("head"), delete: keyed("delete"),
    async list(options?: R2ListOptions) {
      await gate();
      const page = await bucket.list(options);
      return { ...page, objects: page.objects.filter(item => !item.key.startsWith(reserved)) };
    },
  } as unknown as R2Bucket;
}
