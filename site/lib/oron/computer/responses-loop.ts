// OpenAI Responses wire format for the executor: three strict custom function tools on the outer conversation
// and the built-in computer tool on the inner one. This module creates no resources and persists nothing.
// https://developers.openai.com/api/docs/guides/tools-computer-use
import { ComputerError } from './contracts.ts';

export const RESPONSES_ENDPOINT = 'https://api.openai.com/v1/responses';
const id = { type: 'string', description: 'Use the exact value you were given.' };
const fn = (name: string, description: string, properties: Record<string, unknown>) => ({ type: 'function', name, description, strict: true, parameters: { type: 'object', additionalProperties: false, required: Object.keys(properties), properties } });
export const OUTER_TOOLS = [
  fn('create_sandbox_vm', 'Lease the single disposable cloud computer for this job. Oron chooses the provider, size and lifetime.', { job_id: id }),
  fn('run_computer_task', 'Carry out a read-only instruction on the leased cloud computer using screenshots, mouse and keyboard. Returns what was observed.', { job_id: id, lease_id: id, instruction: { type: 'string', description: 'What to look for or open, in plain words.' } }),
  fn('destroy_sandbox_vm', 'Release the leased cloud computer when the work is finished.', { job_id: id, lease_id: id }),
] as const;
export type OuterToolName = 'create_sandbox_vm' | 'run_computer_task' | 'destroy_sandbox_vm';
export const COMPUTER_TOOLS = [{ type: 'computer' }] as const;

type Item = Record<string, unknown> & { type?: string };
export type ResponsesClient = { create(body: Record<string, unknown>, signal: AbortSignal): Promise<{ id: string; output: Item[] }> };
export type ResponsesClientOptions = { apiKey: string; model: string; fetcher?: typeof fetch; timeoutMs: number; /** Caps on one request and one response body. */ requestBytes: number; responseBytes: number };

export function createResponsesClient(options: ResponsesClientOptions): ResponsesClient {
  if (!options.apiKey) throw new ComputerError(503, 'The model key for the cloud computer is not configured.', 'not_configured');
  if (!options.model) throw new ComputerError(503, 'The cloud computer model is not configured.', 'not_configured');
  const fetcher = options.fetcher ?? fetch;
  return {
    async create(body, signal) {
      let response: Response;
      // `store: true` is required for previous_response_id; see docs/architecture.md for what OpenAI then retains.
      const payload = JSON.stringify({ model: options.model, store: true, ...body });
      if (payload.length > options.requestBytes) throw new ComputerError(502, 'A model request was larger than the limit.', 'too_large');
      try {
        response = await fetcher(RESPONSES_ENDPOINT, { method: 'POST', redirect: 'manual', headers: { authorization: `Bearer ${options.apiKey}`, 'content-type': 'application/json' }, body: payload, signal: AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)]) });
      } catch (error) {
        if (signal.aborted) throw signal.reason;
        throw new ComputerError(502, error instanceof DOMException && error.name === 'TimeoutError' ? 'The model did not answer in time.' : 'The model could not be reached.', 'model_unavailable');
      }
      if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new ComputerError(502, `The model request failed (HTTP ${response.status}).`, 'model_error'); }
      const text = await response.text().catch(() => '');
      if (text.length > options.responseBytes) throw new ComputerError(502, 'A model response was larger than the limit.', 'too_large');
      let data: { id?: unknown; output?: unknown } | null = null; try { data = JSON.parse(text); } catch { data = null; }
      if (!data || typeof data.id !== 'string' || !Array.isArray(data.output)) throw new ComputerError(502, 'The model returned an unexpected response.', 'model_protocol');
      return { id: data.id, output: data.output as Item[] };
    },
  };
}

const outputText = (output: Item[]) => output.filter(item => item.type === 'message').flatMap(item => Array.isArray(item.content) ? item.content as Item[] : []).map(part => typeof part.text === 'string' ? part.text : '').join('').trim();
const toBase64 = (bytes: Uint8Array) => { let out = ''; for (let index = 0; index < bytes.length; index += 0x8000) out += String.fromCharCode(...bytes.subarray(index, index + 0x8000)); return btoa(out); };

