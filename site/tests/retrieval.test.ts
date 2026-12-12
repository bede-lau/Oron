import type { Data } from "../lib/oron/store";
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { registerHooks } from "node:module";

const testEnv: Data = {};
(globalThis as unknown as Data).__oronRetrievalTestEnv = testEnv;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:workers")
      return { url: "oron-retrieval:env", shortCircuit: true };
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === "oron-retrieval:env")
      return {
        format: "module",
        source: "export const env=globalThis.__oronRetrievalTestEnv;",
        shortCircuit: true,
      };
    return next(url, context);
  },
});

const {
  hydrateLegacySourceFallback,
  loadChatSources,
  shouldRetrieveKnowledge,
} = await import("../lib/oron/retrieval.ts");

type Statement = {
  bind: (...values: SQLInputValue[]) => Statement;
  first: () => Promise<Data | null>;
  all: () => Promise<{ results: Data[] }>;
};

function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(":memory:");
  const queries: string[] = [];
  const reads: { sql: string; values: SQLInputValue[] }[] = [];
  let beforeRead: ((sql: string, values: SQLInputValue[]) => void) | undefined;
  t.after(() => sqlite.close());
  sqlite.exec(
    "CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER)",
  );
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => {
    if (!values.length) queries.push(sql);
    return {
      bind: (...bound) => prepare(sql, bound),
      first: async () => sqlite.prepare(sql).get(...values) as Data | null,
      all: async () => {
        reads.push({ sql, values });
        beforeRead?.(sql, values);
        return { results: sqlite.prepare(sql).all(...values) as Data[] };
      },
    };
  };
  testEnv.DB = { prepare };
  const insert = (id: string, data: Data, owner = "owner", updatedAt = 1) =>
    sqlite
      .prepare("INSERT INTO records VALUES(?,?,?,?,?,?)")
      .run(id, owner, "source", JSON.stringify(data), 1, updatedAt);
  return {
    insert, queries, reads, sqlite,
    onRead(callback?: (sql: string, values: SQLInputValue[]) => void) {
      beforeRead = callback;
    },
  };
}

test("chat source loading projects all source metadata without reading bodies", async (t) => {
  const { insert, queries } = fixture(t);
  insert("indexed", {
    title: "Indexed source",
    content: "INDEXED_PRIVATE_BODY",
    captureKey: "captures/indexed",
    status: "ready",
    revision: 1,
    docSyncToken: "current",
  });
  insert("legacy", {
    title: "Legacy source",
    content: "LEGACY_PRIVATE_BODY",
    status: "ready",
    revision: 1,
  });

  const sources = await loadChatSources("owner");
  const indexed = sources.find((source) => source.id === "indexed")!;
  const legacy = sources.find((source) => source.id === "legacy")!;
  assert.equal(indexed.content, undefined);
  assert.equal(indexed.captureKey, undefined);
  assert.equal(legacy.content, undefined);
  assert.equal(
    queries.filter((sql) => sql.startsWith("SELECT * FROM records")).length,
    0,
    "chat source state does not hydrate any aggregate body",
  );
});

test("source metadata is owner-scoped and has no revoked or expired bodies", async (t) => {
  const { insert } = fixture(t);
  insert("active", { content: "ACTIVE", status: "ready", revision: 1 });
  insert("revoked", { content: "REVOKED", status: "revoked", revision: 1 });
  insert("expired", { content: "EXPIRED", status: "ready", revision: 1, expiresAt: 1 });
  insert("foreign", { content: "FOREIGN", status: "ready", revision: 1 }, "other");
  const sources = await loadChatSources("owner");
  assert.equal(sources.find((source) => source.id === "active")?.content, undefined);
  assert.equal(sources.find((source) => source.id === "revoked")?.content, undefined);
  assert.equal(sources.find((source) => source.id === "expired")?.content, undefined);
  assert.equal(sources.some((source) => source.id === "foreign"), false);
});

test("fallback hydrates only eligible, current parents using the existing predicate", async (t) => {
  const { insert, sqlite } = fixture(t);
  insert("indexed", { content: "INDEXED_BODY", status: "ready", revision: 1, docSyncToken: "one" });
  insert("legacy", { content: "LEGACY_BODY", status: "ready", revision: 1 });
  insert("mail", { provider: "gmail", content: "MAIL_BODY", status: "ready", revision: 1 });
  insert("revoked", { content: "REVOKED", status: "revoked", revision: 1 });
  insert("expired", { content: "EXPIRED", status: "ready", revision: 1, expiresAt: 1 });
  const scoped = await loadChatSources("owner");

  const fallback = await hydrateLegacySourceFallback("owner", scoped, [{ sourceId: "indexed" }]);
  assert.deepEqual(fallback.map((source) => source.id), ["legacy", "mail"]);
  assert.equal(fallback.find((source) => source.id === "legacy")?.content, "LEGACY_BODY");
  assert.deepEqual(
    (await hydrateLegacySourceFallback("owner", scoped, [], { selectedSourceIds: ["indexed"], liveMailbox: true })).map((source) => source.id),
    ["indexed", "legacy"],
  );
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='legacy'").run();
  assert.deepEqual(
    (await hydrateLegacySourceFallback("owner", scoped, [{ sourceId: "indexed" }])).map((source) => source.id),
    ["mail"],
    "a changed parent cannot supply a fallback body",
  );
});

