import { isSourceEligible } from "./knowledge";

export type MemoryKnowledgeSource = {
  id: string;
  provider: string;
  title: string;
  reference?: string;
  status: string;
  accessStatus?: string;
  expiresAt?: number | string | null;
  indexedCount?: number;
  indexTruncated?: boolean;
  partial?: boolean;
  coverage?: string;
  syncError?: string;
};

export type KnowledgeProviderGroup = {
  provider: string;
  label: string;
  sources: MemoryKnowledgeSource[];
};

const PROVIDER_LABELS: Record<string, string> = {
  gmail: "Gmail",
  notion: "Notion",
  drive: "Google Drive",
  calendar: "Google Calendar",
  github: "GitHub",
  obsidian: "Obsidian",
  manual: "Notes",
  note: "Notes",
};

const PROVIDER_ORDER = ["gmail", "notion", "drive", "calendar", "github", "obsidian", "manual", "note"];

export function summarizeMemoryKnowledge<T extends MemoryKnowledgeSource>(sources: T[], now = Date.now()) {
  const available = sources.filter((source) => isSourceEligible(source, now));
  const attention = sources.filter((source) => !isSourceEligible(source, now));
  const providerOrder = new Map(PROVIDER_ORDER.map((provider, index) => [provider, index]));
  const providerFor = (source: MemoryKnowledgeSource) => source.provider === "manual" && source.reference?.startsWith("vault:Desktop/2nd Brain/") ? "obsidian" : source.provider;
  const groups = [...new Set(available.map(providerFor))]
    .sort((a, b) => (providerOrder.get(a) ?? PROVIDER_ORDER.length) - (providerOrder.get(b) ?? PROVIDER_ORDER.length) || a.localeCompare(b))
    .map((provider) => ({
      provider,
      label: PROVIDER_LABELS[provider] || provider,
      sources: available.filter((source) => providerFor(source) === provider),
    }));

  return { available, attention, groups };
}

export function sourceKnowledgeStatus(source: MemoryKnowledgeSource) {
  const flags: string[] = [];
  if (source.status === "stale") flags.push("Refresh needed");
  if (source.partial || source.indexTruncated) flags.push("Limited capture");
  if (source.syncError) flags.push("Last refresh failed");
  return flags;
}

export function indexedDocumentCount(source: MemoryKnowledgeSource): number | undefined {
  return Number.isSafeInteger(source.indexedCount) && Number(source.indexedCount) >= 0
    ? Number(source.indexedCount)
    : undefined;
}
