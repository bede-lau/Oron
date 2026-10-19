type KnowledgeRecord = {
  id: string;
  title?: string;
  content?: string;
  status?: string;
  updatedAt?: number | string;
  syncedAt?: number | string;
  accessStatus?: string;
  expiresAt?: number | string | null;
};

export const CHAT_CONTEXT_LIMITS = {
  sources: { maxRecords: 8, maxCharsPerRecord: 6_000 },
  memories: { maxRecords: 8, maxCharsPerRecord: 1_500 },
  wiki: { maxRecords: 4, maxCharsPerRecord: 3_000 },
} as const;
export const CHAT_CONTEXT_MAX_CHARS =
  CHAT_CONTEXT_LIMITS.sources.maxRecords *
    CHAT_CONTEXT_LIMITS.sources.maxCharsPerRecord +
  CHAT_CONTEXT_LIMITS.memories.maxRecords *
    CHAT_CONTEXT_LIMITS.memories.maxCharsPerRecord +
  CHAT_CONTEXT_LIMITS.wiki.maxRecords *
    CHAT_CONTEXT_LIMITS.wiki.maxCharsPerRecord;
export type KnowledgeContext<T> = { record: T; content: string };

const STOP_WORDS = new Set([
  "a",
  "about",
  "after",
  "all",
  "an",
  "and",
  "any",
  "are",
  "as",
  "at",
  "be",
  "because",
  "been",
  "before",
  "being",
  "between",
  "both",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "for",
  "from",
  "get",
  "give",
  "had",
  "has",
  "have",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "just",
  "me",
  "more",
  "my",
  "of",
  "on",
  "or",
  "our",
  "please",
  "show",
  "some",
  "tell",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "to",
  "up",
  "us",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
  "keep", "under", "words", "word", "cite", "citing", "link", "sources", "source",
  "specific", "original", "document", "page", "file", "gmail", "notion", "drive",
]);
function tokens(value: string): string[] {
  return value.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
}
function time(value: number | string | undefined): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
  }
  return 0;
}

