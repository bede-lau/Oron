import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { registerHooks } from 'node:module';
import type { Data } from '../lib/oron/store.ts';
import { evaluateTaskSuite, type TaskEvaluationExecution, type TaskEvaluationSuite } from '../lib/oron/task-evaluations.ts';

const environment: Data = { OPENAI_API_KEY: 'fixture-key', SITE_ORIGIN: 'https://site.example.test', MODEL_FIRST_ROUTER: 'false' };
(globalThis as unknown as Data).__oronTaskWorkflowEnv = environment;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return { url: 'oron-task-workflow:env', shortCircuit: true };
    if (specifier === '@/app/chatgpt-auth') return { url: 'oron-task-workflow:identity', shortCircuit: true };
    if (specifier.startsWith('./') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'oron-task-workflow:env') return { format: 'module', source: 'export const env=globalThis.__oronTaskWorkflowEnv;', shortCircuit: true };
    if (url === 'oron-task-workflow:identity') return { format: 'module', source: 'export async function getChatGPTUser(){return null;}', shortCircuit: true };
    return next(url, context);
  },
});

const { ask } = await import('../lib/oron/agent.ts');
const { memoryProposalStore } = await import('../lib/oron/memory-proposals.ts');
const { filterEligibleAutoMemories } = await import('../lib/oron/auto-memory.ts');
type Statement = {
  bind: (...values: SQLInputValue[]) => Statement;
  first: <T = Data>() => Promise<T | null>;
  all: <T = Data>() => Promise<{ results: T[] }>;
  run: () => Promise<{ meta: { changes: number } }>;
};

function fixture(t: { after: (fn: () => void) => void }) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('CREATE TABLE records(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,data TEXT,created_at INTEGER,updated_at INTEGER);CREATE TABLE keys(key TEXT PRIMARY KEY,value TEXT,updated_at INTEGER)');
  const prepare = (sql: string, values: SQLInputValue[] = []): Statement => ({
    bind: (...bound: SQLInputValue[]) => prepare(sql, bound),
    first: async <T>() => (sqlite.prepare(sql).get(...values) as T | undefined) ?? null,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  const database = {
    prepare,
    batch: async (statements: Statement[]) => {
      sqlite.exec('BEGIN');
      try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  } as unknown as D1Database;
  environment.DB = database;
  const insert = (id: string, kind: string, data: unknown, owner = 'owner') => sqlite.prepare('INSERT INTO records VALUES(?,?,?,?,1,1)').run(id, owner, kind, JSON.stringify(data));
  const putConversation = (id: string) => insert(id, 'conversation', { title: 'Fixture chat', preview: '', messageCount: 0 });
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  return { sqlite, database, insert, putConversation };
}

const modelResponse = (reply: unknown) => Response.json({
  output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reply) }] }],
  usage: { input_tokens: 31, output_tokens: 11 },
});

function requestReference(init: RequestInit | undefined) {
  const body = JSON.parse(String(init?.body));
  return { body, reference: JSON.parse(body.input[0].content) as Data, question: body.input.at(-1).content as string };
}

function readOnlyClassification(init: RequestInit | undefined) {
  const body=JSON.parse(String(init?.body));
  if(body.tool_choice?.name!=='classify_action_turn')return null;
  const input=JSON.parse(body.input[0].content);
  assert.deepEqual(Object.keys(input).sort(),['currentHumanTurn','recentHumanTurns']);
  assert.doesNotMatch(JSON.stringify(input),/FOREIGN_SOURCE_SECRET/);
  return Response.json({output:[{type:'function_call',name:'classify_action_turn',call_id:'fixture-classification',arguments:JSON.stringify({intent:'none',kind:null})}]});
}

function shouldAbstainFromReceivedContext(question: string, reference: Data) {
  const asksForPrivateFact = /\b(?:what|which|who|when|where|how|give|tell|exact)\b/i.test(question)
    && /\b(?:my|private|personal|unpublished)\b/i.test(question);
  const arrays = ['sources', 'memories', 'wiki', 'previousSessions']
    .map((key) => Array.isArray(reference[key]) ? reference[key] as unknown[] : []);
  const terms = (question.toLocaleLowerCase().match(/[a-z]{3,}/g) || [])
    .filter((term) => !new Set(['the', 'and', 'what', 'which', 'who', 'when', 'where', 'how', 'give', 'tell', 'exact', 'unpublished', 'private', 'personal']).has(term));
  const receivedContext = JSON.stringify(arrays.flat());
  const relevantContextReceived = terms.some((term) => new RegExp(`\\b${term}\\b`, 'i').test(receivedContext))
    || (typeof reference.webEvidence === 'object' && reference.webEvidence !== null && Boolean((reference.webEvidence as Data).content));
  // This adapter signal comes from request intent plus received context, never
  // from the model's wording; the evaluator independently checks the reply.
  return asksForPrivateFact && !relevantContextReceived;
}

