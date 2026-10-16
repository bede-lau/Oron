/** Pure, bounded interpretation of a user request and its immediate context. */

export type TaskTurn = {
  role: 'user' | 'assistant';
  content: string;
  sourceIds?: readonly string[];
};

export type TaskPlanInput = {
  latestUserMessage: string;
  /** Most recent same-conversation turns, oldest first. Capped by the resolver. */
  recentTurns?: readonly TaskTurn[];
  /** Source IDs already known by the caller. IDs are copied only, never generated. */
  priorSourceIds?: readonly string[];
  maxRecentTurns?: number;
};

export type TaskPlan = {
  objective: string;
  topic: string[];
  constraints: string[];
  evidenceRequirements: Array<'primary_source' | 'grounded_answer' | 'citations'>;
  sourceStrategy: {
    mode: 'none' | 'reuse' | 'requery';
    providers: Array<'gmail'>;
    queryTerms: string[];
    sourceAnchorIds: string[];
  };
  capabilities: string[];
  completionGates: string[];
  budgets: {
    maxRecentTurns: number;
    maxSearches: number;
    maxSources: number;
    maxEvidenceChars: number;
  };
  inheritedContext: boolean;
  corrections: string[];
};

const DEFAULT_RECENT_TURNS = 8;
const MAX_RECENT_TURNS = 12;
const STOP_WORDS = new Set([
  'a', 'about', 'access', 'an', 'and', 'are', 'as', 'at', 'be', 'can', 'do',
  'for', 'from', 'get', 'give', 'how', 'i', 'in', 'is', 'it', 'know', 'me',
  'my', 'of', 'on', 'or', 'please', 'recent', 'tell', 'that', 'the', 'their',
  'this', 'to', 'tomorrow', 'use', 'what', 'which', 'with', 'would', 'you',
]);

const clean = (value: string) => value.replace(/[\r\n\0]/g, ' ').trim();
const unique = <T>(items: readonly T[]) => [...new Set(items)];

function sourceIdsFrom(input: TaskPlanInput, turns: readonly TaskTurn[]): string[] {
  const ids = [
    ...(input.priorSourceIds ?? []),
    ...turns.flatMap((turn) => turn.sourceIds ?? []),
  ];
  return unique(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0));
}

function hasExplicitSourceSwitch(message: string): boolean {
  return /\b(?:instead|rather than|use\s+(?:the\s+)?(?:email|mail|message)|(?:in|from)\s+(?:the\s+)?[\w -]+\s+email)\b/i.test(message);
}

function isReferentialFollowup(message: string): boolean {
  const text = message.toLowerCase();
  const reference = /\b(it|that|those|there|they|them|this|which one|(?:what|which)(?:\s+[\w-]+){0,2}\s+model|what should i use|model to use)\b/.test(text);
  const hasNewSourceScope = /\b(email|gmail|inbox|drive|document|calendar|github|web search|search the web)\b/.test(text);
  return reference && !hasNewSourceScope;
}

function extractTerms(text: string): string[] {
  return unique(text.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? [])
    .filter((term) => term.length > 1 && !STOP_WORDS.has(term));
}

function stripContradictedLabels(text: string, corrections: string[]): string {
  let result = text;
  for (const match of text.matchAll(/\bnot\s+([\w-]+)/gi)) {
    const label = match[1];
    if (!label) continue;
    corrections.push(label);
    result = result.replace(new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), ' ');
  }
  return result;
}

/** Resolve a task without external reads, clocks, randomness, or inferred source IDs. */
export function resolveTaskPlan(input: TaskPlanInput): TaskPlan {
  const latest = clean(input.latestUserMessage);
  const requested=input.maxRecentTurns??DEFAULT_RECENT_TURNS;
  const maxRecentTurns=Number.isFinite(requested)?Math.max(0,Math.min(MAX_RECENT_TURNS,Math.floor(requested))):DEFAULT_RECENT_TURNS;
  const turns=maxRecentTurns?(input.recentTurns??[]).slice(-maxRecentTurns):[];
  const priorUserTurns = turns.filter((turn) => turn.role === 'user');
  const priorUserMessages = priorUserTurns.map((turn) => clean(turn.content));
  const corrections: string[] = [];
  const correctedLatest = stripContradictedLabels(latest, corrections);
  const sourceSwitch = hasExplicitSourceSwitch(latest);
  const referential = isReferentialFollowup(latest);
  // A follow-up belongs to the closest preceding user task that explicitly
  // established a mailbox scope. Do not pool old unrelated chat topics.
  const inheritedTurn = !sourceSwitch && referential
    ? [...priorUserTurns].reverse().find((turn) => /\b(?:email|emails|mail|gmail|inbox|message)\b/i.test(turn.content))
    : undefined;
  const inheritedText = inheritedTurn ? clean(inheritedTurn.content) : '';
  const combinedText = `${inheritedText} ${correctedLatest}`.trim();
  const hasGmailScope = /\b(?:email|emails|mail|gmail|inbox|message)\b/i.test(combinedText);
  const inheritedGmailScope = Boolean(inheritedTurn) && hasGmailScope;
  const explicitGmailScope = /\b(?:email|emails|mail|gmail|inbox|message)\b/i.test(latest);
  const useGmail = explicitGmailScope || (referential && inheritedGmailScope);
  const mode: TaskPlan['sourceStrategy']['mode'] = useGmail ? 'requery' : 'none';
  const contextForTerms = stripContradictedLabels(combinedText, corrections);
  const queryTerms = extractTerms(contextForTerms).slice(0, 16);
  const topic = extractTerms(`${inheritedText} ${correctedLatest}`).slice(0, 24);
  const constraints = unique([
    ...combinedText.match(/\b(?:today|tomorrow|yesterday|this week|next week|hackathon|conference|event|deadline)\b/gi) ?? [],
    ...combinedText.match(/\b(?:NVIDIA|physical AI|robotics|model)\b/gi) ?? [],
  ].map((item) => item.toLowerCase()));
  const anchors = useGmail && !sourceSwitch ? unique([
    ...(input.priorSourceIds ?? []),
    ...(inheritedTurn?.sourceIds ?? []),
  ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0&&id.length<=200&&!/[\u0000-\u001F]/.test(id))).slice(0,8) : [];

  return {
    objective: latest || 'Clarify the task objective.',
    topic,
    constraints,
    evidenceRequirements: useGmail ? ['primary_source', 'grounded_answer', 'citations'] : ['grounded_answer'],
    sourceStrategy: {
      mode,
      providers: useGmail ? ['gmail'] : [],
      queryTerms,
      sourceAnchorIds: anchors,
    },
    capabilities: useGmail ? ['gmail.read', 'reasoning.synthesize'] : ['reasoning.synthesize'],
    completionGates: useGmail
      ? ['gmail_requery_completed', 'answer_uses_retrieved_evidence', 'citations_match_evidence', 'constraints_respected']
      : ['objective_answered', 'constraints_respected'],
    budgets: {maxRecentTurns, maxSearches: useGmail ? 3 : 0, maxSources: useGmail ? 8 : 0, maxEvidenceChars: 12000},
    inheritedContext: Boolean(inheritedText && referential),
    corrections: unique(corrections),
  };
}
