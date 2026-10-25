/** Numeric-only request diagnostics. Never include prompts, queries or source IDs. */
export const LATENCY_PHASES = [
  'conversation', 'workspace_read', 'document_retrieval', 'gmail_token',
  'gmail_planner', 'gmail_search', 'gmail_retrieval', 'history_attachments',
  'capture', 'public_research', 'linked_research', 'synthesis', 'validation',
  'append', 'outcome', 'action_intent', 'intent_dispatch', 'continuation',
] as const;

export type LatencyPhase = typeof LATENCY_PHASES[number];
export type PhaseTimings = Partial<Record<LatencyPhase, number>>;

export function createLatencyTrace(clock: () => number = () => performance.now()) {
  const started = clock();
  const timings: PhaseTimings = {};
  const add = (phase: LatencyPhase, elapsed: number) => {
    if (Number.isFinite(elapsed) && elapsed >= 0) timings[phase] = (timings[phase] || 0) + elapsed;
  };
  return {
    add,
    async measure<T>(phase: LatencyPhase, run: () => Promise<T>): Promise<T> {
      const from = clock();
      try { return await run(); } finally { add(phase, Math.max(0, clock() - from)); }
    },
    snapshot() {
      return {
        totalMs: Math.round(Math.max(0, clock() - started) * 10) / 10,
        phaseTimings: Object.fromEntries(Object.entries(timings).map(([key, value]) => [key, Math.round(value * 10) / 10])) as PhaseTimings,
      };
    },
  };
}

/** Only known GPT-6 IDs receive model-specific parameters. Other IDs keep their defaults. */
export function synthesisReasoning(model: string, tier: 'fast' | 'standard' | 'reasoning') {
  if (!/^gpt-6(?:\.1)?-(?:luna|sol|astra)(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) return {};
  return { reasoning: { effort: tier === 'fast' ? 'low' : tier === 'reasoning' ? 'high' : 'medium' } };
}

/** Opt into Fast only for explicitly configured direct GPT-6 Luna/Sol requests. */
export function directSourceServiceTier(model: string, configured: string | undefined, isDirect: boolean) {
  if (configured !== undefined && configured !== '' && configured !== 'default' && configured !== 'fast') {
    throw new TypeError('Unsupported direct source service tier.');
  }
  if (configured !== 'fast' || !isDirect || !/^gpt-6-(?:luna|sol)(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) return {};
  return { service_tier: 'fast' as const };
}

/** Numeric-only telemetry for opt-in Fast requests and the tier actually used. */
export function modelServiceTierCounters(fastRequested: boolean, result: unknown) {
  const serviceTier = result && typeof result === 'object' ? (result as Record<string, unknown>).service_tier : undefined;
  return {
    fastTierRequested: fastRequested ? 1 : 0,
    fastTierServed: serviceTier === 'fast' || serviceTier === 'priority' ? 1 : 0,
  };
}

export type ModelUsageCounters = Partial<Record<'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteTokens' | 'reasoningTokens', number>>;

export function modelUsageCounters(value: unknown): ModelUsageCounters {
  const usage = value && typeof value === 'object' ? value as Record<string, unknown> : {};
  const input = usage.input_tokens_details && typeof usage.input_tokens_details === 'object' ? usage.input_tokens_details as Record<string, unknown> : {};
  const output = usage.output_tokens_details && typeof usage.output_tokens_details === 'object' ? usage.output_tokens_details as Record<string, unknown> : {};
  return Object.fromEntries([
    ['inputTokens', usage.input_tokens], ['outputTokens', usage.output_tokens],
    ['cachedInputTokens', input.cached_tokens], ['cacheWriteTokens', input.cache_write_tokens],
    ['reasoningTokens', output.reasoning_tokens],
  ].filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isSafeInteger(entry[1]) && entry[1] >= 0));
}

/** Preserve total usage when a turn makes both a routing and a synthesis call. */
export function addModelUsageCounters(...values: ModelUsageCounters[]): ModelUsageCounters {
  const totals: ModelUsageCounters = {};
  for (const value of values) {
    for (const key of ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteTokens', 'reasoningTokens'] as const) {
      const amount = value[key];
      if (typeof amount === 'number') totals[key] = (totals[key] || 0) + amount;
    }
  }
  return totals;
}

/** A stable opaque prefix-routing key; no user identifier or prompt is sent as the key. */
export async function modelCacheKey(owner: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('oron-reply-v1\0'+owner));
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}
