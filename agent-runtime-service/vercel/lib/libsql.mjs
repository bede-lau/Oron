/** The only module that opens the hosted store. Loaded on first use, never at build or when closed. */
export async function openHostedSql({ url, token }) {
  const { createClient } = await import("@libsql/client/web");
  const client = createClient({ url, authToken: token, intMode: "number" });
  return {
    async execute(sql, args) {
      const result = await client.execute({ sql, args });
      return { rowsAffected: result.rowsAffected, rows: result.rows };
    },
  };
}
