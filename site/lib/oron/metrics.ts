/** Minimal model-use fields accepted from an already owner-scoped outcome. */
export type MetricsOutcome = {
  model?: unknown;
  result?: unknown;
  usage?: unknown;
  latencyMs?: unknown;
  phaseTimings?: unknown;
  costUsd?: unknown;
  createdAt?: unknown;
  created_at?: unknown;
};

export type ModelMetrics = {
  model: string;
  totalRequests: number;
  failedRequests: number;
  avgLatencyMs: number | null;
  p95LatencyMs: number | null;
  latencySamples: number;
  inputTokens: number | null;
  inputTokenSamples: number;
  cachedInputTokens: number | null;
  cachedInputTokenSamples: number;
  cacheWriteTokens: number | null;
  cacheWriteTokenSamples: number;
  outputTokens: number | null;
  outputTokenSamples: number;
  costUsd: number | null;
  costSamples: number;
};

export type PhaseMetrics = {
  phase: MetricsPhase;
  samples: number;
  avgMs: number;
  p95Ms: number;
};

export type MetricsResponse = {
  sampleLimit: number;
  sampleSize: number;
  sampleDescription: string;
  coverage: { firstSeen: string | null; lastSeen: string | null };
  models: ModelMetrics[];
  phases: PhaseMetrics[];
};

const DEFAULT_SAMPLE_LIMIT = 100;
const METRICS_PHASES = [
  'conversation',
  'workspace_read',
  'document_retrieval',
  'gmail_token',
  'gmail_planner',
  'gmail_search',
  'gmail_retrieval',
  'history_attachments',
  'capture',
  'public_research',
  'linked_research',
  'synthesis',
  'validation',
  'append',
] as const;
type MetricsPhase = typeof METRICS_PHASES[number];
const METRICS_PHASE_SET = new Set<string>(METRICS_PHASES);

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function nonNegativeInteger(value: unknown): number | null {
  const number = finiteNonNegative(value);
  return number !== null && Number.isInteger(number) ? number : null;
}

function phaseTimingEntries(value: unknown): Array<[MetricsPhase, number]> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([phase, timing]) => {
    if (!METRICS_PHASE_SET.has(phase)) return [];
    const milliseconds = finiteNonNegative(timing);
    return milliseconds === null ? [] : [[phase as MetricsPhase, milliseconds]];
  });
}

function timestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 8_640_000_000_000_000) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 8_640_000_000_000_000) return parsed;
  }
  return null;
}

