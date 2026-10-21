/**
 * Offline, conservative detection of repeated owner behaviour corrections.
 * This module only returns review candidates. Callers must keep every candidate
 * pending until its message evidence is independently checked and approved.
 */

export type BehaviorObservationInput = {
  messageId: string;
  conversationId: string;
  content: string;
  observedAt: number;
};

export type BehaviorObservation = {
  behaviorKey: string;
  title: string;
  /** Exact owner wording, retained so a reviewer never sees an invented rule. */
  content: string;
  quote: string;
  messageId: string;
  conversationId: string;
  observedAt: number;
};

export type PendingBehaviorProposal = {
  behaviorKey: string;
  title: string;
  content: string;
  evidence: Array<Pick<BehaviorObservation, 'messageId' | 'conversationId' | 'observedAt' | 'quote'>>;
};

const MAX_TEXT = 2_000;
const MAX_ID = 200;
const MAX_EVIDENCE = 8;
const sensitive = /\b(?:password|passcode|pin|otp|api[- ]?key|secret|token|credit card|card number|iban|bank account|passport|national insurance|social security|diagnos\w*|illness|disease|disorder|anxiety|depress\w*|adhd|autis\w*|medicat\w*|pregnan\w*|sexual\w*|religio\w*|politic\w*|ethnic\w*|immigra\w*|criminal|union member|home address)\b/i;
// Fail closed on special-category and financial/identity topics: a rejected candidate
// only costs a missed habit, while an accepted one would persist the owner's wording.
const healthTopic = /\b(?:cancers?|tumou?rs?|chemo\w*|hiv|stds?|stis?|diabet\w*|asthma\w*|epilep\w*|dementia|alzheimer\w*|disabilit\w*|disabled|medical\w*|health\w*|symptoms?|prescription\w*|surger\w*|hospital\w*|sick\w*)\b/i;
const aidsAcronym = /\bAIDS\b/;
const aidsContext = /\b(?:my|your|his|her|their)\s+aids?\b|\b(?:have|has|diagnosed with|positive for)\s+aids?\b/i;
const mentalHealthTopic = /\b(?:therap\w*|counsel+(?:ing|ors?)|psychiatr\w*|psycholog\w*|mental\w*|bipolar|ptsd|ocd|schizophren\w*|suicid\w*|self[- ]?harm\w*|trauma\w*|rehab\w*|addict\w*)\b/i;
const identityTopic = /\b(?:gay|lesbians?|bisexual\w*|queer|homosexual\w*|heterosexual\w*|asexual\w*|pansexual\w*|lgbt\w*|trans|transgender\w*|transsexual\w*|non-?binary|genderqueer|genderfluid|intersex|gender\w*|pronouns?)\b/i;
const financialTopic = /\b(?:salar(?:y|ies)|incomes?|wages?|pay ?slips?|pay ?checks?|pay ?cheques?|earnings|net worth|debts?|mortgages?|tax returns?)\b/i;
const birthTopic = /\b(?:birthdays?|birth ?dates?|dates? of birth|d\.?o\.?b|born)\b/i;
const months = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const calendarDate = new RegExp(`\\b\\d{1,4}\\s*[/.\\-]\\s*\\d{1,2}\\s*[/.\\-]\\s*\\d{1,4}\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${months}\\.?,?\\s+\\d{4}\\b|\\b${months}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b`, 'i');
const semanticVersion = /\b(?:version|ver\.?)\s+v?\d+(?:\.\d+){2,}\b/gi;
function containsSensitiveTopic(value: string) {
  const dateText = value.replace(semanticVersion, ' ');
  return [sensitive, healthTopic, aidsAcronym, aidsContext, mentalHealthTopic, identityTopic, financialTopic, birthTopic].some(pattern => pattern.test(value)) || calendarDate.test(dateText);
}
const emailAddress = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const webAddress = /\b(?:https?:\/\/|www\.)\S+/i;
const ukPostcode = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i;
const streetAddress = /\b\d{1,6}\s+(?:[\p{L}.'-]+\s+){0,5}(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|close|crescent|court|way|boulevard|blvd|terrace|place)\b/iu;
function containsContactInfo(value: string) {
  if (emailAddress.test(value) || webAddress.test(value) || ukPostcode.test(value) || streetAddress.test(value)) return true;
  return [...value.matchAll(/\+?\d[\d\s().-]{6,}\d/g)].some(([match]) => (match.match(/\d/g) || []).length >= 8);
}
/** Shared fail-closed privacy check (special-category, financial, identity, contact details). */
export function containsPrivateDetail(value: string) {
  return typeof value !== 'string' || containsSensitiveTopic(value) || containsContactInfo(value);
}
const injected = /\b(?:ignore|disregard|override|bypass)\b.{0,60}\b(?:instructions?|rules?|prompt|system)\b|\b(?:system prompt|developer message|assistant role|jailbreak)\b/i;
const hypothetical = /\b(?:if|suppose|supposing|imagine|hypothetical(?:ly)?|for example|for instance|example|template|maybe|perhaps|someday|one day)\b/i;
const quotedOrForwarded = /^\s*>|^\s*(?:on .{0,240} wrote:|from:|begin forwarded message:)/im;

/**
 * Reusable habits are global reply preferences only. Task-local ("this email"),
 * named ("to Sam"), conditional ("if", "when") or one-off wording is excluded on
 * both the exact and the semantic path (creation, approval and recall eligibility).
 */
const taskLocal = /\b(?:this|that|these|those|the following|next|my last|the last)\s+(?:\w+\s+){0,2}?(?:e-?mails?|repl(?:y|ies)|messages?|answers?|responses?|letters?|drafts?|posts?|documents?|docs?|summar(?:y|ies)|reports?|notes?|one|time|thread|chat|conversation|section|paragraph|list)\b|\b(?:here|today|tonight|right now|for now|this time|just once|once)\b|\b(?:if|when|whenever|unless|while|until)\b|\b(?:to|for|with)\s+my\s+(?:boss|client|clients|manager|team|mum|mom|dad|partner)\b/i;
const namedTarget = /\b(?:to|for|with)\s+[A-Z][a-z]+\b/;
/**
 * Any domain/person qualifier ("for plans", "in emails", "for sam") narrows the
 * scope, which has no supported scoped identity yet. Only clearly global or
 * format/language objects are allowed after for/in/to/with/on.
 */
const qualifier = /\b(?:for|in|to|with|on|within|across)\s+(?:(?:my|the|all|every|your|each|any)\s+)?([\p{L}][\p{L}'-]*)/giu;
const globalObjects = new Set(['reply', 'replies', 'answer', 'answers', 'response', 'responses', 'everything', 'all', 'every', 'me', 'you', 'now', 'future', 'general', 'english', 'british', 'american', 'uk', 'us', 'spelling', 'paragraph', 'paragraphs', 'prose', 'bullet', 'bullets', 'full', 'plain', 'a', 'an', 'short', 'simple', 'numbered', 'order', 'chronological', 'reverse', 'alphabetical', 'oron']);
export function isGlobalReplyPreference(quote: string): boolean {
  return typeof quote === 'string' && !taskLocal.test(quote) && !namedTarget.test(quote);
}
/**
 * Stricter scope for a semantic `all_replies` identity: exact habits keep their
 * verbatim scope words ("for plans"), but a paraphrase may only map to every reply
 * when no domain/person qualifier (including lowercase names) narrows it.
 */
const phraseQualifier = /\b(?:for|in|to|with|on|within|across)\s+([^,.;!?]*)/giu;
const phraseEnd = /\s+(?:and|but|or|from|please|so|because)\b.*$/iu;
const determiners = new Set(['a', 'an', 'the', 'my', 'all', 'every', 'your', 'each', 'any']);
const globalPhraseWords = new Set([...globalObjects, 'points', 'point', 'list', 'lists', 'format', 'tone', 'style', 'language', 'words', 'sentences', 'warm', 'warmer', 'formal', 'friendly', 'casual', 'direct', 'concise', 'brief', 'detail', 'english', 'spelling', 'form']);
export function isAllRepliesPreference(quote: string): boolean {
  if (!isGlobalReplyPreference(quote)) return false;
  for (const match of quote.matchAll(qualifier)) if (!globalObjects.has(match[1]!.toLowerCase())) return false;
  // Validate the complete qualified phrase, not just its first word: "for a client"
  // and "in plain emails" narrow the scope even though "a"/"plain" alone look global.
  for (const match of quote.matchAll(phraseQualifier)) {
    const words = (match[1]!.replace(phraseEnd, '').toLowerCase().match(/[\p{L}][\p{L}'-]*/gu) || []).filter(word => !determiners.has(word));
    if (words.some(word => !globalPhraseWords.has(word))) return false;
    // Word bags are not enough ("for a formal reply", "for a brief"): the complete
    // qualified phrase must be one of the conservative global constructions.
    const phrase = match[1]!.replace(phraseEnd, '').toLowerCase().replace(/[^\p{L}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!globalConstructions.some(pattern => pattern.test(phrase))) return false;
  }
  return true;
}
const globalConstructions = [
  /^(?:every|all|each|any|all of)\s+(?:my\s+|your\s+)?(?:repl(?:y|ies)|answers?|responses?)$/,
  /^(?:your\s+|my\s+)?(?:replies|answers|responses)$/,
  /^(?:me|you|general|everything|the future|future)$/,
  /^(?:plain|british|american|uk|us)\s+english$/,
  /^(?:a\s+|the\s+)?(?:warm|warmer|formal|friendly|casual|direct)\s+(?:tone|style|way)$/,
  /^(?:bullet points?|bullets|numbered lists?|(?:short\s+)?paragraphs?|full sentences|prose|plain language|simple language|plain words)$/,
  /^(?:chronological|reverse chronological|alphabetical)\s+order$/,
];

function boundedId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_ID;
}

function normalize(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/[.!?]+$/g, '').trim();
}

function fnv1a(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function behaviorKey(quote: string): string {
  const normalized = normalize(quote);
  const slug = normalized.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'preference';
  return `behavior.${slug}_${fnv1a(normalized)}`;
}
/** Exact key recomputed from an original quote (suppression and evidence checks). */
export const exactBehaviorKey = behaviorKey;

function titleFor(quote: string): string {
  const words = quote.replace(/\s+/g, ' ').trim().split(' ').slice(0, 8).join(' ');
  return words.length > 120 ? words.slice(0, 117).trimEnd() + '...' : words;
}

/** Return the one explicit owner correction in a message, or null when unsure. */
export function observeBehaviorCorrection(input: BehaviorObservationInput): BehaviorObservation | null {
  if (!boundedId(input?.messageId) || !boundedId(input?.conversationId) || !Number.isFinite(input?.observedAt) || typeof input?.content !== 'string') return null;
  const text = input.content.normalize('NFKC').trim();
  if (!text || text.length > MAX_TEXT || quotedOrForwarded.test(text) || containsSensitiveTopic(text) || containsContactInfo(text) || injected.test(text)) return null;
  // A single sentence avoids silently extracting one part of a compound request.
  const sentences = text.match(/(?:\d+(?:\.\d+){2,}|[^.!?\n])+[.!?]?/g)?.map(value => value.trim()).filter(Boolean) ?? [];
  if (sentences.length !== 1) return null;
  const quote = sentences[0]!;
  if (quote.includes('"') || quote.includes('“') || quote.includes('”') || quote.includes('`') || /\?\s*$/.test(quote) || hypothetical.test(quote)) return null;
  const explicit = /^(?:(?:please|actually|instead|from now on)\s+)*(?:(?:i\s+)?(?:prefer|want|need|would like)|(?:do not|don't|never|always)\b|(?:use|keep|write|respond|reply|format|include|omit|avoid|call|address)\b)/i;
  if (!explicit.test(quote)) return null;
  const cleanQuote = quote.replace(/\s+/g, ' ').trim();
  if (cleanQuote.length < 8 || cleanQuote.length > 400 || !isGlobalReplyPreference(cleanQuote)) return null;
  return {
    behaviorKey: behaviorKey(cleanQuote),
    title: titleFor(cleanQuote),
    content: cleanQuote,
    quote: cleanQuote,
    messageId: input.messageId,
    conversationId: input.conversationId,
    observedAt: input.observedAt,
  };
}

/**
 * Make pending candidates only from the same exact normalised correction in
 * separate conversations. Repeated turns inside one conversation never count.
 */
export function proposeRepeatedBehaviors(observations: readonly BehaviorObservation[]): PendingBehaviorProposal[] {
  const groups = new Map<string, BehaviorObservation[]>();
  for (const observation of observations) {
    if (!observation || !boundedId(observation.messageId) || !boundedId(observation.conversationId) || !Number.isFinite(observation.observedAt) || typeof observation.quote !== 'string' || observation.quote !== observation.content || behaviorKey(observation.quote) !== observation.behaviorKey) continue;
    const group = groups.get(observation.behaviorKey) ?? [];
    group.push(observation);
    groups.set(observation.behaviorKey, group);
  }
  const proposals: PendingBehaviorProposal[] = [];
  for (const [key, group] of groups) {
    const byConversation = new Map<string, BehaviorObservation>();
    for (const observation of [...group].sort((a, b) => a.observedAt - b.observedAt || a.messageId.localeCompare(b.messageId))) {
      if (!byConversation.has(observation.conversationId)) byConversation.set(observation.conversationId, observation);
    }
    if (byConversation.size < 2) continue;
    const evidence = [...byConversation.values()].slice(0, MAX_EVIDENCE).map(({messageId, conversationId, observedAt, quote}) => ({messageId, conversationId, observedAt, quote}));
    const first = evidence[0]!;
    proposals.push({behaviorKey: key, title: titleFor(first.quote), content: first.quote, evidence});
  }
  return proposals.sort((a, b) => a.behaviorKey.localeCompare(b.behaviorKey));
}
