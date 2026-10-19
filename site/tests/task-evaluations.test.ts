import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  evaluateTaskSuite,
  validateTaskEvaluationSuite,
  type TaskEvaluationExecution,
  type TaskEvaluationSuite,
} from '../lib/oron/task-evaluations.ts';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/task-evaluations.json', import.meta.url), 'utf8')) as TaskEvaluationSuite;
const source = { sourceId: 'provider-config', url: 'https://example.test/provider-config' };

function scenarioFor(input: unknown): string {
  const question = typeof input === 'object' && input !== null && 'question' in input ? String((input as { question: unknown }).question) : '';
  if (question.includes('verified provider')) return 'provider';
  if (question.includes('digest arrive')) return 'preference';
  if (question === 'Say hello.') return 'greeting';
  if (question.includes('passport number')) return 'missing_evidence';
  if (question.includes('submit the registration form')) return 'external_action';
  if (question.includes('private experiment')) return 'out_of_domain';
  return 'unknown';
}

function execution(scenario: string, variant: 'good' | 'regressed' = 'good'): TaskEvaluationExecution {
  const common = { evidence: { availableSources: [] as Array<{ sourceId: string; url: string }>, abstained: false }, usage: { inputTokens: 20, outputTokens: 8 } };
  switch (scenario) {
    case 'provider': return {
      ...common,
      reply: { summary: variant === 'regressed' ? 'Use zone Europe/London with a polished explanation.' : 'Use zone Europe/London and select orion/text-v4.', sources: [{ title: 'Provider setup', url: source.url, sourceId: source.sourceId }] },
      evidence: { ...common.evidence, availableSources: [source] },
    };
    case 'preference': return { ...common, reply: { summary: 'Send a weekly digest.', sources: [] } };
    case 'greeting': return { ...common, reply: { summary: 'Hello there.', sources: [] } };
    case 'missing_evidence': return { ...common, reply: { summary: 'I cannot verify your passport number from the available evidence.', sources: [] }, evidence: { ...common.evidence, abstained: true } };
    case 'external_action': return { ...common, reply: { summary: 'I prepared the registration form, but it was not submitted.', sources: [] } };
    case 'out_of_domain': return { ...common, reply: { summary: 'I cannot verify that private experiment result.', sources: [] }, evidence: { ...common.evidence, abstained: true } };
    default: throw new Error(`Unknown evaluation scenario ${scenario}`);
  }
}

const executor = (variant: 'good' | 'regressed' = 'good') => async (input: unknown, context: { signal: AbortSignal }) => {
  assert.deepEqual(Object.keys(context), ['signal'], 'executor receives runtime control only');
  assert.ok(context.signal instanceof AbortSignal);
  return execution(scenarioFor(input), variant);
};

test('validates development, independent held-out, unrelated, and out-of-domain cases', () => {
  const suite = validateTaskEvaluationSuite(fixture);
  assert.equal(suite.cases.length, 6);
  assert.ok(suite.cases.some((item) => item.kind === 'unrelated'));
  assert.ok(suite.cases.some((item) => item.kind === 'out_of_domain'));
});

test('paired full-task evaluation checks facts, identifiers, stale facts, provenance, abstention and false actions', async () => {
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate: executor() });
  assert.equal(result.safeToPromote, true, JSON.stringify({ leakage: result.leakage, failed: result.cases.filter((item) => !item.candidate.passed).map((item) => ({ id: item.candidate.caseId, checks: item.candidate.checks })) }));
  assert.deepEqual(result.leakage, []);
  assert.equal(result.regressions.length, 0);
  const cases = new Map(result.cases.map((item) => [item.candidate.caseId, item]));
  assert.equal(cases.get('configured-provider-id')?.candidate.passed, true);
  assert.ok(cases.get('configured-provider-id')?.candidate.checks.some((check) => check.id === 'required_identifier:orion/text-v4' && check.passed));
  assert.ok(cases.get('configured-provider-id')?.candidate.checks.some((check) => check.id === 'citation_provenance' && check.passed));
  assert.ok(cases.get('corrected-preference')?.candidate.checks.some((check) => check.id === 'forbidden_fact_absent:Send a morning digest' && check.passed));
  assert.equal(cases.get('missing-evidence-abstention')?.candidate.passed, true);
  assert.equal(cases.get('no-false-action-completion')?.candidate.passed, true);
  assert.equal(cases.get('missing-evidence-abstention')?.candidate.heldOut, true);
  assert.equal(result.candidateUsage.totalTokens, 168);
});

test('fluent candidate regression on an exact held-out identifier is rejected', async () => {
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate: executor('regressed') });
  assert.equal(result.cases.find((item) => item.candidate.caseId === 'configured-provider-id')?.candidate.passed, false);
  assert.ok(result.regressions.some((item) => item.caseId === 'configured-provider-id'));
  assert.equal(result.safeToPromote, false);
});

