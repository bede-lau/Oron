export type WikiEvidenceInput = {
  id: string;
  sourceId: string;
  provider: string;
  title: string;
  url: string;
  content: string;
  parentRevision: number;
  capturedAt?: string | number;
  partial?: boolean;
};

export type SelectedWikiEvidence = WikiEvidenceInput & {
  excerpt: string;
  excerpted: boolean;
  partial: boolean;
};

export type WikiEvidenceSelection = {
  documents: SelectedWikiEvidence[];
  totalDocuments: number;
  omittedDocuments: number;
  omittedCharacters: number;
  excerptedCharacters: number;
  contentCharacters: number;
};

/** Select evidence evenly across source records under strict request-size bounds. */
export function selectWikiEvidence(
  input: WikiEvidenceInput[],
  limits: { maxDocuments?: number; maxTotalChars?: number; maxDocumentChars?: number } = {},
): WikiEvidenceSelection {
  const maxDocuments = limits.maxDocuments ?? 48;
  const maxTotalChars = limits.maxTotalChars ?? 64_000;
  const maxDocumentChars = limits.maxDocumentChars ?? 4_000;
  if (![maxDocuments, maxTotalChars, maxDocumentChars].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new TypeError('Wiki evidence limits must be positive safe integers.');
  }

  const groups = new Map<string, WikiEvidenceInput[]>();
  for (const item of input) {
    if (!item.id || !item.sourceId || !item.content.trim()) continue;
    const groupKey = `${item.provider}\u0000${item.sourceId}`;
    const group = groups.get(groupKey) ?? [];
    group.push(item);
    groups.set(groupKey, group);
  }
  const providers = [...new Set([...groups.keys()].map(key => key.split('\u0000', 1)[0]))].sort();
  const groupsByProvider = new Map(providers.map(provider => [provider, [...groups.entries()]
    .filter(([key]) => key.startsWith(`${provider}\u0000`))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, documents]) => documents)]));
  for (const group of groups.values()) group.sort((a, b) => a.id.localeCompare(b.id));

  const picked: WikiEvidenceInput[] = [];
  const baseQuota = Math.floor(maxDocuments / Math.max(1, providers.length));
  const quotas = new Map(providers.map((provider, index) => [provider, baseQuota + (index < maxDocuments % Math.max(1, providers.length) ? 1 : 0)]));
  for (const provider of providers) {
    const parentGroups = groupsByProvider.get(provider) ?? [];
    const quota = quotas.get(provider) ?? 0;
    let depth = 0;
    while (picked.filter(item => item.provider === provider).length < quota) {
      let added = false;
      for (const parent of parentGroups) {
        const item = parent[depth];
        if (!item) continue;
        picked.push(item);
        added = true;
        if (picked.filter(value => value.provider === provider).length >= quota) break;
      }
      if (!added) break;
      depth++;
    }
  }
  // Reassign unused provider quota evenly when a provider has little content.
  if (picked.length < maxDocuments) {
    let depth = 0;
    const maxDepth = Math.max(0, ...[...groups.values()].map(group => group.length));
    while (picked.length < maxDocuments && depth < maxDepth) {
      for (const provider of providers) {
        for (const parent of groupsByProvider.get(provider) ?? []) {
          const item = parent[depth];
          if (!item || picked.some(value => value.id === item.id)) continue;
          picked.push(item);
          if (picked.length >= maxDocuments) break;
        }
        if (picked.length >= maxDocuments) break;
      }
      depth++;
    }
  }

  const selected: SelectedWikiEvidence[] = [];
  let contentCharacters = 0;
  for (let index = 0; index < picked.length; index++) {
    const item = picked[index];
    const remaining = maxTotalChars - contentCharacters;
    const documentsLeft = picked.length - index;
    const fairShare = Math.ceil(remaining / documentsLeft);
    const excerpt = item.content.slice(0, Math.min(maxDocumentChars, fairShare));
    if (!excerpt.trim()) continue;
    const excerpted = excerpt.length < item.content.length;
    selected.push({ ...item, excerpt, excerpted, partial: item.partial === true || excerpted });
    contentCharacters += excerpt.length;
  }

  const selectedIds = new Set(selected.map(item => item.id));
  const omitted = input.filter(item => item.content.trim() && !selectedIds.has(item.id));
  const excerptedCharacters = selected.reduce((sum, item) => sum + Math.max(0, input.find(candidate => candidate.id === item.id)!.content.length - item.excerpt.length), 0);
  return {
    documents: selected,
    totalDocuments: input.filter(item => item.content.trim()).length,
    omittedDocuments: omitted.length,
    omittedCharacters: omitted.reduce((sum, item) => sum + item.content.length, 0),
    excerptedCharacters,
    contentCharacters,
  };
}
