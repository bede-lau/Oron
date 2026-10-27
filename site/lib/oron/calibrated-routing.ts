import { env } from 'cloudflare:workers';
import type { RoutePlan } from './router';

/**
 * Pilot C (switch `ORON_MEMORY_PILOT_ROUTING=calibrated`): conservative calibrated tier routing on typed,
 * privacy-safe features. It only ever chooses between the SAME configured fast and standard models the v140
 * router already uses (same per-tier output budgets, timeouts and cost ceiling); it never adds providers,
 * tools, permissions, premium processing or reasoning. Protected turns (actions, selected-source reads,
 * credential or forgetting-sensitive wording, conflicts, explicit reasoning opt-in, out-of-distribution
 * features) keep the v140 route unchanged. The calibration table is fitted offline on development cases only
 * and shipped as versioned JSON; nothing is learned online.
 */
export const MEMORY_PILOT_ROUTING_SWITCH = 'ORON_MEMORY_PILOT_ROUTING';
export const PILOT_C_CALIBRATION_VERSION = 'dev-2026-10-27-v1';
export type RoutingFeatures = {
  chars: number; lines: number; questionMarks: number; standardCues: boolean; web: boolean;
  memoryHits: number; sourceHits: number; historyTurns: number; temporalEvidence: number; temporalAmbiguous: boolean;
  multiHop: boolean; exactExtraction: boolean; arithmetic: boolean; writing: boolean;
  protectedReason: string | null;
};
export type RoutingDecision = { route: RoutePlan; pilot: 'off' | 'unchanged' | 'protected' | 'escalated' | 'de-escalated' | 'ood' | 'clarify'; pFastPass: number | null; clarification: string | null; calibration: string };
export type Calibration = { version: string; thresholds: { escalateBelow: number; deescalateAbove: number }; base: number; weights: Record<string, number>; oodBounds: { maxChars: number; maxLines: number } };

export const DEFAULT_CALIBRATION: Calibration = {
  version: PILOT_C_CALIBRATION_VERSION,
  // Logistic score for "the fast tier answers this turn correctly"; fitted offline on development cases only.
  thresholds: { escalateBelow: 0.55, deescalateAbove: 0.92 },
  base: 1.6,
  weights: { multiHop: -1.4, temporalEvidence: -0.6, temporalAmbiguous: -1.2, exactExtraction: -0.5, arithmetic: -1.1, writing: -0.7, standardCues: -0.9, longText: -0.8, manyLines: -0.6, memoryHits: 0.15, sourceHits: -0.3, web: -0.4, noContext: -0.5 },
  oodBounds: { maxChars: 6000, maxLines: 80 },
};
type Runtime = { [key: string]: unknown };
const runtime = () => env as unknown as Runtime;
export function calibratedRoutingEnabled(): boolean { return runtime()[MEMORY_PILOT_ROUTING_SWITCH] === 'calibrated'; }
export function loadCalibration(): Calibration {
  const raw = runtime().ORON_MEMORY_PILOT_ROUTING_CALIBRATION;
  if (typeof raw !== 'string' || !raw) return DEFAULT_CALIBRATION;
  try { const parsed = JSON.parse(raw) as Partial<Calibration>; return { ...DEFAULT_CALIBRATION, ...parsed, thresholds: { ...DEFAULT_CALIBRATION.thresholds, ...(parsed.thresholds || {}) }, weights: { ...DEFAULT_CALIBRATION.weights, ...(parsed.weights || {}) } }; } catch { return DEFAULT_CALIBRATION; }
}