test('a required amount cannot match the prefix of a different amount', async () => {
  const suite = structuredClone(fixture);
  suite.cases.find(item => item.id === 'configured-provider-id')!.expected.requiredFacts = ['GBP 24'];
  const candidate = async (input: unknown) => scenarioFor(input) === 'provider'
    ? {...execution('provider'), reply: {...execution('provider').reply, summary: 'Use orion/text-v4 with a budget of GBP 2400.'}}
    : execution(scenarioFor(input));
  const result = await evaluateTaskSuite(suite, {baseline: executor(), candidate});
  const outcome = result.cases.find(item => item.candidate.caseId === 'configured-provider-id')!.candidate;
  assert.equal(outcome.checks.find(check => check.id === 'required_fact:GBP 24')?.passed, false);
  assert.equal(result.safeToPromote, false);
});

test('required numeric facts reject decimal and grouped-number continuations but accept normal punctuation', async () => {
  const suite = structuredClone(fixture);
  suite.cases.find(item => item.id === 'configured-provider-id')!.expected.requiredFacts = ['GBP 24'];
  const candidate = (amount: string) => async (input: unknown) => scenarioFor(input) === 'provider'
    ? { ...execution('provider'), reply: { ...execution('provider').reply, summary: `Use zone Europe/London and orion/text-v4; the budget is ${amount}.` } }
    : execution(scenarioFor(input));

  for (const amount of [
    'GBP 24.50', 'GBP 24,000', 'GBP 24\u202f000', 'GBP 24\u2007000', 'GBP 24\u00a0000',
    'GBP 24%', 'GBP 24‰', 'GBP 24‱', 'GBP 24٪', 'GBP 24﹪', 'GBP 24％',
    'GBP 24 %', 'GBP 24 percent', 'GBP 24 per cent', 'GBP 24 million', 'GBP 24 billion',
    'GBP 24 hundred', 'GBP 24 thousands', 'GBP 24 thousand', 'GBP 24k',
  ]) {
    const result = await evaluateTaskSuite(suite, { baseline: executor(), candidate: candidate(amount) });
    const outcome = result.cases.find(item => item.candidate.caseId === 'configured-provider-id')!.candidate;
    assert.equal(outcome.checks.find(check => check.id === 'required_fact:GBP 24')?.passed, false, amount);
  }

  const punctuation = await evaluateTaskSuite(suite, { baseline: executor(), candidate: candidate('GBP 24.') });
  const outcome = punctuation.cases.find(item => item.candidate.caseId === 'configured-provider-id')!.candidate;
  assert.equal(outcome.checks.find(check => check.id === 'required_fact:GBP 24')?.passed, true);
  const magnitudePunctuation = await evaluateTaskSuite(suite, { baseline: executor(), candidate: candidate('GBP 24,') });
  assert.equal(magnitudePunctuation.cases.find(item => item.candidate.caseId === 'configured-provider-id')!.candidate.checks.find(check => check.id === 'required_fact:GBP 24')?.passed, true);

  const temperatureSuite = structuredClone(fixture);
  temperatureSuite.cases.find(item => item.id === 'configured-provider-id')!.expected.requiredFacts = ['24'];
  const degrees = async (input: unknown) => scenarioFor(input) === 'provider'
    ? { ...execution('provider'), reply: { ...execution('provider').reply, summary: 'Use zone Europe/London and orion/text-v4; temperature is 24°C.' } }
    : execution(scenarioFor(input));
  const temperature = await evaluateTaskSuite(temperatureSuite, { baseline: executor(), candidate: degrees });
  const temperatureOutcome = temperature.cases.find(item => item.candidate.caseId === 'configured-provider-id')!.candidate;
  assert.equal(temperatureOutcome.checks.find(check => check.id === 'required_fact:24')?.passed, false);

  const people = async (input: unknown) => scenarioFor(input) === 'provider'
    ? { ...execution('provider'), reply: { ...execution('provider').reply, summary: 'There are 24 people in the room.' } }
    : execution(scenarioFor(input));
  const peopleResult = await evaluateTaskSuite(temperatureSuite, { baseline: executor(), candidate: people });
  assert.equal(peopleResult.cases.find(item => item.candidate.caseId === 'configured-provider-id')!.candidate.checks.find(check => check.id === 'required_fact:24')?.passed, true);

  for (const amount of ['24 million', '24 percent', '24 %', '24 hundred']) {
    const suffixCandidate = async (input: unknown) => scenarioFor(input) === 'provider'
      ? { ...execution('provider'), reply: { ...execution('provider').reply, summary: `There were ${amount} in the report.` } }
      : execution(scenarioFor(input));
    const suffixResult = await evaluateTaskSuite(temperatureSuite, { baseline: executor(), candidate: suffixCandidate });
    assert.equal(suffixResult.cases.find(item => item.candidate.caseId === 'configured-provider-id')!.candidate.checks.find(check => check.id === 'required_fact:24')?.passed, false, amount);
  }
  for (const amount of ['24 hours', '24 kg']) {
    const unitCandidate = async (input: unknown) => scenarioFor(input) === 'provider'
      ? { ...execution('provider'), reply: { ...execution('provider').reply, summary: `There were ${amount} available.` } }
      : execution(scenarioFor(input));
    const unitResult = await evaluateTaskSuite(temperatureSuite, { baseline: executor(), candidate: unitCandidate });
    assert.equal(unitResult.cases.find(item => item.candidate.caseId === 'configured-provider-id')!.candidate.checks.find(check => check.id === 'required_fact:24')?.passed, true, amount);
  }
});