type QueryMatcher = { terms: string[]; expression: RegExp };
/** Shared content terms for document retrieval and excerpt ranking. */
export function knowledgeQueryTerms(query: string): string[] {
  return [...new Set(tokens(query).filter((token) => !STOP_WORDS.has(token)))];
}
function matcher(query: string): QueryMatcher | null {
  const terms = knowledgeQueryTerms(query);
  if (!terms.length) return null;
  return {
    terms,
    expression: new RegExp(
      `(?:^|[^\\p{L}\\p{N}])(${terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?=$|[^\\p{L}\\p{N}])`,
      "gu",
    ),
  };
}
function matchFrequencies(
  value: string,
  queryMatcher: QueryMatcher,
): Map<string, number> {
  queryMatcher.expression.lastIndex = 0;
  const frequencies = new Map<string, number>();
  for (
    let match = queryMatcher.expression.exec(value);
    match;
    match = queryMatcher.expression.exec(value)
  ) {
    const term = match[1];
    frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
  }
  return frequencies;
}
function excerpt(
  content: string,
  queryMatcher: QueryMatcher | null,
  maxChars: number,
): string {
  if (content.length <= maxChars) return content;
  if (!queryMatcher || maxChars < 3) return content.slice(0, maxChars);
  const normalized = content.toLocaleLowerCase();
  queryMatcher.expression.lastIndex = 0;
  const positionsByTerm = new Map<string, { first: number; last: number }>();
  const hits: Array<{ position: number; term: string }> = [];
  const frequencies = new Map<string, number>();
  for (
    let match = queryMatcher.expression.exec(normalized);
    match;
    match = queryMatcher.expression.exec(normalized)
  ) {
    const term = match[1],
      position = match.index + match[0].length - term.length,
      previous = positionsByTerm.get(term);
    hits.push({ position, term });
    frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    positionsByTerm.set(
      term,
      previous
        ? { first: previous.first, last: position }
        : { first: position, last: position },
    );
  }
  const positions = [...positionsByTerm.values()]
    .flatMap(({ first, last }) => (last === first ? [first] : [first, last]))
    .sort((a, b) => a - b);
  if (!positions.length) return content.slice(0, maxChars);
  // Keep one substantial passage around the strongest cluster of query terms.
  // First/last-only snippets can omit a decisive middle section, particularly
  // when a broad word such as "network" occurs throughout a long notebook.
  if (maxChars >= 120 && hits.length >= 2) {
    const span = Math.floor(maxChars * 0.65) - 2;
    const weights = new Map([...frequencies].map(([term, count]) => [term, 1 + Math.log(1 + hits.length / count)]));
    const counts = new Map<string, number>();
    let left = 0, right = 0, score = 0, best = -1, bestStart = 0;
    for (const hit of hits) {
      const start = Math.max(0, Math.min(content.length - span, hit.position - Math.min(400, Math.floor(span * 0.1))));
      const end = start + span;
      while (right < hits.length && hits[right].position < end) {
        const term = hits[right++].term, count = counts.get(term) ?? 0;
        if (!count) score += weights.get(term)!;
        counts.set(term, count + 1);
      }
      while (left < right && hits[left].position < start) {
        const term = hits[left++].term, count = counts.get(term)! - 1;
        if (!count) score -= weights.get(term)!;
        counts.set(term, count);
      }
      if (score > best + 0.000001) { best = score; bestStart = start; }
    }
    const windows = [{ start: bestStart, end: bestStart + span }];
    const outside = positions.filter(position => position < bestStart || position >= bestStart + span);
    const uniqueOutside = outside.filter((position, index) => !index || position !== outside[index - 1]);
    const selected = uniqueOutside.length <= 6 ? uniqueOutside : Array.from({ length: 6 }, (_, index) => uniqueOutside[Math.round(index * (uniqueOutside.length - 1) / 5)]);
    const separator = "\n…\n";
    const secondarySpan = selected.length ? Math.floor((maxChars - span - 2 - selected.length * (separator.length + 2)) / selected.length) : 0;
    if (secondarySpan > 0) for (const position of selected) {
      const start = Math.max(0, Math.min(content.length - secondarySpan, position - Math.floor(secondarySpan * 0.4)));
      windows.push({ start, end: start + secondarySpan });
    }
    windows.sort((a, b) => a.start - b.start);
    const merged: typeof windows = [];
    for (const window of windows) {
      const last = merged.at(-1);
      if (last && window.start <= last.end) last.end = Math.max(last.end, window.end);
      else merged.push({ ...window });
    }
    return merged.map(({ start, end }) => `${start ? "…" : ""}${content.slice(start, end)}${end < content.length ? "…" : ""}`).join(separator).slice(0, maxChars);
  }
  const unique = positions.filter(
    (position, index) => index === 0 || position !== positions[index - 1],
  );
  const selected =
    unique.length <= 6
      ? unique
      : Array.from(
          { length: 6 },
          (_, index) => unique[Math.round((index * (unique.length - 1)) / 5)],
        );
  const separator = "\n…\n";
  const charsPerExcerpt = Math.max(
    1,
    Math.floor(
      (maxChars - separator.length * (selected.length - 1)) / selected.length,
    ),
  );
  return selected
    .map((position) => {
      const reservedEllipses = charsPerExcerpt > 2 ? 2 : 0,
        span = Math.max(1, charsPerExcerpt - reservedEllipses);
      let start = Math.max(0, position - Math.floor(span * 0.4));
      const end = Math.min(content.length, start + span);
      start = Math.max(0, end - span);
      return `${start ? "…" : ""}${content.slice(start, end)}${end < content.length ? "…" : ""}`;
    })
    .join(separator)
    .slice(0, maxChars);
}
/** Builds bounded excerpts, preferring query evidence anywhere in each record. */
export function buildKnowledgeContext<T extends KnowledgeRecord>(
  records: T[],
  query: string,
  maxCharsPerRecord: number,
): KnowledgeContext<T>[] {
  const queryMatcher = matcher(query);
  return records.map((record) => ({
    record,
    content: excerpt(
      String(record.content ?? ""),
      queryMatcher,
      maxCharsPerRecord,
    ),
  }));
}