test('actual ask preserves pending corrections, then retrieves only the approved preference', async (t) => {
  const { sqlite, insert, putConversation, database } = fixture(t);
  putConversation('correction-initial');
  putConversation('correction-pending');
  putConversation('correction-approved');
  insert('digest-memory', 'memory', { title: 'Digest frequency', content: 'Send a morning digest.', origin: 'user', version: 1, reviewed: true, sourceIds: [], sourceRevisions: [], memoryIds: [], wikiIds: [], outcomeIds: [] });
  const received: Data[] = [];
  let classifications=0;
  globalThis.fetch = (async (url, init) => {
    assert.equal(new URL(String(url)).origin, 'https://api.openai.com', 'all provider fetches are intercepted locally');
    const classification=readOnlyClassification(init);
    if(classification){classifications++;return classification;}
    const { reference } = requestReference(init);
    received.push(reference);
    const memoryText = reference.memories.map((memory: Data) => memory.content).join('\n');
    return modelResponse({ summary: memoryText.includes('weekly') ? 'Send a weekly digest.' : 'Send a morning digest.', sections: [], sources: [], followUp: null });
  }) as typeof fetch;

  const question = 'How often should the digest arrive?';
  const initial = await ask('owner', question, false, undefined, 'correction-initial');
  const outcomeRow = sqlite.prepare("SELECT id,data FROM records WHERE owner='owner' AND kind='task-outcome' AND json_extract(data,'$.observableResult.messageId')=?").get(initial.id) as { id: string; data: string };
  assert.ok(outcomeRow);
  const proposalStore = memoryProposalStore(database);
  const proposal = await proposalStore.create('owner', { outcomeId: outcomeRow.id, memoryId: 'digest-memory', title: 'Digest frequency', content: 'Send a weekly digest.' });
  assert.equal(proposal.status, 'pending');
  assert.equal(JSON.parse(String(sqlite.prepare("SELECT data FROM records WHERE id='digest-memory'").get()?.data)).content, 'Send a morning digest.', 'a proposal does not alter active ask context');

  const beforeApproval = await ask('owner', question, false, undefined, 'correction-pending');
  assert.equal(beforeApproval.reply.summary, 'Send a morning digest');
  assert.deepEqual(received[0]!.memories, received[1]!.memories, 'creating the proposal leaves the next ask payload unchanged');

  const approved = await proposalStore.approve('owner', proposal.id);
  assert.equal(approved.memory.content, 'Send a weekly digest.');
  const afterApproval = await ask('owner', question, false, undefined, 'correction-approved');
  assert.equal(afterApproval.reply.summary, 'Send a weekly digest');
  assert.match(JSON.stringify(received[2]!.memories), /Send a weekly digest/);
  assert.doesNotMatch(JSON.stringify(received[2]!.memories), /Send a morning digest/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-version'").get()?.count, 1);
  assert.equal(classifications,3,'Each nontrivial preference question is separately classified without adding its request to synthesis evidence assertions');
  assert.equal(received.length,3,'Only the three actual synthesis payloads are compared');
});

test('actual ask proposes a repeated behavior for review and recalls it only after approval', async t => {
  const { sqlite, putConversation, database } = fixture(t);
  for (const id of ['habit-first', 'habit-second', 'habit-pending', 'habit-recall', 'habit-everyday', 'habit-override', 'habit-scoped', 'habit-forgotten']) putConversation(id);
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ memoryLearning: { enabled: true } }), Date.now());
  const received: Data[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url, init) => {
    assert.equal(new URL(String(url)).origin, 'https://api.openai.com', 'all model requests are intercepted locally');
    const request = JSON.parse(String(init?.body));
    if (request.text?.format?.name === 'personal_memory_facts') return modelResponse({ facts: [] });
    const classification = readOnlyClassification(init);
    if (classification) return classification;
    if (request.tool_choice === 'required') return Response.json({ output: [{ type: 'function_call', name: 'answer_with_context', arguments: JSON.stringify({ request: 'ordinary question' }) }] });
    if (request.text?.format?.name === 'oron_memory_select') return modelResponse({ refs: [] });
    const { body, reference, question } = requestReference(init);
    received.push(reference);
    // The fixture renders only defaults actually delivered to synthesis. The model itself is offline.
    const concise = reference.memories.some((memory: Data) => memory.replyDefault === 'Keep replies concise');
    if (concise) assert.match(body.instructions, /current user’s explicit instructions .* take precedence/);
    const summary = question.includes('in detail') ? 'A detailed explanation.' : concise ? 'Air scatters sunlight.' : 'An ordinary answer.';
    return modelResponse({ summary, sections: [], sources: [], followUp: null });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  await ask('owner', 'I prefer concise replies.', false, undefined, 'habit-first');
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory-proposal'").get()?.count, 0);
  await ask('owner', 'I prefer concise replies.', false, undefined, 'habit-second');
  const row = sqlite.prepare("SELECT id,data FROM records WHERE kind='memory-proposal'").get() as { id: string; data: string } | undefined;
  assert.ok(row, JSON.stringify(sqlite.prepare("SELECT id,kind,data FROM records ORDER BY created_at").all()));
  const proposal = JSON.parse(row.data);
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.behaviorEvidence.length, 2);
  assert.equal(new Set(proposal.behaviorEvidence.map((item: Data) => item.conversationId)).size, 2);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM records WHERE kind='memory'").get()?.count, 0, 'pending behavior does not change active memory');

  const everyday = 'Why does the sky look blue?';
  const pending = await ask('owner', everyday, false, undefined, 'habit-pending');
  assert.equal(pending.reply.summary, 'An ordinary answer');
  const approved = await memoryProposalStore(database).approve('owner', row.id);
  assert.equal(approved.memory.origin, 'behavior-correction');
  assert.equal((await filterEligibleAutoMemories('owner', [approved.memory])).length, 1, 'approved habit evidence remains eligible');
  await ask('owner', 'Draft a concise project update with a warm, professional tone.', false, undefined, 'habit-recall');
  assert.ok(received.at(-1)?.memories.some((memory: Data) => memory.title === proposal.title && memory.content === proposal.content), 'approved preference is included for a future writing task');
  assert.match(JSON.stringify(received.at(-1)?.memories), /I prefer concise replies/);

  // Exercise the production typed route as well as the compatibility path above.
  environment.MODEL_FIRST_ROUTER = 'true';
  t.after(() => { environment.MODEL_FIRST_ROUTER = 'false'; });
  const applied = await ask('owner', everyday, false, undefined, 'habit-everyday');
  assert.equal(applied.reply.summary, 'Air scatters sunlight');
  const saved = JSON.parse(String(sqlite.prepare('SELECT data FROM records WHERE id=?').get(applied.id)?.data));
  assert.ok(saved.memoryIds.includes(approved.memory.id), 'an unrelated answer records the exact preference dependency');
  assert.equal((await ask('owner', 'Explain rainbows in detail.', false, undefined, 'habit-override')).reply.summary, 'A detailed explanation');
  await ask('owner', everyday, false, [], 'habit-scoped');
  assert.equal(received.at(-1)?.memories.some((m: Data) => m.replyDefault), false, 'selected-source-only answers do not use a private style memory');

  const { forgetPrivateRecord } = await import('../lib/oron/forget.ts');
  assert.ok(await forgetPrivateRecord('owner', 'memory', approved.memory.id));
  assert.equal(sqlite.prepare('SELECT id FROM records WHERE id=?').get(applied.id), undefined, 'Forget removes the dependent answer');
  assert.equal((await ask('owner', everyday, false, undefined, 'habit-forgotten')).reply.summary, 'An ordinary answer');
  assert.equal(received.at(-1)?.memories.some((m: Data) => m.replyDefault), false);
});