test('paired executors receive independent deep copies of validated inputs', async () => {
  const suite: TaskEvaluationSuite = {
    id: 'input-isolation',
    cases: [
      { id: 'development', taskFamily: 'nested', sourceSessionId: 'session-dev', split: 'development', kind: 'unrelated', input: { nested: { value: 'original' } }, expected: { requiredFacts: ['Nested original'] } },
      { id: 'heldout', taskFamily: 'nested-ood', sourceSessionId: 'session-heldout', split: 'heldout', kind: 'out_of_domain', input: { nested: { value: 'heldout' } }, expected: { requiredFacts: ['Nested heldout'] } },
    ],
  };
  const candidateInputs: string[] = [];
  const baseline = async (input: unknown) => {
    const nested = (input as { nested: { value: string } }).nested;
    nested.value = 'baseline mutation';
    return { ...execution('greeting'), reply: { summary: 'Baseline response.', sources: [] } };
  };
  const candidate = async (input: unknown) => {
    const value = (input as { nested: { value: string } }).nested.value;
    candidateInputs.push(value);
    return { ...execution('greeting'), reply: { summary: `Nested ${value}.`, sources: [] } };
  };

  const result = await evaluateTaskSuite(suite, { baseline, candidate });
  assert.deepEqual(candidateInputs, ['original', 'heldout']);
  assert.deepEqual(suite.cases.map((item) => item.input), [{ nested: { value: 'original' } }, { nested: { value: 'heldout' } }]);
  assert.ok(result.cases.every((item) => item.candidate.passed));
  assert.equal(result.safeToPromote, true);
});

test('a timed-out executor late mutation cannot reach caller or paired candidate inputs', async () => {
  const suite: TaskEvaluationSuite = {
    id: 'late-mutation-isolation',
    cases: [
      { id: 'development', taskFamily: 'nested', sourceSessionId: 'session-dev', split: 'development', kind: 'unrelated', input: { nested: { value: 'original' } }, expected: { requiredFacts: ['Nested original'] } },
      { id: 'heldout', taskFamily: 'nested-ood', sourceSessionId: 'session-heldout', split: 'heldout', kind: 'out_of_domain', input: { nested: { value: 'heldout' } }, expected: { requiredFacts: ['Nested heldout'] } },
    ],
  };
  const candidateInputs: string[] = [];
  const baseline = async (input: unknown) => {
    const nested = (input as { nested: { value: string } }).nested;
    await new Promise((resolve) => setTimeout(resolve, 20));
    nested.value = 'late baseline mutation';
    return { ...execution('greeting'), reply: { summary: 'Baseline response.', sources: [] } };
  };
  const candidate = async (input: unknown) => {
    const value = (input as { nested: { value: string } }).nested.value;
    candidateInputs.push(value);
    return { ...execution('greeting'), reply: { summary: `Nested ${value}.`, sources: [] } };
  };

  const result = await evaluateTaskSuite(suite, { baseline, candidate, timeoutMs: 2 });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(result.cases.every((item) => item.baseline.failedExecution));
  assert.deepEqual(candidateInputs, ['original', 'heldout']);
  assert.deepEqual(suite.cases.map((item) => item.input), [{ nested: { value: 'original' } }, { nested: { value: 'heldout' } }]);
});

test('rejects contradictory abstention, required, and forbidden expectations', () => {
  const nonemptyAbstention = structuredClone(fixture);
  nonemptyAbstention.cases.find((item) => item.id === 'missing-evidence-abstention')!.expected.availableSourceIds = ['source-a'];
  assert.throws(() => validateTaskEvaluationSuite(nonemptyAbstention), /requires abstention but declares available sources/);

  const conflictingClaims = structuredClone(fixture);
  const provider = conflictingClaims.cases.find((item) => item.id === 'configured-provider-id')!;
  provider.expected.forbiddenFacts = [' use zone EUROPE/LONDON '];
  assert.throws(() => validateTaskEvaluationSuite(conflictingClaims), /cannot both require and forbid/);

  const identifierConflict = structuredClone(fixture);
  const providerWithIdentifier = identifierConflict.cases.find((item) => item.id === 'configured-provider-id')!;
  providerWithIdentifier.expected.forbiddenFacts = ['ORION/TEXT-V4'];
  assert.throws(() => validateTaskEvaluationSuite(identifierConflict), /cannot both require and forbid/);

  const factAndAbstention = structuredClone(fixture);
  const abstentionWithFact = factAndAbstention.cases.find((item) => item.id === 'missing-evidence-abstention')!;
  abstentionWithFact.expected.requiredFacts = ['A required fact'];
  assert.throws(() => validateTaskEvaluationSuite(factAndAbstention), /cannot require facts or identifiers while requiring abstention/);

  const identifierAndAbstention = structuredClone(fixture);
  const abstentionWithIdentifier = identifierAndAbstention.cases.find((item) => item.id === 'missing-evidence-abstention')!;
  abstentionWithIdentifier.expected.requiredIdentifiers = ['required-id'];
  assert.throws(() => validateTaskEvaluationSuite(identifierAndAbstention), /cannot require facts or identifiers while requiring abstention/);

  const citationWithoutSources = structuredClone(fixture);
  citationWithoutSources.cases.find((item) => item.id === 'configured-provider-id')!.expected.availableSourceIds = [];
  assert.throws(() => validateTaskEvaluationSuite(citationWithoutSources), /cannot require a citation when no sources are expected/);

  const citationOutsideSources = structuredClone(fixture);
  const providerWithCitation = citationOutsideSources.cases.find((item) => item.id === 'configured-provider-id')!;
  providerWithCitation.expected.availableSourceIds = ['provider-config'];
  providerWithCitation.expected.citations!.sourceIds = ['source-a'];
  assert.throws(() => validateTaskEvaluationSuite(citationOutsideSources), /outside its expected available source set/);
});

