/**
 * The D1 binding contract over a libSQL (Turso) primary. Constraints are recorded in docs/vercel-runtime/PERSISTENCE.md:
 * the port must be a primary connection (no embedded or read replica), `batch` is one write transaction, and
 * `meta.changes` is the statement's own change count, corrected for RETURNING where the driver reports none.
 * Only the hosted synthetic mode of the Vercel composition binds it, behind the restore gate.
 */
import { storeCall } from "./store-error";

type Row = Record<string, unknown>;
export type SqlArg = null | string | number | bigint | Uint8Array;
export type SqlStatement = { sql: string; args: SqlArg[] };
export type SqlResult = { columns: string[]; rows: ArrayLike<ArrayLike<unknown>>; rowsAffected: number; lastInsertRowid?: bigint | number };
/** Satisfied structurally by the `@libsql/client` Client. */
export interface SqlPort {
  execute(statement: SqlStatement): Promise<SqlResult>;
  batch(statements: SqlStatement[], mode: "write"): Promise<SqlResult[]>;
  executeMultiple(sql: string): Promise<void>;
}
type Meta = { changes: number; last_row_id: number; rows_read: number; rows_written: number; duration: number; changed_db: boolean; size_after: number; served_by: string };
type Result<T = Row> = { success: true; results: T[]; meta: Meta };

function bindable(value: unknown): SqlArg {
  if (value === undefined) throw new TypeError("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError("D1_TYPE_ERROR: Unsupported bind value");
}

const WRITE_RETURNING = /^\s*(?:with\b[\s\S]*?\b)?(?:insert|update|delete|replace)\b[\s\S]*\breturning\b/i;

function shape<T>(statement: SqlStatement, result: SqlResult, started: number): Result<T> {
  const results: Row[] = [];
  for (let index = 0; index < result.rows.length; index += 1) {
    const source = result.rows[index], row: Row = {};
    result.columns.forEach((column, position) => { row[column] = source[position]; });
    results.push(row);
  }
  // The driver reports no affected rows for a write that returns them; each returned row is one written row.
  const changes = result.rowsAffected || (WRITE_RETURNING.test(statement.sql) ? results.length : 0);
  return {
    success: true,
    results: results as T[],
    meta: { changes, last_row_id: Number(result.lastInsertRowid ?? 0), rows_read: results.length, rows_written: changes, duration: performance.now() - started, changed_db: changes > 0, size_after: 0, served_by: "libsql-primary" },
  };
}

class LibsqlStatement {
  private readonly port: SqlPort;
  readonly statement: SqlStatement;
  constructor(port: SqlPort, sql: string, args: SqlArg[] = []) {
    this.port = port;
    this.statement = { sql, args };
  }
  bind(...values: unknown[]) { return new LibsqlStatement(this.port, this.statement.sql, values.map(bindable)); }
  private async execute<T = Row>(): Promise<Result<T>> {
    const started = performance.now();
    return shape<T>(this.statement, await storeCall("database", () => this.port.execute(this.statement)), started);
  }
  async first<T = Row>(column?: string): Promise<T | null> {
    const row = (await this.execute<Row>()).results[0];
    if (!row) return null;
    if (column === undefined) return row as T;
    if (!(column in row)) throw new Error("D1_ERROR: Column not found");
    return row[column] as T;
  }
  all<T = Row>() { return this.execute<T>(); }
  run<T = Row>() { return this.execute<T>(); }
  async raw<T = unknown[]>(): Promise<T[]> { return (await this.execute<Row>()).results.map(row => Object.values(row)) as T[]; }
}

export function createLibsqlD1(port: SqlPort): D1Database {
  const binding = {
    prepare: (sql: string) => new LibsqlStatement(port, sql),
    async batch(statements: LibsqlStatement[]) {
      if (!statements.length) return [];
      const started = performance.now();
      const results = await storeCall("database", () => port.batch(statements.map(item => item.statement), "write"));
      return results.map((result, index) => shape(statements[index].statement, result, started));
    },
    async exec(sql: string) {
      const started = performance.now();
      await storeCall("database", () => port.executeMultiple(sql));
      return { count: sql.split(";").filter(part => part.trim()).length, duration: performance.now() - started };
    },
    // Every read goes to the primary, so a session adds nothing and a lease is always read after its write.
    withSession() { return binding; },
    async dump(): Promise<ArrayBuffer> { throw new Error("Use the export rehearsal; a raw dump is not supported."); },
  };
  return binding as unknown as D1Database;
}
