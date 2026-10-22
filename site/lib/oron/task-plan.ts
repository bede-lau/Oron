/** Pure, bounded interpretation of a user request and its immediate context. */

export type TaskTurn = {
  role: 'user' | 'assistant';
  content: string;
  sourceIds?: readonly string[];
  gmailMessageIds?: readonly string[];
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
    messageAnchorIds: string[];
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

/** Ten eligible messages (one user or assistant turn each), not ten pairs. */
export const DEFAULT_RECENT_TURNS = 10;
export const MAX_RECENT_TURNS = 12;
const STOP_WORDS = new Set([
  'a', 'about', 'access', 'an', 'and', 'are', 'as', 'at', 'be', 'can', 'do',
  'for', 'from', 'get', 'give', 'how', 'i', 'in', 'is', 'it', 'know', 'me',
  'my', 'of', 'on', 'or', 'please', 'recent', 'tell', 'that', 'the', 'their',
  'this', 'to', 'tomorrow', 'use', 'what', 'which', 'with', 'would', 'you',
]);

const clean = (value: string) => value.replace(/[\r\n\0]/g, ' ').trim();
const unique = <T>(items: readonly T[]) => [...new Set(items)];

/** Prior citations are retrieval pointers only. The caller filters source access
 * first, and the provider must re-read every message before it becomes evidence. */
export function citedGmailMessageIds(content: unknown): string[] {
  let reply: unknown = content;
  if (typeof reply === 'string') { try { reply = JSON.parse(reply); } catch { return []; } }
  if (!reply || typeof reply !== 'object' || !('sources' in reply) || !Array.isArray(reply.sources)) return [];
  const ids: string[] = [];
  for (const source of reply.sources.slice(0, 20)) {
    if (!source || typeof source.url !== 'string') continue;
    try {
      const url = new URL(source.url);
      if (url.origin !== 'https://mail.google.com' || url.username || url.password || !/^\/mail\/u\/[^/]+\/?$/.test(url.pathname)) continue;
      const match = /^#(?:all|inbox)\/([A-Za-z0-9_-]{1,200})$/.exec(url.hash);
      if (match) ids.push(match[1]);
    } catch { /* Invalid citations cannot become provider requests. */ }
  }
  return unique(ids).slice(0, 8);
}

function sourceIdsFrom(input: TaskPlanInput, turns: readonly TaskTurn[]): string[] {
  const ids = [
    ...(input.priorSourceIds ?? []),
    ...turns.flatMap((turn) => turn.sourceIds ?? []),
  ];
  return unique(ids.filter((id): id is string => typeof id === 'string' && id.trim().length > 0));
}

function hasExplicitSourceSwitch(message: string, corrections: readonly string[]): boolean {
  if (/^\s*from\s+my\s+(?:notion|(?:google\s+)?drive)\b/i.test(message)) return true;
  if (/\b(?:this|that|same)\s+(?:e-?mail|message)\b/i.test(message) && !/\b(?:instead|rather than)\b/i.test(message) && !corrections.length) return false;
  return /\b(?:instead|rather than|use\s+(?:the\s+)?(?:email|mail|message)|(?:in|from)\s+(?:the\s+)?[\w -]+\s+email)\b/i.test(message);
}

function isReferentialFollowup(message: string): boolean {
  const text = message.toLowerCase();
  const reference = /\b(it|that|those|there|they|them|this|which one|(?:what|which)(?:\s+[\w-]+){0,2}\s+model|what should i use|model to use)\b/.test(text);
  const sameMailbox = /\b(?:this|that|same)\s+(?:e-?mail|message)\b/.test(text);
  const hasNewSourceScope = /\b(email|gmail|inbox|drive|document|calendar|github|web search|search the web)\b/.test(text) && !sameMailbox;
  return reference && !hasNewSourceScope;
}

function hasMailboxScope(message: string): boolean {
  return /\b(?:email|emails|mail|gmail|inbox|message)\b/i.test(message);
}

function findInheritedMailboxTurn(priorUserTurns: readonly TaskTurn[]): TaskTurn | undefined {
  // Walk the active user-task chain backwards. A self-contained request starts
  // a new task, while a referential follow-up can continue toward its source.
  // In particular, an unrelated calendar/Notion/Drive request must prevent an
  // older mailbox task from being selected just because it mentioned email.
  for (const turn of [...priorUserTurns].reverse()) {
    const content = clean(turn.content);
    if (hasMailboxScope(content)) return turn;
    if (!isReferentialFollowup(content)) return undefined;
  }
  return undefined;
}

function extractTerms(text: string): string[] {
  return unique(text.toLowerCase().match(/[a-z0-9][a-z0-9'-]*/g) ?? [])
    .filter((term) => term.length > 1 && !STOP_WORDS.has(term));
}

function correctionLabels(text: string): string[] {
  // Only an explicit correction followed by a replacement/source instruction
  // becomes a search exclusion. A factual predicate such as "not accepted"
  // is evidence to answer, not a rejected source label. Quoted source names
  // are data, not correction instructions.
  const unquoted = text.replace(/"[^"\r\n]*"/g, match => ' '.repeat(match.length))
    .replace(/(^|[\s:])'[^'\r\n]*'(?=$|[\s,.;!?])/g, match => ' '.repeat(match.length));
  const labels: string[] = [];
  for (const match of unquoted.matchAll(/(?:^|[.!?]\s*)\s*not\s+([\w-]+)\s*,\s*([^.!?]*)/gi)) {
    const label = match[1].toLowerCase();
    if (/^(?:accepted|allowed|permitted|valid|available|included|required|supported|provided|eligible|working|approved|ready|possible|correct)$/i.test(label)) continue;
    const replacement = match[2].trim();
    const namedTarget = /^the\s+[\w-]+(?:\s+[\w-]+){0,3}\s+one$/i.test(replacement);
    const sourceInstruction = /^(?:use|access|find|search|look|show|check)\b(?=[^.!?]*\b(?:e-?mail|mail|message|gmail|inbox|links?|event|document|page|file|one)\b)/i.test(replacement);
    const deicticCorrection = /^(?:that|this|it)$/i.test(label) && /^which\b/i.test(replacement);
    if (!namedTarget && !sourceInstruction && !deicticCorrection) continue;
    labels.push(label);
  }
  return unique(labels);
}

function stripContradictedLabels(text: string, corrections: readonly string[]): string {
  let result = text;
  for (const label of corrections) result = result.replace(new RegExp(`\\b${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), ' ');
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
  const corrections = correctionLabels(latest);
  const correctedLatest = stripContradictedLabels(latest, corrections);
  const sourceSwitch = hasExplicitSourceSwitch(latest, corrections);
  const referential = isReferentialFollowup(latest) || (corrections.length > 0 && /\bthe\s+[\w-]+(?:\s+[\w-]+){0,3}\s+one\b/i.test(latest));
  // A follow-up belongs to the mailbox task at the end of the active user-task
  // chain. Stop at a self-contained intervening request instead of reaching
  // across an unrelated topic boundary.
  const inheritedTurn = !sourceSwitch && referential
    ? findInheritedMailboxTurn(priorUserTurns)
    : undefined;
  const inheritedText = inheritedTurn ? clean(inheritedTurn.content) : '';
  const combinedText = `${inheritedText} ${correctedLatest}`.trim();
  const hasGmailScope = hasMailboxScope(combinedText);
  const inheritedGmailScope = Boolean(inheritedTurn) && hasGmailScope;
  const explicitOtherScope = /^\s*from\s+my\s+(?:notion|(?:google\s+)?drive)\b/i.test(latest);
  const explicitGmailScope = explicitOtherScope
    ? /\b(?:gmail|inbox|mailbox)\b|\b(?:my|our)\s+(?:e-?mails?|mail|messages?)\b|\b(?:from|with|search|check|read|find)\s+(?:(?:my|the)\s+)?(?:e-?mails?|mail|messages?)\b/i.test(latest)
    : /\b(?:email|emails|mail|gmail|inbox|message)\b/i.test(latest);
  const useGmail = explicitGmailScope || (referential && inheritedGmailScope);
  const mode: TaskPlan['sourceStrategy']['mode'] = useGmail ? 'requery' : 'none';
  const contextForTerms = stripContradictedLabels(combinedText, corrections);
  const queryTerms = extractTerms(contextForTerms).slice(0, 16);
  const topic = extractTerms(contextForTerms).slice(0, 24);
  const constraints = unique([
    ...combinedText.match(/\b(?:today|tomorrow|yesterday|this week|next week|hackathon|conference|event|deadline)\b/gi) ?? [],
    ...combinedText.match(/\b(?:NVIDIA|physical AI|robotics|model)\b/gi) ?? [],
  ].map((item) => item.toLowerCase()));
  const anchors = useGmail && !sourceSwitch ? unique([
    ...(input.priorSourceIds ?? []),
    ...(inheritedTurn?.sourceIds ?? []),
  ].filter((id): id is string => typeof id === 'string' && id.trim().length > 0&&id.length<=200&&!/[\u0000-\u001F]/.test(id))).slice(0,8) : [];
  const priorAssistant = inheritedTurn && !sourceSwitch && !corrections.length
    ? turns.slice(turns.indexOf(inheritedTurn) + 1).filter(turn => turn.role === 'assistant' && turn.sourceIds?.some(id => inheritedTurn.sourceIds?.includes(id))).at(-1)
    : undefined;
  const citedIds = priorAssistant ? citedGmailMessageIds(priorAssistant.content) : [];
  const messageAnchorIds = unique(citedIds.length ? citedIds : priorAssistant?.gmailMessageIds ?? [])
    .filter(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(id)).slice(0, 8);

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
      messageAnchorIds,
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
