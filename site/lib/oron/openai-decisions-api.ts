import { fetchOpenAI } from './openai-runtime-fetch';
import {
  assertRecord,
  OpenAIApiError,
  parseOpenAIError,
  requestSignal,
  requiredApiKey,
  toOpenAIApiError,
  type OpenAIApiClientOptions,
} from './openai-api-errors.ts';

const ENDPOINT = 'https://api.openai.com/v1/decisions';
const DEFAULT_TIMEOUT_MS = 15_000;
export const DECISIONS_MODEL = 'gpt-6-luna' as const;

export type DecisionInputPart =
  | { type: 'input_text'; text: string; prompt_cache_breakpoint?: Record<string, unknown> }
  | { type: 'input_image'; image_url: string; detail?: 'auto' | 'low' | 'high'; prompt_cache_breakpoint?: Record<string, unknown> }
  | { type: 'input_json'; data: unknown };
export type DecisionInputMessage = { role: 'system' | 'developer' | 'user' | 'assistant'; content: string | DecisionInputPart[]; type?: string; phase?: string };
export type DecisionInput = string | DecisionInputMessage[];
export type DecisionInstructions = string | Array<Extract<DecisionInputPart, { type: 'input_text' | 'input_image' }>>;

export type PredicateQuestion = { type: 'predicate'; name?: string; instructions: DecisionInstructions };
export type ChoiceQuestion = { type: 'choice'; name?: string; instructions: DecisionInstructions; choices: Array<{ value: string; description?: string }> };
export type ScoreQuestion = { type: 'score'; name?: string; instructions: DecisionInstructions; levels: Array<{ label: string; description?: string }> };
export type DecisionQuestion = PredicateQuestion | ChoiceQuestion | ScoreQuestion;

export type DecisionProbability = { value: string | number; probability: number; label?: string };
export type DecisionAnswer =
  | { type: 'predicate'; name: string | null; probability: number }
  | { type: 'choice'; name: string | null; choice: string; confidence: number; probabilities?: DecisionProbability[] }
  | { type: 'score'; name: string | null; score: number; confidence: number; probabilities?: DecisionProbability[] }
  | { type: 'refusal'; name: string | null };
export type DecisionResult = { answers: DecisionAnswer[]; model: string; usage?: Record<string, unknown> };

function finiteUnit(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new OpenAIApiError(`OpenAI returned an invalid ${field} in a Decisions API answer.`, 'protocol');
  }
  return value;
}

function parseAnswer(value: unknown, question: DecisionQuestion): DecisionAnswer {
  const answer = assertRecord(value, 'decision answer');
  const name = answer.name === null || typeof answer.name === 'string' ? answer.name : null;
  if (answer.type === 'refusal') return { type: 'refusal', name };
  if (answer.type !== question.type) throw new OpenAIApiError('OpenAI returned a Decisions API answer with a mismatched type.', 'protocol');
  if (answer.type === 'predicate') return { type: 'predicate', name, probability: finiteUnit(answer.probability, 'probability') };
  if (answer.type === 'choice') {
    if (question.type !== 'choice') throw new OpenAIApiError('OpenAI returned a Decisions API answer with a mismatched type.', 'protocol');
    if (typeof answer.choice !== 'string' || !question.choices.some(option => option.value === answer.choice)) {
      throw new OpenAIApiError('OpenAI returned a choice outside the supplied options.', 'protocol');
    }
    return { type: 'choice', name, choice: answer.choice, confidence: finiteUnit(answer.confidence, 'confidence'), probabilities: parseProbabilities(answer.probabilities) };
  }
  if (answer.type === 'score') {
    if (question.type !== 'score') throw new OpenAIApiError('OpenAI returned a Decisions API answer with a mismatched type.', 'protocol');
    if (typeof answer.score !== 'number' || !Number.isFinite(answer.score) || answer.score < 0 || answer.score > question.levels.length - 1) {
      throw new OpenAIApiError('OpenAI returned a score outside the supplied rubric.', 'protocol');
    }
    return { type: 'score', name, score: answer.score, confidence: finiteUnit(answer.confidence, 'confidence'), probabilities: parseProbabilities(answer.probabilities) };
  }
  throw new OpenAIApiError('OpenAI returned an unsupported Decisions API answer type.', 'protocol');
}

function parseProbabilities(value: unknown): DecisionProbability[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new OpenAIApiError('OpenAI returned invalid answer probabilities.', 'protocol');
  return value.map(entry => {
    const item = assertRecord(entry, 'answer probability');
    if ((typeof item.value !== 'string' && typeof item.value !== 'number') || (typeof item.value === 'number' && !Number.isFinite(item.value))) {
      throw new OpenAIApiError('OpenAI returned an invalid answer probability value.', 'protocol');
    }
    return { value: item.value, probability: finiteUnit(item.probability, 'probability'), ...(typeof item.label === 'string' ? { label: item.label } : {}) };
  });
}

export function createOpenAIDecisionsApi(options: OpenAIApiClientOptions) {
  const apiKey = requiredApiKey(options.apiKey);
  const fetcher = options.fetcher ?? fetchOpenAI;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return {
    async createDecision(request: { input: DecisionInput; questions: DecisionQuestion[]; promptCacheKey?: string; promptCacheOptions?: { mode?: 'automatic' | 'explicit'; ttl?: string } }, signal?: AbortSignal): Promise<DecisionResult> {
      if (!request.questions.length || request.questions.length > 400) {
        throw new OpenAIApiError('The Decisions API accepts between 1 and 400 questions per request.', 'protocol');
      }
      for (const question of request.questions) {
        if (!question.instructions || (question.type === 'choice' && (!question.choices.length || question.choices.length > 1000)) || (question.type === 'score' && (!question.levels.length || question.levels.length > 1000))) {
          throw new OpenAIApiError('A Decisions API question is missing instructions or required options.', 'protocol');
        }
      }
      const body = {
        model: DECISIONS_MODEL,
        input: request.input,
        questions: request.questions,
        ...(request.promptCacheKey ? { prompt_cache_key: request.promptCacheKey } : {}),
        ...(request.promptCacheOptions ? { prompt_cache_options: request.promptCacheOptions } : {}),
      };
      let response: Response;
      try {
        response = await fetcher(ENDPOINT, {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          redirect: 'manual',
          signal: requestSignal(timeoutMs, signal),
        });
        if (!response.ok) throw await parseOpenAIError(response);
      } catch (error) { throw toOpenAIApiError(error); }
      let raw: unknown;
      try { raw = await response.json(); }
      catch (error) { throw new OpenAIApiError('OpenAI returned an invalid Decisions API JSON response.', 'protocol', {}, { cause: error }); }
      const result = assertRecord(raw, 'Decisions API');
      if (result.model !== DECISIONS_MODEL || !Array.isArray(result.answers) || result.answers.length !== request.questions.length) {
        throw new OpenAIApiError('OpenAI returned an incomplete or unexpected Decisions API response.', 'protocol');
      }
      const usage = result.usage === undefined ? undefined : assertRecord(result.usage, 'usage');
      return { answers: result.answers.map((answer, index) => parseAnswer(answer, request.questions[index])), model: DECISIONS_MODEL, ...(usage ? { usage } : {}) };
    },
  };
}

export type OpenAIDecisionsApi = ReturnType<typeof createOpenAIDecisionsApi>;