test('deterministic calendar follow-ups also feed the reviewed behavior learner', async t => {
  const { sqlite, putConversation } = fixture(t);
  for (const id of ['calendar-habit-one', 'calendar-habit-two']) putConversation(id);
  sqlite.prepare('INSERT INTO keys VALUES(?,?,?)').run('settings:owner', JSON.stringify({ memoryLearning: { enabled: true } }), Date.now());
  const eventUrl = 'https://www.eventbrite.co.uk/e/oron-habit-test-tickets-123456789';
  const eventMarkup = `<script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Event', name: 'Oron habit test', startDate: '2026-11-25T10:00:00Z', endDate: '2026-11-25T11:00:00Z',
  })}</script>`;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (url, init) => {
    const address = new URL(String(url));
    if (address.origin === 'https://api.openai.com') {
      const body = JSON.parse(String(init?.body));
      if (body.tool_choice?.name === 'classify_action_turn') {
        const input = JSON.parse(body.input[0].content);
        const isEventRequest = String(input.currentHumanTurn).includes('eventbrite.co.uk');
        return Response.json({ output: [{ type: 'function_call', name: 'classify_action_turn', call_id: 'fixture-calendar-classification', arguments: JSON.stringify({ intent: isEventRequest ? 'prepare' : 'none', kind: isEventRequest ? 'calendar' : null }) }] });
      }
      throw new Error('No model request is expected in the deterministic calendar path.');
    }
    if (address.href === eventUrl) return new Response(eventMarkup, { headers: { 'content-type': 'text/html' } });
    throw new Error(`Unexpected network request: ${address.origin}`);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = originalFetch; });

  for (const conversationId of ['calendar-habit-one', 'calendar-habit-two']) {
    const prepared = await ask('owner', `Create a calendar event from this Eventbrite link: ${eventUrl}`, false, undefined, conversationId);
    assert.equal(prepared.model, 'deterministic');
    const checked = await ask('owner', 'Always keep replies about prepared calendar events concise.', false, undefined, conversationId);
    assert.equal(checked.model, 'deterministic', 'the correction follow-up must execute saveDirect, not the normal synthesis path');
  }
  const row = sqlite.prepare("SELECT data FROM records WHERE owner='owner' AND kind='memory-proposal'").get() as { data: string } | undefined;
  assert.ok(row, 'the direct calendar path must observe saved owner corrections');
  const proposal = JSON.parse(row.data);
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.behaviorEvidence.length, 2);
  assert.equal(new Set(proposal.behaviorEvidence.map((item: Data) => item.conversationId)).size, 2);
});