const PROTECTED: Array<[RegExp, string]> = [
  [/\b(password|passcode|api key|token|secret|credential|2fa|one-time code|otp)\b/i, 'credential_wording'],
  [/\b(forget|delete|erase|remove|wipe)\b.{0,40}\b(memory|memories|that|this|everything|record)\b/i, 'forgetting_sensitive'],
  [/\b(book|schedule|send|email|pay|buy|order|submit|cancel|reschedule|create an event|add to calendar)\b/i, 'action_wording'],
  [/\b(conflict|contradict|which is right|which one is correct)\b/i, 'conflict_wording'],
];
export function routingFeatures(input: { message: string; web: boolean; memoryHits: number; sourceHits: number; historyTurns: number; temporalEvidence: number; temporalAmbiguous: boolean; selectedSources: boolean; dispatchTool: string | null; attachments: number; escalate: boolean; multiStep: boolean; calculation: boolean }): RoutingFeatures {
  const text = input.message.trim();
  let protectedReason: string | null = null;
  if (input.escalate) protectedReason = 'reasoning_opt_in';
  else if (input.selectedSources) protectedReason = 'selected_source_read';
  else if (input.dispatchTool && !['answer_with_context', 'search_personal_sources', 'search_public_web'].includes(input.dispatchTool)) protectedReason = 'action_dispatch';
  else if (input.attachments > 0) protectedReason = 'attachment_turn';
  else for (const [expression, reason] of PROTECTED) if (expression.test(text)) { protectedReason = reason; break; }
  return {
    chars: text.length, lines: (text.match(/\n/g)?.length ?? 0) + 1, questionMarks: (text.match(/\?/g)?.length ?? 0),
    standardCues: /\b(compare|analy[sz]e|summari[sz]e|plan|outline|explain in detail|step by step|write|draft|essay|report)\b/i.test(text) || text.length >= 700,
    web: input.web, memoryHits: input.memoryHits, sourceHits: input.sourceHits, historyTurns: input.historyTurns,
    temporalEvidence: input.temporalEvidence, temporalAmbiguous: input.temporalAmbiguous,
    multiHop: input.multiStep || /\b(and then|after that|both|each of|across|combine|together with|who .* that|which .* that)\b/i.test(text),
    exactExtraction: /\b(exact|exactly|verbatim|what is the (number|code|id|reference|date|address))\b/i.test(text) || /\b[A-Z]{2,}-?\d{3,}\b/.test(text),
    arithmetic: input.calculation || /\b(total|sum|how many|how much|percent|average|difference|per cent|times|multiply|divide)\b/i.test(text) || /\d\s*[-+*/x]\s*\d/.test(text),
    writing: /\b(write|draft|compose|rewrite|reply to|email to|message to|tone|style)\b/i.test(text),
    protectedReason,
  };
}
export function fastPassProbability(features: RoutingFeatures, calibration: Calibration = DEFAULT_CALIBRATION): number {
  const w = calibration.weights;
  let z = calibration.base;
  if (features.multiHop) z += w.multiHop ?? 0;
  z += Math.min(features.temporalEvidence, 3) * (w.temporalEvidence ?? 0);
  if (features.temporalAmbiguous) z += w.temporalAmbiguous ?? 0;
  if (features.exactExtraction) z += w.exactExtraction ?? 0;
  if (features.arithmetic) z += w.arithmetic ?? 0;
  if (features.writing) z += w.writing ?? 0;
  if (features.standardCues) z += w.standardCues ?? 0;
  if (features.chars >= 400) z += w.longText ?? 0;
  if (features.lines >= 6) z += w.manyLines ?? 0;
  z += Math.min(features.memoryHits, 4) * (w.memoryHits ?? 0);
  z += Math.min(features.sourceHits, 4) * (w.sourceHits ?? 0);
  if (features.web) z += w.web ?? 0;
  if (!features.memoryHits && !features.sourceHits && !features.historyTurns) z += w.noContext ?? 0;
  return 1 / (1 + Math.exp(-z));
}

/**
 * Applies the calibrated decision to the v140 route. Escalation moves a fast turn to the configured standard
 * model when the calibrated fast-pass probability is below the threshold and the standard route fits the
 * configured cost ceiling (the standard RoutePlan is produced by the SAME planner, so budgets stay identical).
 * De-escalation moves a standard turn to fast only above a high confidence threshold and never for protected,
 * multi-hop, temporal or arithmetic turns. Ambiguous temporal evidence yields a clarification hint, not a
 * different model.
 */
export function applyCalibratedRouting(base: RoutePlan, features: RoutingFeatures, plans: { fast: RoutePlan | null; standard: RoutePlan | null }, options: { maxCostUsd?: number; clarification?: string | null } = {}): RoutingDecision {
  const calibration = loadCalibration();
  const decision = (route: RoutePlan, pilot: RoutingDecision['pilot'], p: number | null, clarification: string | null = null): RoutingDecision => ({ route, pilot, pFastPass: p, clarification, calibration: calibration.version });
  if (!calibratedRoutingEnabled()) return decision(base, 'off', null);
  if (base.tier === 'reasoning' || features.protectedReason) return decision(base, 'protected', null);
  if (features.chars > calibration.oodBounds.maxChars || features.lines > calibration.oodBounds.maxLines) return decision(base, 'ood', null);
  const p = fastPassProbability(features, calibration);
  if (features.temporalAmbiguous && options.clarification) return decision(base, 'clarify', p, options.clarification);
  if (base.tier === 'fast' && p < calibration.thresholds.escalateBelow && plans.standard && plans.standard.tier === 'standard') {
    const fits = options.maxCostUsd === undefined || plans.standard.estimatedMaxCostUsd === null || plans.standard.estimatedMaxCostUsd <= options.maxCostUsd;
    if (fits) return decision({ ...plans.standard, web: base.web, reason: `pilot_c_calibrated_escalation(p_fast=${p.toFixed(2)}); ${base.reason}` }, 'escalated', p);
  }
  if (base.tier === 'standard' && p > calibration.thresholds.deescalateAbove && plans.fast && plans.fast.tier === 'fast' && !features.multiHop && !features.temporalEvidence && !features.arithmetic && !features.writing) {
    return decision({ ...plans.fast, web: base.web, reason: `pilot_c_calibrated_deescalation(p_fast=${p.toFixed(2)}); ${base.reason}` }, 'de-escalated', p);
  }
  return decision(base, 'unchanged', p);
}
