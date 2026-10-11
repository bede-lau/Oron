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

const STOP_WORDS = new Set([
  "a", "about", "after", "all", "an", "and", "any", "are", "as", "at", "be", "because", "been", "before", "being", "between", "both", "but", "by", "can", "could", "did", "do", "does", "for", "from", "get", "give", "had", "has", "have", "how", "i", "if", "in", "into", "is", "it", "its", "just", "me", "more", "my", "of", "on", "or", "our", "please", "show", "some", "tell", "than", "that", "the", "their", "them", "then", "there", "these", "they", "this", "those", "to", "up", "us", "was", "we", "were", "what", "when", "where", "which", "who", "why", "will", "with", "would", "you", "your",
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

/** Ranks sources from every provider using the same query and bounded context budget. */
export function rankKnowledgeSources<T extends KnowledgeRecord>(
  records: T[],
  query: string,
  selectedIds?: string[],
  limit = 8,
): T[] {
  const eligible = records.filter((record) =>
    isSourceEligible(record) &&
    (!selectedIds || selectedIds.includes(record.id)),
  );
  const queryTerms = [...new Set(tokens(query).filter((token) => !STOP_WORDS.has(token)))];
  const lastSync = (record: KnowledgeRecord) => time(record.syncedAt ?? record.updatedAt);
  if (!queryTerms.length) return eligible.sort((a, b) => lastSync(b) - lastSync(a)).slice(0, limit);

  const documents = eligible.map((record) => {
    const titleTokens = tokens(record.title ?? "");
    const contentTokens = tokens(record.content ?? "");
    const frequencies = new Map<string, number>();
    for (const token of contentTokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    return { record, titleTokens: new Set(titleTokens), frequencies, fullText: `${record.title ?? ""}\n${record.content ?? ""}`.toLocaleLowerCase() };
  });

  const documentFrequency = new Map<string, number>();
  for (const term of queryTerms) {
    documentFrequency.set(term, documents.reduce((count, document) =>
      count + (document.titleTokens.has(term) || document.frequencies.has(term) ? 1 : 0), 0));
  }

  const phrase = query.trim().toLocaleLowerCase().replace(/\s+/g, " ");
  const ranked = documents.map((document) => {
    let score = 0;
    for (const term of queryTerms) {
      const frequency = document.frequencies.get(term) ?? 0;
      const titleBoost = document.titleTokens.has(term) ? 3 : 0;
      const idf = Math.log(1 + (documents.length + 1) / (1 + (documentFrequency.get(term) ?? 0)));
      score += idf * (titleBoost + Math.min(frequency, 3) * 0.6);
    }
    if (phrase.length >= 12 && document.fullText.includes(phrase)) score += 5;
    if (document.record.status === "stale") score *= 0.92;
    const updatedAt = lastSync(document.record);
    const ageDays = updatedAt ? Math.max(0, (Date.now() - updatedAt) / 86_400_000) : 365;
    score += 0.2 / (1 + ageDays / 90);
    return { record: document.record, score, updatedAt };
  }).sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
  const relevant = ranked.filter((item) => item.score > 0.25).slice(0, limit).map((item) => item.record);
  return relevant.length ? relevant : eligible.sort((a, b) => lastSync(b) - lastSync(a)).slice(0, Math.min(limit, 4));
}

/** A denial or expired task capture can never be used as saved evidence. */
export function isSourceEligible(record: KnowledgeRecord, now = Date.now()): boolean {
  return (record.status === "ready" || record.status === "stale") &&
    !["revoked", "denied", "disconnected", "forgotten"].includes(record.accessStatus ?? "") &&
    (!record.expiresAt || time(record.expiresAt) > now);
}

type Provenanced = { unscopedContext?: boolean; id?: string; sourceIds?: string[]; contextSourceIds?: string[]; meta?: { sourceIds?: string[] }; sourceRevisions?: { id: string; revision?: string | number; expiresAt?: number | null }[] };
export function provenanceIds(record: Provenanced): string[] {
  return [...new Set([...(record.sourceIds ?? []), ...(record.contextSourceIds ?? []), ...(record.meta?.sourceIds ?? []), ...(record.sourceRevisions ?? []).map(ref => ref.id)])];
}

/** Strict selection applies to every layer; mixed-origin derived claims are excluded. */
export function scopeKnowledgeContext<S extends KnowledgeRecord & { revision?: number | string }, M extends Provenanced, W extends Provenanced, H extends Provenanced>(input: {
  sources: S[]; memories: M[]; wiki: W[]; history: H[]; sourceIds?: string[]; now?: number;
}): { sources: S[]; memories: M[]; wiki: W[]; history: H[] } {
  const now = input.now ?? Date.now();
  const selected = input.sourceIds === undefined ? null : new Set(input.sourceIds);
  const eligible = new Map(input.sources.filter(source => isSourceEligible(source, now) && (!selected || selected.has(source.id))).map(source => [source.id, source]));
  const allowed = (record: Provenanced): boolean => {
    const ids = provenanceIds(record);
    if (selected && (!ids.length || record.unscopedContext === true)) return false;
    if (!ids.every(id => eligible.has(id))) return false;
    return (record.sourceRevisions ?? []).every(ref => {
      const source = eligible.get(ref.id);
      return !!source && (!ref.expiresAt || ref.expiresAt > now) && (ref.revision === undefined || ref.revision === (source.revision ?? source.syncedAt ?? source.updatedAt));
    });
  };
  return { sources: [...eligible.values()], memories: input.memories.filter(allowed), wiki: input.wiki.filter(allowed), history: input.history.filter(allowed) };
}