/** Ranks already-authorized records using the query and a bounded context budget. */
export function rankKnowledgeRecords<T extends KnowledgeRecord>(
  records: T[],
  query: string,
  limit = 8,
  allowFallback = true,
): T[] {
  const queryMatcher = matcher(query),
    lastSync = (record: KnowledgeRecord) =>
      time(record.syncedAt ?? record.updatedAt);
  if (!queryMatcher)
    return allowFallback ? [...records]
      .sort((a, b) => lastSync(b) - lastSync(a))
      .slice(0, limit) : [];
  const documents = records.map((record) => {
    const title = (record.title ?? "").toLocaleLowerCase(),
      content = (record.content ?? "").toLocaleLowerCase();
    return {
      record,
      titleTokens: new Set(matchFrequencies(title, queryMatcher).keys()),
      frequencies: matchFrequencies(content, queryMatcher),
      title,
      content,
    };
  });
  const documentFrequency = new Map<string, number>();
  for (const term of queryMatcher.terms)
    documentFrequency.set(
      term,
      documents.reduce(
        (count, document) =>
          count +
          (document.titleTokens.has(term) || document.frequencies.has(term)
            ? 1
            : 0),
        0,
      ),
    );
  const phrase = query.trim().toLocaleLowerCase().replace(/\s+/g, " ");
  const ranked = documents
    .map((document) => {
      let score = 0;
      for (const term of queryMatcher.terms) {
        const frequency = document.frequencies.get(term) ?? 0,
          titleBoost = document.titleTokens.has(term) ? 3 : 0,
          idf = Math.log(
            1 +
              (documents.length + 1) / (1 + (documentFrequency.get(term) ?? 0)),
          );
        score += idf * (titleBoost + Math.min(frequency, 3) * 0.6);
      }
      if (
        phrase.length >= 12 &&
        (document.title.includes(phrase) || document.content.includes(phrase))
      )
        score += 5;
      if (document.record.status === "stale") score *= 0.92;
      const updatedAt = lastSync(document.record),
        ageDays = updatedAt
          ? Math.max(0, (Date.now() - updatedAt) / 86_400_000)
          : 365;
      score += 0.2 / (1 + ageDays / 90);
      return { record: document.record, score, updatedAt };
    })
    .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
  const relevant = ranked
    .filter((item) => item.score > 0.25)
    .slice(0, limit)
    .map((item) => item.record);
  return relevant.length
    ? relevant
    : allowFallback ? [...records]
        .sort((a, b) => lastSync(b) - lastSync(a))
        .slice(0, Math.min(limit, 4)) : [];
}
/** A denial or expired task capture can never be used as saved evidence. */
export function isSourceEligible(
  record: KnowledgeRecord,
  now = Date.now(),
): boolean {
  return (
    (record.status === "ready" || record.status === "stale") &&
    !["revoked", "denied", "disconnected", "forgotten"].includes(
      record.accessStatus ?? "",
    ) &&
    (!record.expiresAt || time(record.expiresAt) > now)
  );
}
/** Ranks usable sources from every provider using the same query and bounded context budget. */
export function rankKnowledgeSources<T extends KnowledgeRecord>(
  records: T[],
  query: string,
  selectedIds?: string[],
  limit = 8,
): T[] {
  return rankKnowledgeRecords(
    records.filter(
      (record) =>
        isSourceEligible(record) &&
        (!selectedIds || selectedIds.includes(record.id)),
    ),
    query,
    limit,
  );
}

type Provenanced = {
  unscopedContext?: boolean;
  id?: string;
  sourceIds?: string[];
  contextSourceIds?: string[];
  meta?: { sourceIds?: string[] };
  sourceRevisions?: {
    id: string;
    revision?: string | number;
    expiresAt?: number | null;
  }[];
};
export function provenanceIds(record: Provenanced): string[] {
  return [
    ...new Set([
      ...(record.sourceIds ?? []),
      ...(record.contextSourceIds ?? []),
      ...(record.meta?.sourceIds ?? []),
      ...(record.sourceRevisions ?? []).map((ref) => ref.id),
    ]),
  ];
}
/** Strict selection applies to every layer; mixed-origin derived claims are excluded. */
export function scopeKnowledgeContext<
  S extends KnowledgeRecord & { revision?: number | string },
  M extends Provenanced,
  W extends Provenanced,
  H extends Provenanced,
>(input: {
  sources: S[];
  memories: M[];
  wiki: W[];
  history: H[];
  sourceIds?: string[];
  now?: number;
}): { sources: S[]; memories: M[]; wiki: W[]; history: H[] } {
  const now = input.now ?? Date.now(),
    selected = input.sourceIds === undefined ? null : new Set(input.sourceIds),
    eligible = new Map(
      input.sources
        .filter(
          (source) =>
            isSourceEligible(source, now) &&
            (!selected || selected.has(source.id)),
        )
        .map((source) => [source.id, source]),
    );
  const allowed = (record: Provenanced): boolean => {
    const ids = provenanceIds(record);
    if (selected && (!ids.length || record.unscopedContext === true))
      return false;
    if (!ids.every((id) => eligible.has(id))) return false;
    return (record.sourceRevisions ?? []).every((ref) => {
      const source = eligible.get(ref.id);
      return (
        !!source &&
        (!ref.expiresAt || ref.expiresAt > now) &&
        (ref.revision === undefined ||
          ref.revision ===
            (source.revision ?? source.syncedAt ?? source.updatedAt))
      );
    });
  };
  return {
    sources: [...eligible.values()],
    memories: input.memories.filter(allowed),
    wiki: input.wiki.filter(allowed),
    history: input.history.filter(allowed),
  };
}