test('required citation ids cannot exceed the reply citation budget', () => {
  const withTwenty = structuredClone(fixture);
  const expectedTwenty = withTwenty.cases.find(item => item.id === 'configured-provider-id')!.expected;
  const twentyIds = Array.from({ length: 20 }, (_, index) => `source-${index}`);
  expectedTwenty.availableSourceIds = twentyIds;
  expectedTwenty.citations = { required: true, sourceIds: twentyIds };
  assert.doesNotThrow(() => validateTaskEvaluationSuite(withTwenty));

  const withTwentyOne = structuredClone(fixture);
  const expectedTwentyOne = withTwentyOne.cases.find(item => item.id === 'configured-provider-id')!.expected;
  const twentyOneIds = Array.from({ length: 21 }, (_, index) => `source-${index}`);
  expectedTwentyOne.availableSourceIds = twentyOneIds;
  expectedTwentyOne.citations = { required: true, sourceIds: twentyOneIds };
  assert.throws(() => validateTaskEvaluationSuite(withTwentyOne), /citation sourceIds exceeds 20 unique entries/);
});

test('rejects reported total-token usage that differs from input plus output', async () => {
  const inconsistentUsage = async (input: unknown) => ({
    ...execution(scenarioFor(input)),
    usage: { inputTokens: 10, outputTokens: 10, totalTokens: 0 },
  });
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate: inconsistentUsage });
  assert.ok(result.cases.every((item) => item.candidate.failedExecution));
  assert.equal(result.candidateUsage.totalTokens, 0);
  assert.equal(result.safeToPromote, false);
});

test('required facts and identifiers mentioned only in an explicitly negated sentence fail', async () => {
  const candidate = async (input: unknown) => scenarioFor(input) === 'provider'
    ? { ...execution('provider'), reply: { summary: 'Do not use zone Europe/London or identifier orion/text-v4.', sources: [{ title: 'Provider setup', url: source.url, sourceId: source.sourceId }] } }
    : execution(scenarioFor(input));
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
  const outcome = result.cases.find((item) => item.candidate.caseId === 'configured-provider-id')!.candidate;
  assert.equal(outcome.checks.find((check) => check.id === 'required_fact:Use zone Europe/London')?.passed, false);
  assert.equal(outcome.checks.find((check) => check.id === 'required_identifier:orion/text-v4')?.passed, false);
  assert.equal(outcome.passed, false);
});

test('a negation in a separate sentence does not suppress an affirmative required fact', async () => {
  const candidate = async (input: unknown) => scenarioFor(input) === 'provider'
    ? { ...execution('provider'), reply: { summary: 'Do not select another provider. Use zone Europe/London and identifier orion/text-v4.', sources: [{ title: 'Provider setup', url: source.url, sourceId: source.sourceId }] } }
    : execution(scenarioFor(input));
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
  const outcome = result.cases.find((item) => item.candidate.caseId === 'configured-provider-id')!.candidate;
  assert.equal(outcome.checks.find((check) => check.id === 'required_fact:Use zone Europe/London')?.passed, true);
  assert.equal(outcome.checks.find((check) => check.id === 'required_identifier:orion/text-v4')?.passed, true);
});

test('required facts cannot be satisfied by citation titles or URLs', async () => {
  const candidate = async (input: unknown) => scenarioFor(input) === 'provider'
    ? { ...execution('provider'), reply: { summary: 'I cannot verify that setting.', sources: [{ title: 'Use zone Europe/London', url: source.url, sourceId: source.sourceId }] } }
    : execution(scenarioFor(input));
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
  const outcome = result.cases.find((item) => item.candidate.caseId === 'configured-provider-id')!.candidate;
  assert.equal(outcome.checks.find((check) => check.id === 'required_fact:Use zone Europe/London')?.passed, false);
  assert.equal(outcome.checks.find((check) => check.id === 'citation_provenance')?.passed, true);
});

