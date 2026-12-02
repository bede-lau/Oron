// A synthetic libSQL server for tests: the Hrana v2 JSON pipeline that `@libsql/client/web` speaks, answered
// from an in-memory SQLite database. Only what the executor's store sends is implemented.
export function hranaPipeline(sqlite, body) {
  const value = item => item.type === 'null' ? null : item.type === 'integer' ? Number(item.value) : item.type === 'float' ? item.value : item.type === 'text' ? item.value : (() => { throw Error('unsupported argument'); })();
  const cell = item => item === null ? { type: 'null' } : typeof item === 'number' && Number.isInteger(item) ? { type: 'integer', value: String(item) } : typeof item === 'bigint' ? { type: 'integer', value: String(item) } : typeof item === 'number' ? { type: 'float', value: item } : { type: 'text', value: String(item) };
  const results = body.requests.map(request => {
    try {
      if (request.type === 'close') return { type: 'ok', response: { type: 'close' } };
      if (request.type !== 'execute') throw Error('unsupported request ' + request.type);
      const statement = sqlite.prepare(request.stmt.sql), args = (request.stmt.args || []).map(value);
      const reads = statement.columns().length > 0;
      const rows = reads ? statement.all(...args) : [], done = reads ? { changes: 0, lastInsertRowid: 0 } : statement.run(...args);
      const cols = statement.columns().map(column => ({ name: column.name, decltype: column.type ?? null }));
      return { type: 'ok', response: { type: 'execute', result: { cols, rows: rows.map(row => cols.map(column => cell(row[column.name]))), affected_row_count: Number(done.changes), last_insert_rowid: String(done.lastInsertRowid), replication_index: null } } };
    } catch (error) { return { type: 'error', error: { message: String(error.message), code: 'SQLITE_ERROR' } }; }
  });
  return { baton: null, base_url: null, results };
}
