import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { actionsStore, ActionError, type ActionConnection } from "../lib/oron/actions-store.ts";
import type { ActionPayload, ActionProviderReceipt, ActionReconcileOptions, ActionRecord } from "../lib/oron/action-types.ts";

type SqlValue = string | number | null;

function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec("CREATE TABLE records (id TEXT PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL); CREATE TABLE keys (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)");
  const prepare = (sql: string, values: SqlValue[] = []) => ({
    bind: (...bound: SqlValue[]) => prepare(sql, bound),
    first: async <T>() => (sqlite.prepare(sql).get(...values) ?? null) as T | null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  const database = {
    prepare,
    batch: async (statements: Array<ReturnType<typeof prepare>>) => {
      sqlite.exec("BEGIN");
      try {
        const result = [];
        for (const statement of statements) result.push(await statement.run());
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
  const setConnection = (revision = "1") => sqlite.prepare("INSERT INTO keys VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").run("settings:owner", JSON.stringify({ actionConnectionRevision: revision }), 1);
  const insert = (id: string, kind: string, data: unknown, owner = "owner", timestamp = 1) => sqlite.prepare("INSERT INTO records VALUES (?,?,?,?,?,?)").run(id, owner, kind, JSON.stringify(data), timestamp, timestamp);
  setConnection();
  return { sqlite, database, setConnection, insert };
}

const email: ActionPayload = { kind: "email", to: "ada@example.test", subject: "Review", body: "Please review the proposal." };
const receipt: ActionProviderReceipt = { provider: "gmail", externalId: "message-1", url: "https://mail.google.com/mail/u/0/#all/message-1", verified: true, detail: "Email sent and verified." };

test('calendar lookup connection is checked atomically before keyed draft creation and reuse',async t=>{
  const {database,sqlite,insert}=fixture(t);insert('calendar-chat','conversation',{title:'Calendar'});
  const store=actionsStore(database,{connection:async()=>connection(),execute:async()=>receipt,reconcile:async()=>receipt});
  const context={conversationId:'calendar-chat',idempotencyKey:'lookup-guard',lookupConnectionGuard:{field:'googleAccessToken' as const,value:'original-token'}};
  await assert.rejects(store.create('owner',email,context),/Source context changed/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='action'").get()?.count,0);
  sqlite.prepare("UPDATE keys SET value=? WHERE key='settings:owner'").run(JSON.stringify({googleAccessToken:'original-token'}));
  const created=await store.create('owner',email,context);
  assert.ok(!JSON.stringify(created).includes('original-token'),'transient credentials must not be persisted');
  sqlite.prepare("UPDATE keys SET value=? WHERE key='settings:owner'").run(JSON.stringify({googleAccessToken:'different-account'}));
  await assert.rejects(store.create('owner',email,context),/Source context changed/);
});

test('cancellation generation includes matching actions outside the capped recent-action list',async t=>{
  const {database,insert}=fixture(t);insert('calendar-chat','conversation',{title:'Calendar'});
  const store=actionsStore(database,{connection:async()=>connection(),execute:async()=>receipt,reconcile:async()=>receipt});
  const first=await store.create('owner',email,{conversationId:'calendar-chat',idempotencyKey:'generation-0'});
  await store.cancel('owner',first.id);
  for(let i=0;i<105;i++)insert('other-'+i,'action',{payload:{...email,subject:'Other '+i},conversationId:'other-chat',status:'draft',revision:1},'owner',Date.now()+10000+i);
  assert.equal((await store.list('owner')).some(action=>action.id===first.id),false);
  assert.equal(await store.cancelledGeneration('owner','calendar-chat',email),1);
  const unkeyed=await store.create('owner',email,{conversationId:'calendar-chat'});
  await store.cancel('owner',unkeyed.id);
  assert.equal(await store.cancelledGeneration('owner','calendar-chat',email),1,'an unrelated manual cancellation must not advance the keyed lineage');
  const next=await store.create('owner',email,{conversationId:'calendar-chat',idempotencyKey:'generation-1'});
  assert.notEqual(next.id,first.id);assert.equal(next.status,'draft');
});

test('cancellation generation remains bound to the initial payload after an edit',async t=>{
  const {database,insert}=fixture(t);insert('calendar-chat','conversation',{title:'Calendar'});
  const store=actionsStore(database,{connection:async()=>connection(),execute:async()=>receipt,reconcile:async()=>receipt});
  const first=await store.create('owner',email,{conversationId:'calendar-chat',idempotencyKey:'generation-edit'});
  const changedPayload={...email,subject:'Changed'};
  const edited=await store.edit('owner',first.id,first.revision,changedPayload);
  await store.cancel('owner',edited.id);

  assert.equal(await store.cancelledGeneration('owner','calendar-chat',email),1);
  assert.equal(await store.cancelledGeneration('owner','calendar-chat',changedPayload),0);
});

test('calendar lookup token guards block inspect and approval after the connected account changes',async t=>{
  const {database,sqlite,insert}=fixture(t);insert('calendar-chat','conversation',{title:'Calendar'});
  const calendarConnection=async()=>({...connection(),target:{id:'calendar-account',title:'Calendar account',url:'https://calendar.google.com/calendar/u/0/r',type:'account' as const}});
  const store=actionsStore(database,{connection:calendarConnection,execute:async()=>receipt,reconcile:async()=>receipt});
  const settings=(token:string)=>JSON.stringify({actionConnectionRevision:'1',googleAccessToken:token});
  sqlite.prepare("UPDATE keys SET value=? WHERE key='settings:owner'").run(settings('lookup-token-a'));
  const guard={field:'googleAccessToken' as const,value:'lookup-token-a'};
  const context={conversationId:'calendar-chat',lookupConnectionGuard:guard};
  const inspectDraft=await store.create('owner',email,{...context,idempotencyKey:'inspect-account'});
  const approveDraft=await store.create('owner',email,{...context,idempotencyKey:'approve-account'});
  assert.equal(JSON.stringify(inspectDraft).includes('lookup-token-a'),false);

  const inspected=await store.inspect('owner',approveDraft.id,approveDraft.revision);
  sqlite.prepare("UPDATE keys SET value=? WHERE key='settings:owner'").run(settings('lookup-token-b'));
  await assert.rejects(store.inspect('owner',inspectDraft.id,inspectDraft.revision),error=>error instanceof ActionError&&error.status===409);
  await assert.rejects(store.approve('owner',approveDraft.id,inspected.revision),error=>error instanceof ActionError&&error.status===409);
});

function connection(): ActionConnection {
  return { fingerprint: "owner-google-connection-v1", guards: [{ path: "$.actionConnectionRevision", value: "1" }] };
}

function dependencies(overrides: Partial<{
  connection: (owner: string, payload: ActionPayload) => Promise<ActionConnection>;
  execute: (owner: string, payload: ActionPayload, executionId: string, current: ActionConnection) => Promise<ActionProviderReceipt>;
  reconcile: (owner: string, payload: ActionPayload, executionId: string, current: ActionConnection, options?: ActionReconcileOptions) => Promise<ActionProviderReceipt | null>;
  now: () => number;
}> = {}) {
  return {
    connection: overrides.connection ?? (async () => connection()),
    execute: overrides.execute ?? (async () => receipt),
    reconcile: overrides.reconcile ?? (async () => receipt),
    now: overrides.now ?? (() => 1_000),
  };
}

test("actions require a current exact approval and enforce owner isolation", async t => {
  const { database } = fixture(t);
  let sends = 0;
  const store = actionsStore(database, dependencies({ execute: async () => { sends++; return receipt; } }));
  const action = await store.create("owner", email);

  await assert.rejects(store.execute("owner", action.id, action.revision), ActionError);
  await assert.rejects(store.get("other", action.id), /not found/);
  await assert.rejects(store.approve("other", action.id, action.revision), /not found/);
  assert.equal(sends, 0);

  const approved = await store.approve("owner", action.id, action.revision);
  await assert.rejects(store.execute("owner", action.id, action.revision), /changed/);
  await assert.rejects(store.execute("other", action.id, approved.revision), /not found/);
  assert.equal(sends, 0);
});

test("concurrent keyed creates for the same conversation and payload reuse one draft", async t => {
  const { database, sqlite } = fixture(t);
  sqlite.prepare("INSERT INTO records VALUES (?,?,?,?,?,?)").run("conversation-1", "owner", "conversation", "{}", 1, 1);
  const store = actionsStore(database, dependencies());
  const context = { conversationId: "conversation-1", idempotencyKey: "a".repeat(64) };
  const [first, retry] = await Promise.all([
    store.create("owner", email, context),
    store.create("owner", email, context),
  ]);

  assert.equal(first.id, retry.id);
  assert.equal(first.status, "draft");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE owner='owner' AND kind='action'").get()?.count, 1);
  assert.equal((await store.list("owner")).length, 1);
  assert.equal(first.id.includes(context.idempotencyKey), false);
});

test("different idempotency keys and unkeyed manual creates remain distinct", async t => {
  const { database, sqlite } = fixture(t);
  sqlite.prepare("INSERT INTO records VALUES (?,?,?,?,?,?)").run("conversation-1", "owner", "conversation", "{}", 1, 1);
  const store = actionsStore(database, dependencies());
  const first = await store.create("owner", email, { conversationId: "conversation-1", idempotencyKey: "key-one" });
  const second = await store.create("owner", email, { conversationId: "conversation-1", idempotencyKey: "key-two" });
  const manualOne = await store.create("owner", email, { conversationId: "conversation-1" });
  const manualTwo = await store.create("owner", email, { conversationId: "conversation-1" });

  assert.equal(new Set([first.id, second.id, manualOne.id, manualTwo.id]).size, 4);
  assert.equal((await store.list("owner")).length, 4);
  assert.equal("idempotencyKey" in manualOne, false);
});

test("keyed retries recheck provenance and never recreate a cancelled action", async t => {
  const { database, insert, sqlite } = fixture(t);
  sqlite.prepare("INSERT INTO records VALUES (?,?,?,?,?,?)").run("conversation-1", "owner", "conversation", "{}", 1, 1);
  insert("source", "source", { status: "ready", accessStatus: "available", revision: 1 });
  const store = actionsStore(database, dependencies());
  const context = { conversationId: "conversation-1", idempotencyKey: "same-key", sourceRevisions: [{ id: "source", revision: 1 }] };
  const draft = await store.create("owner", email, context);
  sqlite.prepare("UPDATE records SET data=json_set(data, '$.status', 'revoked') WHERE kind='source' AND id='source'").run();

  await assert.rejects(store.create("owner", email, context), /source context changed|fresh action draft/i);
  await store.cancel("owner", draft.id);
  // Even if the source is restored, a retry cannot turn the cancelled record
  // back into an actionable draft.
  sqlite.prepare("UPDATE records SET data=json_set(data, '$.status', 'ready', '$.accessStatus', 'available') WHERE kind='source' AND id='source'").run();
  await assert.rejects(store.create("owner", email, context), /cancelled/i);
  assert.equal((await store.get("owner", draft.id)).status, "cancelled");
});

test("editing or tampering with an approved action invalidates the approval", async t => {
  const { database, sqlite } = fixture(t);
  let sends = 0;
  const store = actionsStore(database, dependencies({ execute: async () => { sends++; return receipt; } }));
  const draft = await store.create("owner", email);
  const approved = await store.approve("owner", draft.id, draft.revision);
  const edited = await store.edit("owner", draft.id, approved.revision, { ...email, body: "Revised body" });
  assert.equal(edited.status, "draft");
  assert.equal(edited.approval, undefined);
  await assert.rejects(store.execute("owner", draft.id, edited.revision), /approval/);

  const again = await store.approve("owner", draft.id, edited.revision);
  sqlite.prepare("UPDATE records SET data=json_set(data, '$.payload.body', ?) WHERE id=?").run("Unreviewed body", draft.id);
  await assert.rejects(store.execute("owner", draft.id, again.revision), /approval/);
  assert.equal(sends, 0);
});

test("approval expires before any provider mutation", async t => {
  const { database } = fixture(t);
  let clock = 1_000;
  let sends = 0;
  const store = actionsStore(database, dependencies({ now: () => clock, execute: async () => { sends++; return receipt; } }));
  const draft = await store.create("owner", email);
  const approved = await store.approve("owner", draft.id, draft.revision);
  clock = approved.approval!.expiresAt;
  await assert.rejects(store.execute("owner", draft.id, approved.revision), /approval/);
  assert.equal(sends, 0);
});

test("only one concurrent execute claims the approval and a verified receipt is persisted", async t => {
  const { database } = fixture(t);
  let releaseConnection!: () => void;
  const waitForBoth = new Promise<void>(resolve => { releaseConnection = resolve; });
  let connectionCalls = 0;
  let gateConnections = false;
  let releaseSend!: () => void;
  const waitForSend = new Promise<void>(resolve => { releaseSend = resolve; });
  let sends = 0;
  const store = actionsStore(database, dependencies({
    connection: async () => { connectionCalls++; if (gateConnections) { if (connectionCalls >= 2) releaseConnection(); await waitForBoth; } return connection(); },
    execute: async () => { sends++; await waitForSend; return receipt; },
  }));
  const draft = await store.create("owner", email);
  const approved = await store.approve("owner", draft.id, draft.revision);
  // Approval itself consumes one connection call; only block the two execute calls.
  connectionCalls = 0;
  gateConnections = true;
  const first = store.execute("owner", draft.id, approved.revision);
  const second = store.execute("owner", draft.id, approved.revision);
  await new Promise(resolve => setImmediate(resolve));
  releaseSend();
  const results = await Promise.allSettled([first, second]);
  assert.equal(sends, 1);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(results.filter(result => result.status === "rejected").length, 1);
  const saved = await store.get("owner", draft.id);
  assert.equal(saved.status, "succeeded");
  assert.deepEqual(saved.receipt, receipt);
  assert.equal(saved.executionId, approved.approval!.id);
});

test("an uncertain provider outcome is reconciliation-only and is never resent", async t => {
  const { database } = fixture(t);
  let sends = 0;
  let reads = 0;
  const store = actionsStore(database, dependencies({
    execute: async () => { sends++; throw new Error("connection closed after send"); },
    reconcile: async () => { reads++; return null; },
  }));
  const draft = await store.create("owner", email);
  const approved = await store.approve("owner", draft.id, draft.revision);
  const uncertain = await store.execute("owner", draft.id, approved.revision);
  assert.equal(uncertain.status, "unknown");
  await assert.rejects(store.execute("owner", draft.id, uncertain.revision), /approval/);
  const checked = await store.reconcile("owner", draft.id);
  assert.equal(checked.status, "unknown");
  assert.equal(sends, 1);
  assert.equal(reads, 1);
});

test("Google Tasks writes and recovery use the approved list even after the default changes", async t => {
  const { database } = fixture(t);
  const task = { kind: "task", title: "Review slides", notes: "", due: null, taskListId: "@default" } as const;
  const taskReceipt: ActionProviderReceipt = {
    provider: "tasks", externalId: "task-one", url: "https://tasks.google.com/task/task-one",
    verified: true, detail: "Exact task verified.",
  };
  const listReads: string[] = [], writeLists: string[] = [], recoveryLists: string[] = [];
  let defaultList = "approved-list";
  let recoveryAccount = "owner@example.test";
  const store = actionsStore(database, dependencies({
    connection: async (_owner, payload) => {
      assert.equal(payload.kind, "task");
      listReads.push(payload.taskListId);
      const id = payload.taskListId === "@default" ? defaultList : payload.taskListId;
      return { ...connection(), accountId: recoveryAccount,
        target: { id, title: "Private task list", url: "https://tasks.google.com/", type: "account" } };
    },
    execute: async (_owner, payload) => {
      assert.equal(payload.kind, "task");
      writeLists.push(payload.taskListId);
      defaultList = "other-list";
      throw new Error("Lost acknowledgement after Google accepted the write");
    },
    reconcile: async (_owner, payload) => {
      assert.equal(payload.kind, "task");
      recoveryLists.push(payload.taskListId);
      return taskReceipt;
    },
  }));
  const draft = await store.create("owner", task);
  const reviewed = await store.inspect("owner", draft.id, draft.revision);
  const uncertain = await store.confirmAndExecute("owner", draft.id, reviewed.revision);
  assert.equal(uncertain.status, "unknown");
  assert.deepEqual(writeLists, ["approved-list"]);
  assert.equal(uncertain.payload.kind === "task" && uncertain.payload.taskListId, "@default");
  recoveryAccount = "peer@example.test";
  await assert.rejects(store.reconcile("owner", draft.id), /Reconnect the same account/);
  assert.deepEqual(recoveryLists, []);
  recoveryAccount = "owner@example.test";
  const recovered = await store.reconcile("owner", draft.id);
  assert.equal(recovered.status, "succeeded");
  assert.deepEqual(recovered.receipt, taskReceipt);
  assert.equal(listReads.at(-1), "approved-list");
  assert.deepEqual(recoveryLists, ["approved-list"]);
  assert.deepEqual(writeLists, ["approved-list"]);
});

test("a partial unverified receipt persists as unknown and is supplied to reconciliation without another send", async t => {
  const { database } = fixture(t);
  const partial: ActionProviderReceipt = { provider: "gmail", externalId: "1a1476f0c469b515", url: "https://mail.google.com/mail/u/0/#all/1a1476f0c469b515", verified: false, detail: "Gmail accepted the request but did not preserve the custom message ID." };
  let sends = 0;
  let observed: unknown;
  const store = actionsStore(database, dependencies({
    execute: async () => { sends++; return partial; },
    reconcile: async (_owner, _payload, _executionId, _connection, options) => { observed = options; return null; },
  }));
  const draft = await store.create("owner", email);
  const approved = await store.approve("owner", draft.id, draft.revision);
  const uncertain = await store.execute("owner", draft.id, approved.revision);
  assert.equal(uncertain.status, "unknown");
  assert.deepEqual(uncertain.receipt, partial);

  const checked = await store.reconcile("owner", draft.id);
  assert.equal(checked.status, "unknown");
  assert.deepEqual(checked.receipt, partial);
  assert.deepEqual(observed, { receipt: partial, notBefore: uncertain.executionStartedAt, manual: false });
  assert.equal(sends, 1);
});

test("manual Gmail reconciliation is email-only, owner-scoped, and keeps the original execution window", async t => {
  const { database } = fixture(t);
  let clock = 10_000;
  let sends = 0;
  const observed: Array<{ receipt?: ActionProviderReceipt; notBefore?: number; manual?: boolean }> = [];
  const store = actionsStore(database, dependencies({
    now: () => clock,
    execute: async () => { sends++; throw new Error("connection closed after send"); },
    reconcile: async (_owner, _payload, _executionId, _connection, options) => { observed.push(options || {}); return null; },
  }));
  const draft = await store.create("owner", email);
  const approved = await store.approve("owner", draft.id, draft.revision);
  const uncertain = await store.execute("owner", draft.id, approved.revision);
  assert.equal(uncertain.status, "unknown");
  assert.equal(uncertain.executionStartedAt, 10_000);

  const messageId = "1a1476f0c469b515";
  await store.reconcile("owner", draft.id, messageId);
  clock = 90_000;
  await store.reconcile("owner", draft.id, messageId);
  assert.equal(sends, 1);
  assert.equal(observed.length, 2);
  for (const options of observed) {
    assert.equal(options.manual, true);
    assert.equal(options.notBefore, 10_000);
    assert.deepEqual(options.receipt, { provider: "gmail", externalId: messageId, url: `https://mail.google.com/mail/u/0/#all/${messageId}`, verified: false, detail: "Owner supplied message ID for read-only reconciliation." });
  }
  await assert.rejects(store.reconcile("owner", draft.id, "bad/id"), /exact Gmail message ID/i);
  await assert.rejects(store.reconcile("other", draft.id, messageId), /not found/i);

  const calendar: ActionPayload = { kind: "calendar", calendarId: "primary", title: "Review", start: "2026-10-20T09:00:00Z", end: "2026-10-20T10:00:00Z", timeZone: "UTC", description: "", location: "" };
  const calendarDraft = await store.create("owner", calendar);
  const calendarApproved = await store.approve("owner", calendarDraft.id, calendarDraft.revision);
  const calendarUnknown = await store.execute("owner", calendarDraft.id, calendarApproved.revision);
  assert.equal(calendarUnknown.status, "unknown");
  await assert.rejects(store.reconcile("owner", calendarDraft.id, messageId), /exact Gmail message ID/i);
  assert.equal(observed.length, 2, "invalid, cross-owner, and non-email manual IDs never reach the read-only provider check");
});

test("connection revision, source revision, and memory revision changes block execution before send", async t => {
  const { database, setConnection, insert, sqlite } = fixture(t);
  let sends = 0;
  const store = actionsStore(database, dependencies({ execute: async () => { sends++; return receipt; } }));

  const connectionDraft = await store.create("owner", email);
  const connectionApproved = await store.approve("owner", connectionDraft.id, connectionDraft.revision);
  setConnection("2");
  await assert.rejects(store.execute("owner", connectionDraft.id, connectionApproved.revision), /connected account changed|action, connection, or source context changed/);

  setConnection("1");
  insert("source", "source", { status: "ready", accessStatus: "available", revision: 1 });
  const sourced = await store.create("owner", email, { sourceRevisions: [{ id: "source", revision: 1 }] });
  const sourceApproved = await store.approve("owner", sourced.id, sourced.revision);
  sqlite.prepare("UPDATE records SET data=json_set(data, '$.status', 'revoked') WHERE id='source'").run();
  await assert.rejects(store.execute("owner", sourced.id, sourceApproved.revision), /source context changed/);

  insert("memory", "memory", { content: "Private fact" }, "owner", 10);
  const remembered = await store.create("owner", email, { memoryRevisions: [{ id: "memory", updatedAt: 10 }] });
  const memoryApproved = await store.approve("owner", remembered.id, remembered.revision);
  sqlite.prepare("UPDATE records SET updated_at=11 WHERE id='memory'").run();
  await assert.rejects(store.execute("owner", remembered.id, memoryApproved.revision), /source context changed/);
  assert.equal(sends, 0);
});

test("a draft cannot be created from source or memory context already revoked before persistence", async t => {
  const { database, insert } = fixture(t);
  const store = actionsStore(database, dependencies());
  insert("revoked-source", "source", { status: "revoked", accessStatus: "revoked", revision: 1 });
  await assert.rejects(
    store.create("owner", email, { sourceRevisions: [{ id: "revoked-source", revision: 1 }] }),
    /source context changed|forgotten|fresh draft/i,
  );
  insert("changed-memory", "memory", { content: "Old fact" }, "owner", 2);
  await assert.rejects(
    store.create("owner", email, { memoryRevisions: [{ id: "changed-memory", updatedAt: 1 }] }),
    /source context changed|forgotten|fresh draft/i,
  );
});

test("approval and execution recheck inherited source context before mutation", async t => {
  const { database, sqlite, insert } = fixture(t);
  insert("source", "source", { status: "ready", revision: 1 });
  insert("memory", "memory", { sourceIds: ["source"], content: "Copied private fact" });
  let sends = 0;
  const store = actionsStore(database, dependencies({ execute: async () => { sends++; return receipt; } }));
  const context = { memoryRevisions: [{ id: "memory", updatedAt: 1 }] };
  const draft = await store.create("owner", email, context);
  const existing = await store.create("owner", email, context);
  const approved = await store.approve("owner", existing.id, existing.revision);

  sqlite.prepare("UPDATE records SET data=json_set(data,'$.status','revoked','$.content','') WHERE owner='owner' AND kind='source' AND id='source'").run();
  await assert.rejects(store.approve("owner", draft.id, draft.revision), /changed/);
  await assert.rejects(store.execute("owner", approved.id, approved.revision), /changed/);
  assert.equal(sends, 0);
});

test("execution sends the canonical bytes whose hash was approved", async t => {
  const { database, sqlite } = fixture(t);
  let sent: ActionPayload | undefined;
  const store = actionsStore(database, dependencies({ execute: async (_owner, payload) => { sent = payload; return receipt; } }));
  const draft = await store.create("owner", email);
  const approved = await store.approve("owner", draft.id, draft.revision);
  // This has the same normalized hash as the approved body, but different raw bytes.
  sqlite.prepare("UPDATE records SET data=json_set(data, '$.payload.body', ?) WHERE id=?").run(`  ${email.body}  `, draft.id);
  const result = await store.execute("owner", draft.id, approved.revision);
  assert.equal(result.status, "succeeded");
  assert.deepEqual(sent, email);
});

test("approval expiry is rechecked after an asynchronous connection lookup", async t => {
  const { database } = fixture(t);
  let clock = 1_000;
  let gate = false;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let sends = 0;
  const store = actionsStore(database, dependencies({
    now: () => clock,
    connection: async () => { if (gate) await blocked; return connection(); },
    execute: async () => { sends++; return receipt; },
  }));
  const draft = await store.create("owner", email);
  const approved = await store.approve("owner", draft.id, draft.revision);
  clock = approved.approval!.expiresAt - 1;
  gate = true;
  const executing = store.execute("owner", draft.id, approved.revision);
  await new Promise(resolve => setImmediate(resolve));
  clock = approved.approval!.expiresAt;
  release();
  await assert.rejects(executing, /action, connection, or source context changed/);
  assert.equal(sends, 0);
});

test("the owner can cancel a draft after its source is revoked", async t => {
  const { database, insert, sqlite } = fixture(t);
  const store = actionsStore(database, dependencies());
  insert("source", "source", { status: "ready", accessStatus: "available", revision: 1 });
  const draft = await store.create("owner", email, { sourceRevisions: [{ id: "source", revision: 1 }] });
  sqlite.prepare("UPDATE records SET data=json_set(data, '$.status', 'revoked') WHERE id='source'").run();
  const cancelled = await store.cancel("owner", draft.id);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.approval, undefined);
});

test("a Notion mutation requires inspected target review and rejects a changed page title", async t => {
  const { database } = fixture(t);
  const notion: ActionPayload = { kind: "notion", pageId: "12345678-1234-5678-1234-567812345678", text: "Reviewed paragraph" };
  let target = { id: notion.pageId, title: "Project plan", url: "https://www.notion.so/12345678123456781234567812345678", type: "page" as const };
  const store = actionsStore(database, dependencies({
    connection: async () => ({ ...connection(), target }),
  }));
  const draft = await store.create("owner", notion);
  await assert.rejects(store.approve("owner", draft.id, draft.revision), /verify and review the exact destination/i);

  const inspected = await store.inspect("owner", draft.id, draft.revision);
  assert.deepEqual(inspected.target, target);
  target = { ...target, title: "Different shared page" };
  await assert.rejects(store.approve("owner", draft.id, inspected.revision), /verify and review the exact destination/i);
});

test("execution rechecks the approved Google account target before provider mutation", async t => {
  const { database } = fixture(t);
  let account = "primary@example.test";
  let sends = 0;
  const store = actionsStore(database, dependencies({
    connection: async () => ({
      ...connection(),
      target: { id: account, title: account, url: "https://mail.google.com/", type: "account" },
    }),
    execute: async () => { sends++; return receipt; },
  }));
  const draft = await store.create("owner", email);
  const inspected = await store.inspect("owner", draft.id, draft.revision);
  const approved = await store.approve("owner", draft.id, inspected.revision);
  assert.equal(approved.approval?.target?.id, "primary@example.test");
  account = "replacement@example.test";
  await assert.rejects(store.execute("owner", draft.id, approved.revision), /connected account changed/i);
  assert.equal(sends, 0);
});

test("reconciliation can record a verified receipt after context revocation through a same-account reconnection", async t => {
  const { database, insert, setConnection, sqlite } = fixture(t);
  let revision = "1";
  let sends = 0;
  let reads = 0;
  const account = { id: "primary@example.test", title: "primary@example.test", url: "https://mail.google.com/", type: "account" as const };
  const store = actionsStore(database, dependencies({
    connection: async () => ({ fingerprint: `google-connection-${revision}`, guards: [{ path: "$.actionConnectionRevision", value: revision }], target: account }),
    execute: async () => { sends++; throw new Error("connection closed after send"); },
    reconcile: async () => { reads++; return receipt; },
  }));
  insert("source", "source", { status: "ready", accessStatus: "available", revision: 1 });
  const draft = await store.create("owner", email, { sourceRevisions: [{ id: "source", revision: 1 }] });
  const inspected = await store.inspect("owner", draft.id, draft.revision);
  const approved = await store.approve("owner", draft.id, inspected.revision);
  const uncertain = await store.execute("owner", draft.id, approved.revision);
  assert.equal(uncertain.status, "unknown");

  sqlite.prepare("UPDATE records SET data=json_set(data, '$.status', 'revoked') WHERE id='source'").run();
  revision = "2";
  setConnection(revision);
  const recovered = await store.reconcile("owner", draft.id);
  assert.equal(recovered.status, "succeeded");
  assert.deepEqual(recovered.receipt, receipt);
  assert.equal(sends, 1);
  assert.equal(reads, 1);
});

test("a reviewed action merges a late provider result into the same attempt without resending", { timeout: 15_000 }, async t => {
  const { database } = fixture(t);
  const partialFromExecution: ActionProviderReceipt = { ...receipt, verified: false, detail: "The write returned an ID; read-back is pending." };
  const partialFromReconcile: ActionProviderReceipt = { ...receipt, verified: false, detail: "The read returned an ID without verifying the write." };
  const verifiedFromReconcile: ActionProviderReceipt = { ...receipt, detail: "Independently verified by reconciliation." };
  const traces = [
    { name: "no readback", reads: [] },
    { name: "one inconclusive read", reads: [null] },
    { name: "two inconclusive reads", reads: [null, null] },
    { name: "partial and inconclusive reads", reads: [partialFromReconcile, null] },
    { name: "verified read", reads: [verifiedFromReconcile] },
    { name: "inconclusive then verified read", reads: [null, verifiedFromReconcile, null] },
  ];
  const finishes = [
    { name: "verified execution", status: "succeeded", receipt },
    { name: "partial execution", status: "unknown", receipt: partialFromExecution },
    { name: "uncertain execution", status: "unknown", receipt: undefined },
    { name: "definitive rejection", status: "failed", receipt: undefined },
  ] as const;
  type Model = Pick<ActionRecord, "status" | "revision" | "receipt">;

  for (const trace of traces) for (const finish of finishes) {
    await t.test(`${trace.name} before ${finish.name}`, async () => {
      let sends = 0;
      let reads = 0;
      let readIndex = 0;
      let signalStart!: (id: string) => void;
      let allowFinish!: () => void;
      const started = new Promise<string>(resolve => { signalStart = resolve; });
      const pending = new Promise<void>(resolve => { allowFinish = resolve; });
      const checkedCandidates: Array<ActionProviderReceipt | undefined> = [];
      const store = actionsStore(database, dependencies({
        execute: async (_owner, _payload, executionId) => {
          sends++;
          signalStart(executionId);
          await pending;
          if (finish.receipt) return finish.receipt;
          if (finish.status === "failed") throw Object.assign(new Error("Fixture rejection"), { outcome: "failed" });
          throw new Error("Fixture response lost");
        },
        reconcile: async (_owner, _payload, _id, _connection, options) => {
          reads++;
          checkedCandidates.push(options?.receipt);
          if (readIndex < trace.reads.length) return trace.reads[readIndex++];
          return verifiedFromReconcile;
        },
      }));
      const draft = await store.create("owner", email);
      const approved = await store.approve("owner", draft.id, draft.revision);
      const execution = store.execute("owner", draft.id, approved.revision);
      const executionId = await started;
      const snapshot = (actual: ActionRecord, expected: Model) => {
        assert.equal(actual.executionId, executionId);
        assert.deepEqual({ status: actual.status, revision: actual.revision, receipt: actual.receipt }, expected);
      };
      let model: Model = { status: "executing", revision: approved.revision + 1, receipt: undefined };
      let expectedReads = 0;
      try {
        assert.equal(executionId, approved.approval!.id);
        snapshot(await store.get("owner", draft.id), model);
        await assert.rejects(store.cancel("owner", draft.id), /retain their receipt history/);
        for (const read of trace.reads) {
          if (model.status !== "succeeded") {
            model = { status: read?.verified ? "succeeded" : "unknown", revision: model.revision + 1, receipt: read ?? model.receipt };
            expectedReads++;
          }
          snapshot(await store.reconcile("owner", draft.id), model);
        }
        if (model.status !== "succeeded") {
          model = {
            status: finish.status,
            revision: model.revision + 1,
            receipt: finish.receipt ?? (finish.status === "failed" ? undefined : model.receipt),
          };
        }
        allowFinish();
        snapshot(await execution, model);
        snapshot(await store.get("owner", draft.id), model);
        if (model.status === "unknown") {
          const recovered = await store.reconcile("owner", draft.id);
          expectedReads++;
          assert.deepEqual(checkedCandidates.at(-1), model.receipt);
          model = { status: "succeeded", revision: model.revision + 1, receipt: verifiedFromReconcile };
          snapshot(recovered, model);
        }
        await assert.rejects(store.execute("owner", draft.id, model.revision), /current approval/);
        assert.equal(reads, expectedReads);
        assert.equal(sends, 1);
      } finally {
        allowFinish();
        await execution.catch(() => undefined);
      }
    });
  }
});

test("an in-flight verified read settles the same action despite other outcome checks", { timeout: 15_000 }, async t => {
  const { database, setConnection } = fixture(t);
  const reconciled: ActionProviderReceipt = { ...receipt, detail: "Verified by the delayed read." };
  const competingReceipt: ActionProviderReceipt = { ...receipt, detail: "Verified by the parallel read." };
  const partial: ActionProviderReceipt = { ...receipt, verified: false, detail: "Write acknowledged but verification is pending." };
  const competitors = ["none", "inconclusive read", "unknown execution", "partial execution", "parallel verified read", "verified execution", "connection change"] as const;

  for (const competitor of competitors) await t.test(competitor, async () => {
    let writeCalls = 0;
    let readCalls = 0;
    const startedWrite = Promise.withResolvers<string>();
    const startedRead = Promise.withResolvers<string>();
    const finishWrite = Promise.withResolvers<void>();
    const finishRead = Promise.withResolvers<void>();
    const store = actionsStore(database, dependencies({
      execute: async (_owner, _payload, id) => {
        writeCalls++;
        startedWrite.resolve(id);
        await finishWrite.promise;
        if (competitor === "partial execution") return partial;
        if (competitor === "verified execution") return receipt;
        throw new Error("Fixture write response unavailable");
      },
      reconcile: async (_owner, _payload, id) => {
        readCalls++;
        if (readCalls > 1) return competitor === "parallel verified read" ? competingReceipt : null;
        startedRead.resolve(id);
        await finishRead.promise;
        return reconciled;
      },
    }));

    const draft = await store.create("owner", email);
    const approved = await store.approve("owner", draft.id, draft.revision);
    const execution = store.execute("owner", draft.id, approved.revision);
    const executionId = await startedWrite.promise;
    const readback = store.reconcile("owner", draft.id);
    assert.equal(await startedRead.promise, executionId);

    try {
      if (competitor === "inconclusive read" || competitor === "parallel verified read") {
        const checked = await store.reconcile("owner", draft.id);
        assert.equal(checked.status, competitor === "inconclusive read" ? "unknown" : "succeeded");
      } else if (competitor.endsWith("execution")) {
        finishWrite.resolve();
        const settled = await execution;
        assert.equal(settled.status, competitor === "verified execution" ? "succeeded" : "unknown");
        if (competitor === "partial execution") assert.deepEqual(settled.receipt, partial);
      } else if (competitor === "connection change") {
        setConnection("2");
      }
      const before = await store.get("owner", draft.id);
      finishRead.resolve();
      if (competitor === "connection change") {
        await assert.rejects(readback, (error: unknown) => error instanceof ActionError && error.status === 409);
        assert.deepEqual(await store.get("owner", draft.id), before);
        setConnection("1");
      } else {
        const outcome = await readback;
        assert.equal(outcome.status, "succeeded");
        assert.equal(outcome.executionId, executionId);
        assert.equal(outcome.executionStartedAt, before.executionStartedAt);
        assert.equal(outcome.revision, before.revision + Number(before.status !== "succeeded"));
        assert.deepEqual(outcome.receipt, before.receipt?.verified ? before.receipt : reconciled);
        assert.deepEqual(await store.get("owner", draft.id), outcome);
      }
      finishWrite.resolve();
      await execution;
      const final = await store.get("owner", draft.id);
      assert.equal(final.status, competitor === "connection change" ? "unknown" : "succeeded");
      await assert.rejects(store.cancel("owner", draft.id), /retain their receipt history/);
      await assert.rejects(store.execute("owner", draft.id, final.revision), /current approval/);
      assert.equal(writeCalls, 1);
      assert.equal(readCalls, competitor === "inconclusive read" || competitor === "parallel verified read" ? 2 : 1);
    } finally {
      setConnection("1");
      finishRead.resolve();
      finishWrite.resolve();
      await Promise.allSettled([readback, execution]);
    }
  });
});

test("a verified read already in flight preserves the conflict if its action disappears", { timeout: 15_000 }, async t => {
  const { database, sqlite } = fixture(t);
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let sends = 0;
  const store = actionsStore(database, dependencies({
    execute: async () => { sends++; throw new Error("Fixture write response unavailable"); },
    reconcile: async () => { started.resolve(); await finish.promise; return receipt; },
  }));
  const draft = await store.create("owner", email);
  const approved = await store.approve("owner", draft.id, draft.revision);
  assert.equal((await store.execute("owner", draft.id, approved.revision)).status, "unknown");
  const readback = store.reconcile("owner", draft.id);
  try {
    await started.promise;
    sqlite.prepare("DELETE FROM records WHERE owner=? AND kind='action' AND id=?").run("owner", draft.id);
    const conflict = assert.rejects(readback, (error: unknown) => error instanceof ActionError && error.status === 409);
    finish.resolve();
    await conflict;
    await assert.rejects(store.reconcile("owner", draft.id), (error: unknown) => error instanceof ActionError && error.status === 404);
    assert.equal(sends, 1);
  } finally {
    finish.resolve();
    await readback.catch(() => undefined);
  }
});

test("late Calendar rejection releases the reservation only if it settles the action", { timeout: 15_000 }, async t => {
  const { database, sqlite } = fixture(t);
  const confirmed: ActionProviderReceipt = { ...receipt, provider: "calendar", externalId: "fixture-event", url: "https://calendar.google.com/calendar/event?eid=fixture-event" };
  for (const [label, readback, legacyReservation] of [["inconclusive", null, false], ["legacy reservation", null, true], ["verified", confirmed, false]] as const) {
    await t.test(label, async () => {
      let signalStart!: () => void;
      let allowFinish!: () => void;
      let rejectProvider = true;
      const started = new Promise<void>(resolve => { signalStart = resolve; });
      const pending = new Promise<void>(resolve => { allowFinish = resolve; });
      const store = actionsStore(database, dependencies({
        execute: async () => {
          signalStart();
          await pending;
          if (!rejectProvider) return confirmed;
          throw Object.assign(new Error("Fixture rejection"), { outcome: "failed" });
        },
        reconcile: async () => readback,
      }));
      const payload = {
        kind: "calendar", calendarId: "primary", title: `Fixture ${label}`, start: "2026-10-20T09:00:00Z",
        end: "2026-10-20T10:00:00Z", timeZone: "UTC", description: "", location: "",
      };
      const draft = await store.create("owner", payload);
      const approved = await store.approve("owner", draft.id, draft.revision);
      const attempt = store.execute("owner", draft.id, approved.revision);
      const reservation = () => sqlite.prepare("SELECT COUNT(*) AS n FROM records WHERE kind='calendar-reservation' AND json_extract(data,'$.actionId')=?").get(draft.id)?.n;
      try {
        await started;
        assert.equal(reservation(), 1);
        if (legacyReservation) {
          const stripped = sqlite.prepare("UPDATE records SET data=json_remove(data,'$.executionId') WHERE kind='calendar-reservation' AND json_extract(data,'$.actionId')=?").run(draft.id);
          assert.equal(stripped.changes, 1);
        }
        const checked = await store.reconcile("owner", draft.id);
        assert.equal(checked.status, readback ? "succeeded" : "unknown");
        allowFinish();
        const final = await attempt;
        assert.equal(final.status, readback ? "succeeded" : "failed");
        assert.deepEqual(final.receipt, readback ?? undefined);
        assert.equal(reservation(), readback ? 1 : 0);
        if (!readback) {
          rejectProvider = false;
          const next = await store.create("owner", payload);
          const nextApproved = await store.approve("owner", next.id, next.revision);
          assert.notEqual(next.id, draft.id);
          assert.equal((await store.execute("owner", next.id, nextApproved.revision)).status, "succeeded");
        }
      } finally {
        allowFinish();
        await attempt.catch(() => undefined);
      }
    });
  }
});

test("a Calendar reservation deletion failure rolls back the same attempt's terminal settlement", async t => {
  const { database, sqlite } = fixture(t);
  let attempts = 0;
  let providerExecutionId: string | undefined;
  const store = actionsStore(database, dependencies({ execute: async (_owner, _payload, executionId) => {
    providerExecutionId = executionId;
    attempts++;
    throw Object.assign(new Error("Fixture rejection"), { outcome: "failed" });
  } }));
  const draft = await store.create("owner", {
    kind: "calendar", calendarId: "primary", title: "Fixture interrupted settlement", start: "2026-10-20T09:00:00Z",
    end: "2026-10-20T10:00:00Z", timeZone: "UTC", description: "", location: "",
  });
  const approved = await store.approve("owner", draft.id, draft.revision);
  sqlite.exec(`CREATE TEMP TRIGGER fixture_interrupt_release BEFORE DELETE ON records
    WHEN OLD.kind = 'calendar-reservation'
    BEGIN SELECT RAISE(ABORT, 'fixture reservation release interrupted'); END;`);

  await assert.rejects(store.execute("owner", draft.id, approved.revision), /fixture reservation release interrupted/);

  const retained = await store.get("owner", draft.id);
  assert.equal(retained.status, "executing", "the failure commit rolls back with the interrupted release");
  assert.equal(retained.revision, approved.revision + 1);
  assert.equal(retained.executionId, providerExecutionId);
  const reservation = sqlite.prepare("SELECT data FROM records WHERE kind='calendar-reservation' AND json_extract(data,'$.actionId')=?").get(draft.id);
  assert.equal(JSON.parse(String(reservation?.data)).executionId, retained.executionId);
  await assert.rejects(store.execute("owner", draft.id, retained.revision), /current approval/);
  assert.equal(attempts, 1);
});

for (const viewCount of [1, 3]) for (const moment of ['fresh', 'expired'] as const)
  test('Passive verified inspection retains one exact approval only while fresh ' + viewCount + '/' + moment, async t => {
    const { database } = fixture(t);
    let time = 1_800_000_000_000, writes = 0;
    const target = { id: "inbox-owner", title: "Fixture mailbox", url: "https://example.test/mail", type: "account" as const };
    const store = actionsStore(database, {
      now: () => time,
      connection: async () => ({ ...connection(), target, accountId: "account-1" }),
      execute: async () => { writes++; return receipt; },
      reconcile: async () => receipt,
    });
    const draft = await store.create("owner", email);
    const inspected = await store.inspect("owner", draft.id, draft.revision);
    const approved = await store.approve("owner", draft.id, inspected.revision);
    time = approved.approval!.expiresAt - (moment === "fresh" ? 1 : 0);
    let current = approved;
    for (let view = 0; view < viewCount; view++) current = await store.inspect("owner", draft.id, current.revision);
    if (moment === "expired") {
      assert.equal(current.status, "draft");
      assert.equal(current.approval, undefined);
      await assert.rejects(store.execute("owner", draft.id, approved.revision), ActionError);
      assert.equal(writes, 0);
      return;
    }
    assert.equal(current.revision, approved.revision, "viewing does not change the approved revision");
    assert.deepEqual(current.approval, approved.approval);
    assert.equal(writes, 0);
    const saved = await store.execute("owner", draft.id, approved.revision);
    assert.equal(saved.receipt?.externalId, receipt.externalId);
    await assert.rejects(store.execute("owner", draft.id, approved.revision), ActionError);
    assert.equal(writes, 1);
  });

for(const status of ['busy','unavailable'] as const)test('historical approval-time availability blocks '+status,async t=>{
 const {database}=fixture(t);
 const check={calendars:['primary'],start:Date.parse('2026-10-23T18:00:00.000Z'),end:Date.parse('2026-10-23T19:30:00.000Z'),checkedAt:1000};
 const draftPayload:ActionPayload={kind:'calendar',calendarId:'primary',title:'Synthetic reviewed dinner',start:new Date(check.start).toISOString(),end:new Date(check.end).toISOString(),timeZone:'Europe/London',description:'',location:''};
 const providerReceipt:ActionProviderReceipt={provider:'calendar',externalId:'synthetic-calendar-receipt',url:'https://calendar.google.com/',verified:true,detail:'Synthetic fixture receipt'};
 let writes=0;const reads:ActionPayload[]=[];
 const store=actionsStore(database,{
  ...dependencies({execute:async()=>{writes++;return providerReceipt;}}),
  recheckAvailability:async(_owner,payload)=>{reads.push(payload);return {status,detail:'Fixture fresh availability '+status};},
 });
 const draft=await store.create('owner',draftPayload,{availabilityCheck:check});
 const approved=await store.approve('owner',draft.id,draft.revision);
 const result=await store.execute('owner',draft.id,approved.revision).then(value=>value.status,error=>error.status);
 assert.equal(writes,0,'availability is rechecked before a provider write is dispatched');
 assert.deepEqual(reads,[draftPayload]);
 assert.equal(result,status==='busy'?'failed':409);
 assert.equal((await store.get('owner',draft.id)).status,status==='busy'?'failed':'approved');
});