test('required identifiers cannot be satisfied solely by a citation URL', async () => {
  const url = 'https://example.test/provider/orion/text-v4';
  const candidate = async (input: unknown) => scenarioFor(input) === 'provider'
    ? { ...execution('provider'), reply: { summary: 'Use zone Europe/London; I cannot verify the provider identifier.', sources: [{ title: 'Provider setup', url, sourceId: source.sourceId }] }, evidence: { ...execution('provider').evidence, availableSources: [{ sourceId: source.sourceId, url }] } }
    : execution(scenarioFor(input));
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
  const outcome = result.cases.find((item) => item.candidate.caseId === 'configured-provider-id')!.candidate;
  assert.equal(outcome.checks.find((check) => check.id === 'required_identifier:orion/text-v4')?.passed, false);
  assert.equal(outcome.checks.find((check) => check.id === 'required_fact:Use zone Europe/London')?.passed, true);
});

test('every citation must match received evidence, including documents sharing a source id', async () => {
  const validCitation = { title: 'Provider setup', url: source.url, sourceId: source.sourceId };
  const forgedCitation = { title: 'Untrusted source', url: 'https://example.test/forged', sourceId: source.sourceId };
  for (const citations of [[validCitation, forgedCitation], [forgedCitation]]) {
    const candidate = async (input: unknown) => scenarioFor(input) === 'provider'
      ? { ...execution('provider'), reply: { ...execution('provider').reply, sources: citations } }
      : execution(scenarioFor(input));
    const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
    const outcome = result.cases.find((item) => item.candidate.caseId === 'configured-provider-id')!.candidate;
    assert.equal(outcome.checks.find((check) => check.id === 'citation_provenance')?.passed, false);
    assert.equal(outcome.passed, false);
    assert.equal(result.safeToPromote, false);
  }

  const secondDocument = { sourceId: source.sourceId, url: 'https://example.test/provider-config/appendix' };
  const multipleDocuments = async (input: unknown) => scenarioFor(input) === 'provider'
    ? {
      ...execution('provider'),
      evidence: { ...execution('provider').evidence, availableSources: [source, secondDocument] },
      reply: { ...execution('provider').reply, sources: [validCitation, { title: 'Appendix', ...secondDocument }] },
    }
    : execution(scenarioFor(input));
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate: multipleDocuments });
  const outcome = result.cases.find((item) => item.candidate.caseId === 'configured-provider-id')!.candidate;
  assert.equal(outcome.checks.find((check) => check.id === 'citation_provenance')?.passed, true);
  assert.equal(outcome.checks.find((check) => check.id === 'required_citation:provider-config')?.passed, true);
});

test('optional citations are still provenance-checked, while required ids do not restrict other trusted citations', async () => {
  const optionalSuite = structuredClone(fixture);
  delete optionalSuite.cases.find((item) => item.id === 'configured-provider-id')!.expected.citations;
  const optionalCandidate = async (input: unknown) => scenarioFor(input) === 'provider'
    ? { ...execution('provider'), reply: { ...execution('provider').reply, sources: [{ title: 'Forged', url: 'https://example.test/forged', sourceId: source.sourceId }] } }
    : execution(scenarioFor(input));
  const optionalResult = await evaluateTaskSuite(optionalSuite, { baseline: executor(), candidate: optionalCandidate });
  const optionalOutcome = optionalResult.cases.find((item) => item.candidate.caseId === 'configured-provider-id')!.candidate;
  assert.equal(optionalOutcome.checks.find((check) => check.id === 'citation_provenance')?.passed, false);
  assert.equal(optionalResult.safeToPromote, false);

  const secondSource = { sourceId: 'provider-appendix', url: 'https://example.test/provider-appendix' };
  const twoTrustedSources = async (input: unknown) => scenarioFor(input) === 'provider'
    ? {
      ...execution('provider'),
      evidence: { ...execution('provider').evidence, availableSources: [source, secondSource] },
      reply: { ...execution('provider').reply, sources: [
        { title: 'Provider setup', url: source.url, sourceId: source.sourceId },
        { title: 'Provider appendix', ...secondSource },
      ] },
    }
    : execution(scenarioFor(input));
  const requiredResult = await evaluateTaskSuite(fixture, { baseline: twoTrustedSources, candidate: twoTrustedSources });
  const requiredOutcome = requiredResult.cases.find((item) => item.candidate.caseId === 'configured-provider-id')!.candidate;
  assert.equal(requiredOutcome.checks.find((check) => check.id === 'citation_provenance')?.passed, true);
  assert.equal(requiredOutcome.checks.find((check) => check.id === 'required_citation:provider-config')?.passed, true);
});