test("fallback batches hydration without dropping older or explicitly selected sources", async (t) => {
  const { insert } = fixture(t);
  for (let index = 1; index <= 5; index++) {
    insert(`legacy-${index}`, { content: `LEGACY_${index}`, status: "ready", revision: 1 });
    insert(`indexed-${index}`, { content: `INDEXED_${index}`, status: "ready", revision: 1, docSyncToken: `sync-${index}` });
  }
  const scoped = await loadChatSources("owner");
  const legacy = await hydrateLegacySourceFallback("owner", scoped, [{ sourceId: "indexed-1" }]);
  assert.deepEqual(legacy.map((source) => source.id), ["legacy-1", "legacy-2", "legacy-3", "legacy-4", "legacy-5"]);
  assert.equal(legacy.at(-1)?.content, "LEGACY_5", "the fifth legacy source remains available after batched hydration");

  const selectedIds = ["indexed-1", "indexed-2", "indexed-3", "indexed-4", "indexed-5"];
  const selectedScoped = scoped.filter((source) => selectedIds.includes(source.id));
  const selected = await hydrateLegacySourceFallback("owner", selectedScoped, [], { selectedSourceIds: selectedIds });
  assert.deepEqual(selected.map((source) => source.id), selectedIds);
  assert.equal(selected.at(-1)?.content, "INDEXED_5", "explicitly selected fallback sources are not capped at four");
});

test("legacy body batches preserve owner, generation, exact scope and input order across the boundary", async (t) => {
  const { insert, reads, sqlite } = fixture(t);
  for (let index = 0; index < 129; index++) {
    insert(`note-${index}`, { status: "ready", revision: 1, content: `Exact body ${index}` }, "owner", index);
  }
  for (const id of ["changed-revision", "revoked", "expired"]) {
    insert(id, { status: "ready", revision: 1, content: "Must not appear in an answer" });
  }
  insert("changed-nonce", { status: "ready", revision: 1, docSyncToken: "old", content: "Old indexed evidence" });
  insert("foreign", { status: "ready", revision: 1, content: "Foreign evidence" }, "foreign-owner");
  sqlite.prepare("INSERT INTO records VALUES (?,?,?, ?,?,?)")
    .run("wrong-kind", "owner", "artifact", JSON.stringify({ status: "ready", revision: 1 }), 1, 1);

  const scoped = await loadChatSources("owner");
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.revision',2) WHERE id='changed-revision'").run();
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.accessStatus','revoked') WHERE id='revoked'").run();
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.expiresAt',1) WHERE id='expired'").run();
  sqlite.prepare("UPDATE records SET data=json_set(data,'$.docSyncToken','new') WHERE id='changed-nonce'").run();

  const notes = scoped.filter((record) => record.id.startsWith("note-")).reverse();
  const ordered = [
    notes[1], notes[0], notes[1], ...notes.slice(2),
    ...scoped.filter((record) => !record.id.startsWith("note-")),
    { ...notes[0], id: "foreign" },
    { ...notes[0], id: "wrong-kind" },
  ];
  const hydrated = await hydrateLegacySourceFallback("owner", ordered, [], {
    selectedSourceIds: ordered.map((entry) => entry.id),
  });
  assert.deepEqual(hydrated.map((entry) => entry.id), [notes[1], notes[0], notes[1], ...notes.slice(2)].map((entry) => entry.id));
  assert.deepEqual(hydrated.slice(0, 3).map((entry) => entry.content), ["Exact body 1", "Exact body 0", "Exact body 1"]);
  assert.notEqual(hydrated[0], hydrated[2], "duplicate requests keep the original independent object identity");

  const statements = reads.filter(({ sql }) => sql.includes("requested_legacy_sources"));
  assert.deepEqual(statements.map(({ values }) => JSON.parse(String(values[0])).length), [63, 64, 8]);
  const [{ sql, values }] = statements;
  const plan = sqlite.prepare("EXPLAIN QUERY PLAN " + sql).all(...values).map((row) => String(row.detail)).join("\n");
  assert.match(plan, /SEARCH s .*sqlite_autoindex_records_1 \(id=\?\)/);
});

test("oversized source-body results split without dropping rows and unrelated database errors propagate", async (t) => {
  const { insert, reads, onRead } = fixture(t);
  for (let index = 0; index < 8; index++) insert(`source-${index}`, { status: "ready", content: `Body ${index}` }, "owner", index);
  const scoped = await loadChatSources("owner");
  onRead((sql, values) => {
    if (sql.includes("requested_legacy_sources") && JSON.parse(String(values[0])).length > 3) {
      throw new Error("D1_ERROR: D1 query result exceeded the maximum response size limit of 50 MB");
    }
  });
  const hydrated = await hydrateLegacySourceFallback("owner", scoped, []);
  assert.deepEqual(hydrated.map((entry) => entry.id), scoped.map((entry) => entry.id));
  assert.deepEqual(reads.filter(({ sql }) => sql.includes("requested_legacy_sources"))
    .map(({ values }) => JSON.parse(String(values[0])).length), [8, 4, 2, 2, 4, 2, 2]);

  const failure = new Error("fixture unrelated database failure");
  onRead(() => { throw failure; });
  await assert.rejects(hydrateLegacySourceFallback("owner", scoped, []), (error) => error === failure);
});

test("retrieval gate skips only standalone acknowledgements and trivial exact replies", () => {
  for (const message of ["Hi!", "Thank you.", "Reply with exactly: OK.", 'Reply with exactly: "Acknowledged"'])
    assert.equal(shouldRetrieveKnowledge(message), false, message);
  for (const [message, options] of [
    ["Thanks, what did I decide?", {}],
    ["Reply with exactly: the budget", {}],
    ["Hello", { sourceIds: ["source"] }],
    ["OK", { hasAttachments: true }],
    ["Yes", {}],
  ] as const)
    assert.equal(shouldRetrieveKnowledge(message, options), true, message);
});
