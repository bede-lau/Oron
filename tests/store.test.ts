import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { env } from "cloudflare:workers";
import { listSourceMetadata } from "../lib/oron/store.ts";

test("source metadata is projected in D1 without captured content or object keys", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
  sqlite.prepare("INSERT INTO records VALUES (?,?,?,?,?,?)").run("source-1", "owner", "source", JSON.stringify({ title: "Large source", content: "x".repeat(60_000), captureKey: "captures/private", status: "ready", url: "https://example.test" }), 1, 1);
  const database = {
    prepare(sql: string) {
      return {
        bind: (...values: (string | number)[]) => ({ all: async () => ({ results: sqlite.prepare(sql).all(...values) }) }),
      };
    },
  } as unknown as D1Database;
  (env as { DB?: D1Database }).DB = database;
  const sources = await listSourceMetadata("owner");
  assert.deepEqual(sources.map(({ title, status, url }) => ({ title, status, url })), [{ title: "Large source", status: "ready", url: "https://example.test" }]);
  assert.ok(!JSON.stringify(sources).includes("captures/private"));
  assert.ok(JSON.stringify(sources).length < 500, "the 60 KB captured body must not leave D1");
  delete (env as { DB?: D1Database }).DB;
});