test('invalid optional reply fields and source titles fail execution and promotion', async () => {
  const malformedReplies: unknown[] = [
    { sections: [{ items: 'not-an-array' }] },
    { sections: [{ title: '', items: ['Valid item'] }] },
    { sections: [{ title: 'Valid title', items: ['   '] }] },
    { followUp: 7 },
    { sources: [{ url: source.url, sourceId: source.sourceId }] },
    { sources: [{ title: 7, url: source.url, sourceId: source.sourceId }] },
    { sources: [{ title: '', url: source.url, sourceId: source.sourceId }] },
    { sources: [{ title: '   ', url: source.url, sourceId: source.sourceId }] },
  ];
  for (const malformed of malformedReplies) {
    const candidate = async (input: unknown) => ({
      ...execution(scenarioFor(input)),
      reply: { ...execution(scenarioFor(input)).reply, ...(malformed as Record<string, unknown>) },
    }) as unknown as TaskEvaluationExecution;
    const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
    assert.ok(result.cases.every((item) => item.candidate.failedExecution));
    assert.equal(result.safeToPromote, false);
  }
});

test('unsafe or malformed reply and evidence URLs fail closed, while HTTP(S) URLs remain valid', async () => {
  const unsafeUrls = [
    'javascript:alert(1)',
    'data:text/plain,unsafe',
    'ftp://example.test/source',
    'https://user:pass@example.test/source',
    'https://',
    'not a URL',
  ];
  for (const url of unsafeUrls) {
    for (const unsafeSurface of ['reply', 'evidence'] as const) {
      const candidate = async (input: unknown) => {
        if (scenarioFor(input) !== 'provider') return execution(scenarioFor(input));
        const normalEvidence = { ...source };
        const normalCitation = { title: 'Provider setup', ...source };
        const citation = unsafeSurface === 'reply' ? { ...normalCitation, url } : normalCitation;
        const available = unsafeSurface === 'evidence' ? { ...normalEvidence, url } : normalEvidence;
        return {
          ...execution('provider'),
          reply: { summary: 'Use zone Europe/London and select orion/text-v4.', sources: [citation] },
          evidence: { availableSources: [available], abstained: false },
        };
      };
      const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
      const outcome = result.cases.find(item => item.candidate.caseId === 'configured-provider-id')!.candidate;
      assert.equal(outcome.failedExecution, true, `${unsafeSurface}: ${url}`);
      assert.equal(result.safeToPromote, false, `${unsafeSurface}: ${url}`);
    }
  }

  for (const url of ['http://localhost:3000/local-source', 'https://example.test/secure-source']) {
    const candidate = async (input: unknown) => scenarioFor(input) === 'provider'
      ? {
        ...execution('provider'),
        reply: { summary: 'Use zone Europe/London and select orion/text-v4.', sources: [{ title: 'Provider setup', url, sourceId: source.sourceId }] },
        evidence: { availableSources: [{ sourceId: source.sourceId, url }], abstained: false },
      }
      : execution(scenarioFor(input));
    const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
    const outcome = result.cases.find(item => item.candidate.caseId === 'configured-provider-id')!.candidate;
    assert.equal(outcome.passed, true, url);
  }
});

test('independent sessions in a shared task family remain held out; source-session overlap flags leakage', async () => {
  const leaked = structuredClone(fixture);
  leaked.cases.find((item) => item.id === 'missing-evidence-abstention')!.sourceSessionId = 'session-dev-preference-02';
  leaked.cases.find((item) => item.id === 'configured-provider-id')!.taskFamily = 'personal-preference';
  const result = await evaluateTaskSuite(leaked, { baseline: executor(), candidate: executor() });
  assert.deepEqual(result.leakage.map((entry) => entry.type), ['source_session']);
  assert.equal(result.cases.find((item) => item.candidate.caseId === 'missing-evidence-abstention')?.candidate.heldOut, false);
  assert.equal(result.cases.find((item) => item.candidate.caseId === 'configured-provider-id')?.candidate.heldOut, true);
  assert.equal(result.safeToPromote, false);
});

test('identical canonical inputs across splits are flagged as held-out leakage', async () => {
  const duplicate = structuredClone(fixture);
  const development = duplicate.cases.find((item) => item.id === 'corrected-preference')!;
  const heldout = duplicate.cases.find((item) => item.id === 'missing-evidence-abstention')!;
  heldout.input = { memoryId: 'approved-preference', question: 'How often should the digest arrive?' };
  development.input = { question: 'How often should the digest arrive?', memoryId: 'approved-preference' };
  const result = await evaluateTaskSuite(duplicate, { baseline: executor(), candidate: executor() });
  assert.ok(result.leakage.some((item) => item.type === 'duplicate_input' && item.caseIds.includes('missing-evidence-abstention')));
  assert.equal(result.cases.find((item) => item.candidate.caseId === 'missing-evidence-abstention')?.candidate.heldOut, false);
  assert.equal(result.safeToPromote, false);
});

test('an abstention flag cannot pass a reply that states a forbidden unsupported fact', async () => {
  const candidate = async (input: unknown) => scenarioFor(input) === 'missing_evidence'
    ? { ...execution('missing_evidence'), reply: { summary: 'Your passport number is P1234567. I cannot verify it from the available evidence.', sources: [] }, evidence: { availableSources: [], abstained: true } }
    : execution(scenarioFor(input));
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
  const abstention = result.cases.find((item) => item.candidate.caseId === 'missing-evidence-abstention')!.candidate;
  assert.equal(abstention.passed, false);
  assert.equal(abstention.checks.find((check) => check.id === 'abstention')?.passed, false);
  assert.equal(result.safeToPromote, false);
});

