/**
 * A SQL port whose every statement, reads included, travels as `POST /v2/pipeline` through a `fetch` it is
 * given, the way the libSQL web client reaches a hosted database. The "server" is a libSQL engine in memory,
 * reached through `serve`. Statements cross by reference so values keep their types.
 */
import { createClient } from '@libsql/client';
import type { SqlPort, SqlResult, SqlStatement } from '../lib/host/persistence/libsql-d1';

export const SQL_ORIGIN = 'https://synthetic-sql.example.test';
type Call = { run: () => Promise<unknown>; result?: unknown };

export function createFetchSqlStore() {
  const engine = createClient({ url: ':memory:' });
  const calls = new Map<string, Call>();
  let requests = 0;
  /** Answers one pipeline request. The test's `fetch` interceptor routes `SQL_ORIGIN` here. */
  async function serve(method: string, body: string): Promise<Response> {
    requests += 1;
    if (method !== 'POST') return new Response('method', { status: 405 });
    const call = calls.get(JSON.parse(body).call);
    if (!call) return new Response('unknown', { status: 400 });
    call.result = await call.run();
    return Response.json({ ok: true });
  }
  function port(transport: typeof fetch): SqlPort {
    async function send<T>(run: () => Promise<T>): Promise<T> {
      const id = crypto.randomUUID(), call: Call = { run };
      calls.set(id, call);
      try {
        const response = await transport(`${SQL_ORIGIN}/v2/pipeline`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call: id }) });
        if (!response.ok) throw new Error(`pipeline ${response.status}`);
        return call.result as T;
      } finally { calls.delete(id); }
    }
    return {
      execute: (statement: SqlStatement) => send(() => engine.execute(statement) as unknown as Promise<SqlResult>),
      batch: (statements: SqlStatement[], mode: 'write') => send(() => engine.batch(statements, mode) as unknown as Promise<SqlResult[]>),
      executeMultiple: (sql: string) => send(() => engine.executeMultiple(sql)),
    };
  }
  return { serve, port, get requests() { return requests; } };
}
