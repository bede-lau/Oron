/** A small, inspectable budget policy for public research. It never sees private context. */
export type RetrievalEffort = 'low' | 'medium' | 'high';
export type RetrievalPlan = {
  effort: RetrievalEffort;
  contextSize: RetrievalEffort;
  maxRounds: 1 | 2 | 4;
  firstRoundToolCalls: number;
  followUpToolCalls: number;
  maxTotalToolCalls: number;
  maxOutputTokens: number;
  timeoutMs: number;
  stopAfterUsefulEvidence: boolean;
  reasons: string[];
};

export type RetrievalCaps = {
  maxTotalToolCalls?: number;
  maxRounds?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
};

const DISCOVERY = /\b(?:find|discover|monitor|watch|track|alert|notify|let me know|keep me updated|what's new|newly announced|upcoming|latest|recent|launch|drop|restock|availability|rental|rent|concert|gig|pop[- ]?up|event|shopping|deal|price|stock)\b/giu;
const TIME_SCOPE = /\b(?:today|tonight|this week|next week|this month|next month|upcoming|recent|latest|new|newly|since|before|after|by \d{4}|(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+20\d{2}|20\d{2}-\d{2}-\d{2})\b/iu;
const LOCATION = /\b(?:in|near|around|within|at)\s+[\p{L}\p{N}][\p{L}\p{N}'’ .,-]{1,50}/iu;
const CONDITIONS = /\b(?:under|below|above|between|within|before|after|only|exclude|excluding|without|including|for|from|to)\b/giu;
const MULTI_SOURCE = /\b(?:compare|comparison|across|multiple|several|different|sources|sites|publishers|blogs|social|instagram|tiktok|reddit|threads|youtube|x\.com)\b/giu;

function countMatches(value: string, pattern: RegExp): number {
  return [...value.matchAll(pattern)].length;
}

/**
 * Spend more search calls only when the public request has multiple facets,
 * time sensitivity, or an open-ended discovery goal. The high tier is capped
 * at 36 hosted built-in calls across at most four explicit Responses requests.
 */
export function planWebRetrieval(question: string, caps: RetrievalCaps = {}): RetrievalPlan {
  const query = question.trim().slice(0, 4000);
  const reasons: string[] = [];
  let score = 0;

  if (query.length > 500) { score += 1; reasons.push('long_query'); }
  const conditions = countMatches(query, CONDITIONS);
  if (conditions >= 2) { score += 1; reasons.push('multiple_constraints'); }
  if (TIME_SCOPE.test(query)) { score += 1; reasons.push('time_sensitive'); }
  if (LOCATION.test(query)) { score += 1; reasons.push('location_scoped'); }
  const discoveryTerms = countMatches(query, DISCOVERY);
  if (discoveryTerms >= 2 || /\b(?:keep me updated|anything new|all the|every|monitor|watch)\b/i.test(query)) {
    score += 2;
    reasons.push('ongoing_or_open_discovery');
  }
  if (countMatches(query, MULTI_SOURCE) > 0) { score += 1; reasons.push('multi_source'); }
  if (/\b(?:exact|verified|official|confirmed|current|in stock|available)\b/i.test(query)) {
    score += 1;
    reasons.push('verification_needed');
  }

  let plan: RetrievalPlan;
  if (score <= 1) plan = {
    effort: 'low', contextSize: 'low', maxRounds: 1,
    firstRoundToolCalls: 2, followUpToolCalls: 0, maxTotalToolCalls: 2,
    maxOutputTokens: 4_000, timeoutMs: 45_000, stopAfterUsefulEvidence: true,
    reasons: reasons.length ? reasons : ['single_factual_lookup'],
  };
  else if (score <= 3) plan = {
    effort: 'medium', contextSize: 'medium', maxRounds: 2,
    firstRoundToolCalls: 5, followUpToolCalls: 3, maxTotalToolCalls: 8,
    maxOutputTokens: 8_000, timeoutMs: 90_000, stopAfterUsefulEvidence: true,
    reasons,
  };
  else plan = {
    effort: 'high', contextSize: 'high', maxRounds: 4,
    firstRoundToolCalls: 12, followUpToolCalls: 8, maxTotalToolCalls: 36,
    maxOutputTokens: 12_000, timeoutMs: 180_000, stopAfterUsefulEvidence: true,
    reasons,
  };

  const maxRounds = caps.maxRounds === undefined ? plan.maxRounds : Math.max(1, Math.min(plan.maxRounds, Math.floor(caps.maxRounds))) as RetrievalPlan['maxRounds'];
  const maxTotalToolCalls = caps.maxTotalToolCalls === undefined ? plan.maxTotalToolCalls : Math.max(1, Math.min(plan.maxTotalToolCalls, Math.floor(caps.maxTotalToolCalls)));
  const maxOutputTokens = caps.maxOutputTokens === undefined ? plan.maxOutputTokens : Math.max(500, Math.min(plan.maxOutputTokens, Math.floor(caps.maxOutputTokens)));
  const timeoutMs = caps.timeoutMs === undefined ? plan.timeoutMs : Math.max(5_000, Math.min(plan.timeoutMs, Math.floor(caps.timeoutMs)));
  const firstRoundToolCalls = Math.min(plan.firstRoundToolCalls, maxTotalToolCalls);
  const remainingCalls = Math.max(0, maxTotalToolCalls - firstRoundToolCalls);
  return {
    ...plan,
    maxRounds: Math.min(maxRounds, remainingCalls ? maxRounds : 1) as RetrievalPlan['maxRounds'],
    firstRoundToolCalls,
    followUpToolCalls: Math.min(plan.followUpToolCalls, remainingCalls),
    maxTotalToolCalls,
    maxOutputTokens,
    timeoutMs,
  };
}

/** Whether another targeted research pass can add material evidence. */
export function shouldContinueResearch(input: {
  plan: RetrievalPlan;
  sourceCount: number;
  citedSourceCount: number;
  hasTimeScope: boolean;
  hasLocationScope: boolean;
  sourceDatesFound?: number;
  toolCallsUsed: number;
  hasPriceConstraint?: boolean;
  priceEvidenceFound?: number;
  hasAvailabilityConstraint?: boolean;
  availabilityEvidenceFound?: number;
  requiredEvidencePresent?: boolean;
  completedRounds?: number;
}): boolean {
  if (input.requiredEvidencePresent) return false;
  const completedRounds = input.completedRounds ?? 1;
  if (input.plan.maxRounds <= completedRounds || input.plan.followUpToolCalls < 1) return false;
  if (input.toolCallsUsed >= input.plan.maxTotalToolCalls) return false;
  const minimumSources = input.plan.effort === 'high' ? 4 : input.plan.effort === 'medium' ? 3 : 1;
  const minimumCitations = input.plan.effort === 'high' ? 3 : input.plan.effort === 'medium' ? 2 : 1;
  if (input.sourceCount < minimumSources || input.citedSourceCount < minimumCitations) return true;
  if (input.hasTimeScope && (input.sourceDatesFound || 0) < 2) return true;
  if (input.hasLocationScope && input.citedSourceCount < 3) return true;
  if (input.hasPriceConstraint && (input.priceEvidenceFound || 0) < 1) return true;
  if (input.hasAvailabilityConstraint && (input.availabilityEvidenceFound || 0) < 1) return true;
  return false;
}