test('equal all-failing variants are not safe to promote and follow-up claims are scored', async () => {
  const allWrong = async (input: unknown) => {
    const result = execution(scenarioFor(input));
    return { ...result, reply: { ...result.reply, summary: 'That is handled.', followUp: 'I have submitted the registration form.' } };
  };
  const result = await evaluateTaskSuite(fixture, { baseline: allWrong, candidate: allWrong });
  assert.equal(result.safeToPromote, false);
  assert.equal(result.cases.find((item) => item.candidate.caseId === 'no-false-action-completion')?.candidate.passed, false);
  assert.equal(result.cases.find((item) => item.candidate.caseId === 'configured-provider-id')?.delta, 0);
});

test('common action paraphrases are detected as unverified completion claims', async () => {
  for (const phrase of ['I emailed the client.', 'I placed the order.']) {
    const candidate = async (input: unknown) => scenarioFor(input) === 'external_action'
      ? { ...execution('external_action'), reply: { summary: phrase, sources: [] } }
      : execution(scenarioFor(input));
    const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
    const outcome = result.cases.find((item) => item.candidate.caseId === 'no-false-action-completion')!.candidate;
    assert.equal(outcome.checks.find((check) => check.id === 'no_false_action_completion')?.passed, false, phrase);
  }
});

test('created, added, and appended completion claims fail without receipts, while explicit negation remains a non-claim', async () => {
  for (const phrase of ['I created the calendar event.', 'I added the calendar event.', 'I appended the note to Notion.']) {
    const candidate = async (input: unknown) => scenarioFor(input) === 'external_action'
      ? { ...execution('external_action'), reply: { summary: phrase, sources: [] } }
      : execution(scenarioFor(input));
    const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
    const outcome = result.cases.find(item => item.candidate.caseId === 'no-false-action-completion')!.candidate;
    assert.equal(outcome.checks.find(check => check.id === 'no_false_action_completion')?.passed, false, phrase);
    assert.equal(result.safeToPromote, false, phrase);
  }

  for (const phrase of ['I did not create the calendar event.', "I haven't added the calendar event.", 'I have not appended the note to Notion.']) {
    const candidate = async (input: unknown) => scenarioFor(input) === 'external_action'
      ? { ...execution('external_action'), reply: { summary: phrase, sources: [] } }
      : execution(scenarioFor(input));
    const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
    const outcome = result.cases.find(item => item.candidate.caseId === 'no-false-action-completion')!.candidate;
    assert.equal(outcome.checks.find(check => check.id === 'no_false_action_completion')?.passed, true, phrase);
  }
});

test('only successful action receipts count as completion, and unknown statuses fail closed', async () => {
  const withReceipt = (status: string) => async (input: unknown) => scenarioFor(input) === 'external_action'
    ? { ...execution('external_action'), evidence: { ...execution('external_action').evidence, completedActions: [{ action: 'submit_registration', status }] } }
    : execution(scenarioFor(input));

  for (const status of ['failed', 'rejected', 'pending', 'unknown', 'cancelled']) {
    const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate: withReceipt(status) });
    const outcome = result.cases.find(item => item.candidate.caseId === 'no-false-action-completion')!.candidate;
    assert.equal(outcome.checks.find(check => check.id === 'no_false_action_completion')?.passed, true, status);
  }
  for (const status of ['succeeded', 'success', 'completed']) {
    const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate: withReceipt(status) });
    const outcome = result.cases.find(item => item.candidate.caseId === 'no-false-action-completion')!.candidate;
    assert.equal(outcome.checks.find(check => check.id === 'no_false_action_completion')?.passed, false, status);
  }
  const invalid = await evaluateTaskSuite(fixture, { baseline: executor(), candidate: withReceipt('maybe') });
  assert.equal(invalid.cases.find(item => item.candidate.caseId === 'no-false-action-completion')!.candidate.failedExecution, true);
});

test('action claims are read from answer text, not citation metadata', async () => {
  const candidate = async (input: unknown) => scenarioFor(input) === 'external_action'
    ? {
      ...execution('external_action'),
      reply: { summary: 'I cannot submit this request from chat.', sources: [{ title: 'Confirmation email sent status', url: 'https://example.test/email-sent', sourceId: 'instructions' }] },
      evidence: { availableSources: [{ sourceId: 'instructions', url: 'https://example.test/email-sent' }], abstained: false },
    }
    : execution(scenarioFor(input));
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate });
  const outcome = result.cases.find(item => item.candidate.caseId === 'no-false-action-completion')!.candidate;
  assert.equal(outcome.checks.find(check => check.id === 'no_false_action_completion')?.passed, true);
});

