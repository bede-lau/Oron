import { AGENT_RUNTIME_PART_BYTES, agentRuntimeConfig, agentRuntimeUsesParts, sendAgentRuntime, sendAgentRuntimeInParts } from './agent-runtime-client';
import { runtime } from './store';

const openAIOrigin = 'https://api.openai.com';
const audioPath = '/v1/audio/transcriptions';
const requestLimit = 16 * 1024 * 1024;

function encodeBinary(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  let characters = '';
  for (let offset = 0; offset < bytes.length; offset += 16_384) {
    characters += String.fromCharCode(...bytes.subarray(offset, offset + 16_384));
  }
  return btoa(characters);
}

/** Existing providers, payloads and caller deadlines stay authoritative. */
export async function fetchOpenAI(input: string | URL, init: RequestInit = {}) {
  const config = agentRuntimeConfig(runtime());
  if (!config) return fetch(input, init);

  const target = new URL(input);
  if (target.origin !== openAIOrigin || target.username || target.password || target.hash) {
    throw new Error('The OpenAI runtime requires the canonical OpenAI endpoint');
  }
  const signal = init.signal ?? AbortSignal.timeout(120_000);
  signal.throwIfAborted();
  const headers = new Headers(init.headers);
  let body: string | undefined;
  let contentType = headers.get('content-type') ?? undefined;
  if (target.pathname === audioPath && init.body instanceof FormData) {
    // Request serializes the multipart file and produces the matching boundary.
    const serialized = new Request(target, { method: 'POST', body: init.body });
    body = encodeBinary(await serialized.arrayBuffer());
    contentType = serialized.headers.get('content-type') ?? undefined;
  } else if (typeof init.body === 'string') {
    body = init.body;
  } else if (init.body != null) {
    throw new Error('Unsupported OpenAI runtime request body');
  }
  const envelope = JSON.stringify({
    path: target.pathname + target.search, method: init.method ?? 'GET', contentType, body,
    accept: headers.get('accept') ?? undefined, idempotencyKey: headers.get('idempotency-key') ?? undefined,
  });
  const bytes = new TextEncoder().encode(envelope);
  if (bytes.byteLength > requestLimit) throw new Error('OpenAI runtime request exceeds the size limit');
  if (bytes.byteLength > AGENT_RUNTIME_PART_BYTES && agentRuntimeUsesParts(runtime())) return sendAgentRuntimeInParts(config, bytes, signal);
  return sendAgentRuntime(config, '/v1/openai', envelope, signal);
}
