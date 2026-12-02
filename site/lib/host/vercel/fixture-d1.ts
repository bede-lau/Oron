/**
 * Fixture D1 for the Vercel preview candidate: an in-memory SQLite database behind the D1 binding contract.
 * It holds synthetic data only, lives in one function instance, and is never a file or a network database.
 * `batch` is one transaction that rolls back on any failure, and `meta.changes` reports rows written, so the
 * application's atomic batches and compare-and-swap guards behave as they do on D1.
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

type Row = Record<string, unknown>;
type Meta = { changes: number; last_row_id: number; rows_read: number; rows_written: number; duration: number; changed_db: boolean; size_after: number; served_by: string };
type Result<T = Row> = { success: true; results: T[]; meta: Meta };

function bindable(value: unknown): SQLInputValue {
  if (value === undefined) throw new TypeError("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError("D1_TYPE_ERROR: Unsupported bind value");
}

class FixtureStatement {
  private readonly database: DatabaseSync;
  readonly sql: string;
  private readonly values: SQLInputValue[];
  constructor(database: DatabaseSync, sql: string, values: SQLInputValue[] = []) {
    this.database = database;
    this.sql = sql;
    this.values = values;
  }

  bind(...values: unknown[]) {
    return new FixtureStatement(this.database, this.sql, values.map(bindable));
  }

  /** Synchronous execution keeps one statement, and one batch, indivisible on the single SQLite connection. */
  execute<T = Row>(): Result<T> {
    const started = performance.now();
    const before = this.totalChanges();
    const statement = this.database.prepare(this.sql);
    const results = statement.all(...this.values).map(row => ({ ...row })) as T[];
    const changes = this.totalChanges() - before;
    const lastRow = this.database.prepare("SELECT last_insert_rowid() AS id").get() as { id: number };
    return {
      success: true,
      results,
      meta: { changes, last_row_id: Number(lastRow.id), rows_read: results.length, rows_written: changes, duration: performance.now() - started, changed_db: changes > 0, size_after: 0, served_by: "oron-vercel-fixture" },
    };
  }

  private totalChanges() {
    return Number((this.database.prepare("SELECT total_changes() AS total").get() as { total: number }).total);
  }

  async first<T = Row>(column?: string): Promise<T | null> {
    const row = this.execute<Row>().results[0];
    if (!row) return null;
    if (column === undefined) return row as T;
    if (!(column in row)) throw new Error("D1_ERROR: Column not found");
    return row[column] as T;
  }
  async all<T = Row>(): Promise<Result<T>> { return this.execute<T>(); }
  async run<T = Row>(): Promise<Result<T>> { return this.execute<T>(); }
  async raw<T = unknown[]>(): Promise<T[]> { return this.execute<Row>().results.map(row => Object.values(row)) as T[]; }
}

export function createFixtureD1(schema: string, seed: (database: DatabaseSync) => void): D1Database {
  const database = new DatabaseSync(":memory:");
  database.exec(schema.replaceAll("--> statement-breakpoint", ""));
  seed(database);
  const binding = {
    prepare: (sql: string) => new FixtureStatement(database, sql),
    async batch(statements: FixtureStatement[]) {
      database.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map(statement => statement.execute());
        database.exec("COMMIT");
        return results;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
    async exec(sql: string) {
      const started = performance.now();
      database.exec(sql);
      return { count: sql.split(";").filter(part => part.trim()).length, duration: performance.now() - started };
    },
    withSession() { return binding; },
    async dump(): Promise<ArrayBuffer> { throw new Error("The fixture database cannot be exported."); },
  };
  return binding as unknown as D1Database;
}