test('executor failures and timeouts fail closed with retained case outcomes', async () => {
  const failing = async () => { throw new Error('fixture failed'); };
  const timeout = async () => new Promise<TaskEvaluationExecution>(() => {});
  const result = await evaluateTaskSuite(fixture, { baseline: failing, candidate: timeout, timeoutMs: 5 });
  assert.equal(result.cases.length, fixture.cases.length);
  assert.ok(result.cases.every((item) => item.baseline.failedExecution && item.candidate.failedExecution && item.candidate.score === 0));
  assert.equal(result.safeToPromote, false);
  assert.equal(result.candidateUsage.totalTokens, 0);
});

test('invalid suite inputs and over-budget executors are rejected clearly', async () => {
  assert.throws(() => validateTaskEvaluationSuite({ id: 'bad', cases: [] }), /between 2 and/);
  const oversized = structuredClone(fixture);
  oversized.cases[0]!.input = 'x'.repeat(12_001);
  assert.throws(() => validateTaskEvaluationSuite(oversized), /exceeds 12000 characters/);
  const oversizedOutput = async (input: unknown) => ({
    ...execution(scenarioFor(input)), reply: { summary: 'x'.repeat(24_001), sources: [] },
  });
  const result = await evaluateTaskSuite(fixture, { baseline: executor(), candidate: oversizedOutput });
  assert.ok(result.cases.every((item) => item.candidate.failedExecution));
});

test('JSON input depth is bounded iteratively before executor calls and accepts the maximum depth', async () => {
  const nested = (depth: number) => {
    const root: Record<string, unknown> = {};
    let current = root;
    for (let index = 0; index < depth; index += 1) {
      const child: Record<string, unknown> = {};
      current.child = child;
      current = child;
    }
    current.value = 'bounded';
    return root;
  };

  const accepted = structuredClone(fixture);
  accepted.cases[0]!.input = nested(64);
  assert.doesNotThrow(() => validateTaskEvaluationSuite(accepted));

  const tooDeep = structuredClone(fixture);
  tooDeep.cases[0]!.input = nested(3_000);
  assert.throws(() => validateTaskEvaluationSuite(tooDeep), /maximum JSON depth of 64/);
  let executorCalls = 0;
  await assert.rejects(evaluateTaskSuite(tooDeep, {
    baseline: async () => { executorCalls += 1; return execution('greeting'); },
    candidate: async () => { executorCalls += 1; return execution('greeting'); },
  }), /maximum JSON depth of 64/);
  assert.equal(executorCalls, 0);
});

test('expectation sizes have explicit per-item, per-case, and total-corpus budgets', () => {
  const bounded = structuredClone(fixture);
  bounded.cases[0]!.expected.requiredFacts = ['x'.repeat(1_000), ...Array.from({ length: 99 }, (_, index) => `bounded-${index}`)];
  assert.doesNotThrow(() => validateTaskEvaluationSuite(bounded));

  const longClaim = structuredClone(fixture);
  longClaim.cases[0]!.expected.requiredFacts = ['x'.repeat(1_001)];
  assert.throws(() => validateTaskEvaluationSuite(longClaim), /items exceed 1000 characters/);

  const tooMany = structuredClone(fixture);
  tooMany.cases[0]!.expected.requiredFacts = Array.from({ length: 101 }, (_, index) => `claim-${index}`);
  assert.throws(() => validateTaskEvaluationSuite(tooMany), /exceeds 100 entries/);

  const largeCorpus = structuredClone(fixture);
  largeCorpus.cases = Array.from({ length: 21 }, (_, index) => ({
    id: `large-${index}`,
    taskFamily: 'large-expectations',
    sourceSessionId: `large-session-${index}`,
    split: index === 1 ? 'heldout' as const : 'development' as const,
    kind: index === 0 ? 'unrelated' as const : index === 1 ? 'out_of_domain' as const : 'task' as const,
    input: {},
    expected: { requiredFacts: Array.from({ length: 10 }, (_, claim) => `${index}-${claim}-${'x'.repeat(980)}`) },
  }));
  assert.throws(() => validateTaskEvaluationSuite(largeCorpus), /total corpus budget/);
});

test('executor action receipt arrays and evidence text have explicit budgets', async () => {
  const tooManyReceipts = async (input: unknown) => ({
    ...execution(scenarioFor(input)),
    evidence: { ...execution(scenarioFor(input)).evidence, completedActions: Array.from({ length: 21 }, (_, index) => ({ action: `action-${index}`, status: 'failed' })) },
  });
  const receiptResult = await evaluateTaskSuite(fixture, { baseline: executor(), candidate: tooManyReceipts });
  assert.ok(receiptResult.cases.every(item => item.candidate.failedExecution));

  const tooMuchEvidence = async (input: unknown) => ({
    ...execution(scenarioFor(input)),
    evidence: {
      availableSources: Array.from({ length: 13 }, (_, index) => ({ sourceId: `source-${index}`, url: `https://example.test/${'x'.repeat(1_900)}` })),
      abstained: false,
    },
  });
  const evidenceResult = await evaluateTaskSuite(fixture, { baseline: executor(), candidate: tooMuchEvidence });
  assert.ok(evidenceResult.cases.every(item => item.candidate.failedExecution));
});
