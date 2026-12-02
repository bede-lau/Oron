/** Local disposable SQLite file for tests and two-instance checks. The composition refuses it on Vercel. */
export async function openFixtureSql({ path }) {
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(path, { timeout: 5_000 });
  database.exec("PRAGMA journal_mode = WAL");
  return {
    async execute(sql, args) {
      const statement = database.prepare(sql);
      if (/^\s*SELECT/i.test(sql)) return { rowsAffected: 0, rows: statement.all(...args) };
      return { rowsAffected: Number(statement.run(...args).changes), rows: [] };
    },
  };
}