export type OuterCall = { name: string; args: unknown; callId: string };
export type OuterOutcome = { turns: number; text: string; reason: 'final' | 'turn_limit' | 'stopped' };
/** Outer conversation: the model may only call the three function tools. `handle` returns the tool output and may stop the run. */
export async function runOuterLoop(options: {
  client: ResponsesClient; instructions: string; input: string; maxTurns: number; signal: AbortSignal;
  handle(call: OuterCall): Promise<{ output: string; stop?: boolean }>;
}): Promise<OuterOutcome> {
  let previous: string | undefined, input: unknown = options.input, turns = 0;
  for (;;) {
    if (turns >= options.maxTurns) return { turns, text: '', reason: 'turn_limit' };
    options.signal.throwIfAborted();
    const response = await options.client.create({ instructions: options.instructions, tools: OUTER_TOOLS, tool_choice: 'auto', parallel_tool_calls: false, input, ...(previous ? { previous_response_id: previous } : {}) }, options.signal);
    turns++; previous = response.id;
    const calls = response.output.filter(item => item.type === 'function_call');
    if (!calls.length) return { turns, text: outputText(response.output).slice(0, 600), reason: 'final' };
    const outputs: Item[] = []; let stop = false;
    for (const call of calls) {
      let args: unknown = null; try { args = JSON.parse(String(call.arguments ?? '')); } catch { args = null; }
      // After a stop, later calls in the same turn are answered but not executed.
      const result: { output: string; stop?: boolean } = stop ? { output: JSON.stringify({ error: 'The job has ended.' }) } : await options.handle({ name: String(call.name ?? ''), args, callId: String(call.call_id ?? '') });
      outputs.push({ type: 'function_call_output', call_id: String(call.call_id ?? ''), output: result.output });
      stop ||= !!result.stop;
    }
    if (stop) return { turns, text: '', reason: 'stopped' };
    input = outputs;
  }
}

export type ComputerOutcome = { turns: number; text: string; reason: 'final' | 'turn_limit' | 'refused' | 'safety_check' | 'stopped'; detail: string };
/** Inner conversation with the built-in computer tool. `execute` applies one batch (after its own policy check) and `capture` returns the screen. */
export async function runComputerLoop(options: {
  client: ResponsesClient; instructions: string; task: string; maxTurns: number; signal: AbortSignal; reportSchema: unknown;
  execute(actions: unknown): Promise<{ ok: true } | { ok: false; reason: string; stop?: 'refused' | 'stopped' }>;
  capture(): Promise<Uint8Array>;
}): Promise<ComputerOutcome> {
  const base = { instructions: options.instructions, tools: COMPUTER_TOOLS, truncation: 'auto', text: { format: { type: 'json_schema', name: 'computer_report', strict: true, schema: options.reportSchema } } };
  let previous: string | undefined, input: unknown = options.task, turns = 0;
  for (;;) {
    if (turns >= options.maxTurns) return { turns, text: '', reason: 'turn_limit', detail: 'The turn limit for the computer task was reached.' };
    options.signal.throwIfAborted();
    const response = await options.client.create({ ...base, input, ...(previous ? { previous_response_id: previous } : {}) }, options.signal);
    turns++; previous = response.id;
    const calls = response.output.filter(item => item.type === 'computer_call');
    if (!calls.length) return { turns, text: outputText(response.output), reason: 'final', detail: '' };
    const outputs: Item[] = [];
    for (const call of calls) {
      // A pending safety check is never acknowledged here: the run stops and reports it.
      if (Array.isArray(call.pending_safety_checks) && call.pending_safety_checks.length) return { turns, text: '', reason: 'safety_check', detail: 'The model raised a safety check that needs a person.' };
      const actions = Array.isArray(call.actions) ? call.actions : call.action ? [call.action] : [];
      const result = await options.execute(actions);
      if (!result.ok) return { turns, text: '', reason: result.stop ?? 'refused', detail: result.reason };
      const image = await options.capture();
      outputs.push({ type: 'computer_call_output', call_id: String(call.call_id ?? ''), output: { type: 'computer_screenshot', image_url: `data:image/png;base64,${toBase64(image)}`, detail: 'original' } });
    }
    input = outputs;
  }
}