function round(value: number, places = 3): number {
  const factor = 10 ** places;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

/**
 * Aggregate a bounded set of outcomes already scoped to the current owner.
 * This intentionally returns model-use metadata only; objectives, content and
 * record identifiers never leave this function.
 */
export function aggregateMetrics(
  outcomes: readonly MetricsOutcome[],
  sampleLimit = DEFAULT_SAMPLE_LIMIT,
): MetricsResponse {
  const limit = Number.isInteger(sampleLimit) && sampleLimit > 0 ? Math.min(sampleLimit, DEFAULT_SAMPLE_LIMIT) : DEFAULT_SAMPLE_LIMIT;
  const sample = outcomes.slice(0, limit);
  const groups = new Map<string, {
    failed: number;
    latencies: number[];
    inputTokens: number;
    inputUsageCount: number;
    cachedInputTokens: number;
    cachedInputUsageCount: number;
    cacheWriteTokens: number;
    cacheWriteUsageCount: number;
    outputTokens: number;
    outputUsageCount: number;
    costUsd: number;
    costCount: number;
  }>();
  const phaseSamples = new Map<MetricsPhase, number[]>();
  const times: number[] = [];

  for (const outcome of sample) {
    const created = timestamp(outcome.createdAt ?? outcome.created_at);
    if (created !== null) times.push(created);
    for (const [phase, milliseconds] of phaseTimingEntries(outcome.phaseTimings)) {
      const timings = phaseSamples.get(phase) ?? [];
      timings.push(milliseconds);
      phaseSamples.set(phase, timings);
    }

    const model = typeof outcome.model === 'string' ? outcome.model.trim().slice(0, 120) : '';
    if (!model) continue;
    let group = groups.get(model);
    if (!group) {
      group = { failed: 0, latencies: [], inputTokens: 0, inputUsageCount: 0, cachedInputTokens: 0, cachedInputUsageCount: 0, cacheWriteTokens: 0, cacheWriteUsageCount: 0, outputTokens: 0, outputUsageCount: 0, costUsd: 0, costCount: 0 };
      groups.set(model, group);
    }
    if (outcome.result === 'failure') group.failed += 1;

    const latency = finiteNonNegative(outcome.latencyMs);
    if (latency !== null) group.latencies.push(latency);

    if (outcome.usage && typeof outcome.usage === 'object') {
      const usage = outcome.usage as Record<string, unknown>;
      const input = nonNegativeInteger(usage.input_tokens ?? usage.inputTokens);
      const cachedInput = nonNegativeInteger((usage.input_tokens_details as Record<string, unknown> | null | undefined)?.cached_tokens);
      const cacheWrite = nonNegativeInteger((usage.input_tokens_details as Record<string, unknown> | null | undefined)?.cache_write_tokens);
      const output = nonNegativeInteger(usage.output_tokens ?? usage.outputTokens);
      if (input !== null) {
        group.inputTokens += input;
        group.inputUsageCount += 1;
      }
      if (cachedInput !== null) {
        group.cachedInputTokens += cachedInput;
        group.cachedInputUsageCount += 1;
      }
      if (cacheWrite !== null) {
        group.cacheWriteTokens += cacheWrite;
        group.cacheWriteUsageCount += 1;
      }
      if (output !== null) {
        group.outputTokens += output;
        group.outputUsageCount += 1;
      }
    }

    const cost = finiteNonNegative(outcome.costUsd);
    if (cost !== null) {
      group.costUsd += cost;
      group.costCount += 1;
    }
  }

  const models = [...groups.entries()].map(([model, group]): ModelMetrics => {
    const sortedLatencies = [...group.latencies].sort((a, b) => a - b);
    const p95Index = sortedLatencies.length ? Math.ceil(sortedLatencies.length * 0.95) - 1 : -1;
    return {
      model,
      totalRequests: sample.filter((outcome) => typeof outcome.model === 'string' && outcome.model.trim().slice(0, 120) === model).length,
      failedRequests: group.failed,
      avgLatencyMs: sortedLatencies.length ? round(sortedLatencies.reduce((sum, value) => sum + value, 0) / sortedLatencies.length) : null,
      p95LatencyMs: p95Index >= 0 ? round(sortedLatencies[p95Index]) : null,
      latencySamples: sortedLatencies.length,
      inputTokens: group.inputUsageCount ? group.inputTokens : null,
      inputTokenSamples: group.inputUsageCount,
      cachedInputTokens: group.cachedInputUsageCount ? group.cachedInputTokens : null,
      cachedInputTokenSamples: group.cachedInputUsageCount,
      cacheWriteTokens: group.cacheWriteUsageCount ? group.cacheWriteTokens : null,
      cacheWriteTokenSamples: group.cacheWriteUsageCount,
      outputTokens: group.outputUsageCount ? group.outputTokens : null,
      outputTokenSamples: group.outputUsageCount,
      costUsd: group.costCount ? round(group.costUsd, 6) : null,
      costSamples: group.costCount,
    };
  }).sort((a, b) => b.totalRequests - a.totalRequests || a.model.localeCompare(b.model));

  times.sort((a, b) => a - b);
  const firstSeen = times.length ? new Date(times[0]).toISOString() : null;
  const lastSeen = times.length ? new Date(times[times.length - 1]).toISOString() : null;
  const phases = METRICS_PHASES.flatMap((phase): PhaseMetrics[] => {
    const timings = phaseSamples.get(phase);
    if (!timings?.length) return [];
    const sortedTimings = [...timings].sort((a, b) => a - b);
    const p95Index = Math.ceil(sortedTimings.length * 0.95) - 1;
    return [{
      phase,
      samples: sortedTimings.length,
      avgMs: round(sortedTimings.reduce((sum, value) => sum + value, 0) / sortedTimings.length),
      p95Ms: round(sortedTimings[p95Index]),
    }];
  });
  return {
    sampleLimit: limit,
    sampleSize: sample.length,
    sampleDescription: `Latest ${limit} recorded outcomes at most; figures describe this sample, not lifetime totals.`,
    coverage: { firstSeen, lastSeen },
    models,
    phases,
  };
}