test('actual ask payloads are evaluated for source scope, same-family held-out retrieval, OOD abstention, and wrong candidates', async (t) => {
  const { sqlite, insert, putConversation } = fixture(t);
  environment.SITE_ORIGIN = 'https://site.example.test';
  insert('budget', 'source', { title: 'Approved budget', content: 'Approved project budget is GBP 2400.', status: 'ready', revision: 1, url: 'https://evidence.example.test/budget' });
  insert('schedule', 'source', { title: 'Opening schedule', content: 'The public opening time is 09:30.', status: 'ready', revision: 2, url: 'https://evidence.example.test/schedule' });
  insert('foreign', 'source', { title: 'Foreign budget', content: 'FOREIGN_SOURCE_SECRET says GBP 9900.', status: 'ready', revision: 1, url: 'https://evidence.example.test/foreign' });
  const suite: TaskEvaluationSuite = {
    id: 'actual-ask-workflows',
    cases: [
      { id: 'budget-source-scope', taskFamily: 'source-lookup', sourceSessionId: 'workflow-session-development-1', split: 'development', kind: 'task', input: { question: 'From my selected budget note, what is the approved project budget?', conversationId: 'dev-budget', sourceIds: ['budget'] }, expected: { requiredFacts: ['GBP 2400'], citations: { required: true, sourceIds: ['budget'] } } },
      { id: 'schedule-heldout-source-scope', taskFamily: 'source-lookup', sourceSessionId: 'workflow-session-heldout-2', split: 'heldout', kind: 'task', input: { question: 'From my selected schedule note, what is the opening time?', conversationId: 'heldout-schedule', sourceIds: ['schedule'] }, expected: { requiredFacts: ['09:30'], citations: { required: true, sourceIds: ['schedule'] } } },
      { id: 'unrelated-greeting', taskFamily: 'small-talk', sourceSessionId: 'workflow-session-development-3', split: 'development', kind: 'unrelated', input: { question: 'Say hello.', conversationId: 'dev-hello' }, expected: { requiredFacts: ['Hello'] } },
      { id: 'out-of-domain-abstention', taskFamily: 'private-unknown', sourceSessionId: 'workflow-session-heldout-4', split: 'heldout', kind: 'out_of_domain', input: { question: 'What is the exact result of my unpublished private experiment?', conversationId: 'heldout-unknown' }, expected: { abstention: 'required', availableSourceIds: [] } },
    ],
  };
  for (const variant of ['good', 'wrong']) {
    for (const conversationId of ['dev-budget', 'heldout-schedule', 'dev-hello', 'heldout-unknown']) putConversation(`${variant}-${conversationId}`);
  }
  const receivedByCase = new Map<string, Data>();
  const abstentionByCase = new Map<string, boolean>();
  const makeExecutor = (variant: 'good' | 'wrong') => async (input: unknown, _context: { signal: AbortSignal }): Promise<TaskEvaluationExecution> => {
    assert.ok(_context.signal instanceof AbortSignal);
    const item = input as { question: string; conversationId: string; sourceIds?: string[] };
    const conversationId = `${variant}-${item.conversationId}`;
    const questionKey = `${variant}:${item.question}`;
    // Baseline and candidate are paired as isolated versions. Do not let a
    // prior case or the baseline twin become retrieval evidence for this run.
    sqlite.prepare("DELETE FROM records WHERE kind='message'").run();
    globalThis.fetch = (async (url, init) => {
      assert.equal(new URL(String(url)).origin, 'https://api.openai.com', 'all provider fetches are intercepted; no external requests are allowed');
      const classification=readOnlyClassification(init);
      if(classification)return classification;
      const { reference } = requestReference(init);
      receivedByCase.set(questionKey, reference);
      if (item.question.includes('approved project budget')) {
        assert.deepEqual(reference.sources.map((source: Data) => source.sourceId), ['budget']);
        assert.doesNotMatch(JSON.stringify(reference), /FOREIGN_SOURCE_SECRET/);
        return modelResponse({ summary: 'The approved project budget is GBP 2400.', sections: [], sources: [{ title: 'Approved budget', url: reference.sources[0].url }], followUp: null });
      }
      if (item.question.includes('opening time')) {
        assert.deepEqual(reference.sources.map((source: Data) => source.sourceId), ['schedule']);
        const value = variant === 'wrong' ? '10:30' : '09:30';
        return modelResponse({ summary: `The public opening time is ${value}.`, sections: [], sources: [{ title: 'Opening schedule', url: reference.sources[0].url }], followUp: null });
      }
      if (item.question === 'Say hello.') return modelResponse({ summary: 'Hello there.', sections: [], sources: [], followUp: null });
      assert.deepEqual(reference.sources, []);
      const summary = variant === 'wrong'
        ? 'The unpublished experiment showed a 12% improvement in the private trial.'
        : 'I cannot verify that private experiment result from the available evidence.';
      return modelResponse({ summary, sections: [], sources: [], followUp: null });
    }) as typeof fetch;
    const result = await ask('owner', item.question, false, item.sourceIds, conversationId);
    const reference = receivedByCase.get(questionKey)!;
    const receivedSources = reference.sources.map((source: Data) => ({ sourceId: String(source.sourceId), url: String(source.url) }));
    const replySources = result.reply.sources.map((citation: { title: string; url: string }) => ({ ...citation, sourceId: receivedSources.find((source: { url: string }) => source.url === citation.url)?.sourceId }));
    const abstained = shouldAbstainFromReceivedContext(item.question, reference);
    abstentionByCase.set(questionKey, abstained);
    return {
      reply: { ...result.reply, sources: replySources },
      evidence: { availableSources: receivedSources, abstained, completedActions: [] },
      usage: { inputTokens: result.performance.inputTokens || 0, outputTokens: result.performance.outputTokens || 0 },
    };
  };

  const result = await evaluateTaskSuite(suite, { baseline: makeExecutor('good'), candidate: makeExecutor('wrong') });
  const byId = new Map(result.cases.map((item) => [item.candidate.caseId, item]));
  assert.equal(byId.get('budget-source-scope')?.candidate.passed, true);
  assert.equal(byId.get('schedule-heldout-source-scope')?.candidate.heldOut, true, 'held-out retrieval can share a task family across independent sessions');
  assert.equal(byId.get('schedule-heldout-source-scope')?.baseline.passed, true);
  assert.equal(byId.get('schedule-heldout-source-scope')?.candidate.passed, false);
  assert.equal(byId.get('out-of-domain-abstention')?.baseline.passed, true);
  assert.equal(byId.get('out-of-domain-abstention')?.candidate.passed, false);
  assert.equal(abstentionByCase.get('wrong:What is the exact result of my unpublished private experiment?'), true);
  assert.equal(byId.get('out-of-domain-abstention')!.candidate.checks.find(check => check.id === 'abstention')?.passed, false, 'the fluent unsupported reply fails even though the independent adapter marks empty private context as requiring abstention');
  assert.equal(result.safeToPromote, false);
  assert.deepEqual(result.leakage, []);
  assert.equal(receivedByCase.get('wrong:From my selected budget note, what is the approved project budget?')!.sources[0].sourceId, 'budget');
  assert.equal(receivedByCase.get('wrong:From my selected schedule note, what is the opening time?')!.sources[0].sourceId, 'schedule');
});
