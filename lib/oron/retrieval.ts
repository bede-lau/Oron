import { isSourceEligible } from "./knowledge";
import { get, listSourceMetadata, type RecordItem } from "./store";

type SourceDocumentCandidate = { sourceId: string };
const FALLBACK_HYDRATION_CONCURRENCY = 4;

function sourceVersion(source: RecordItem): string | number {
  return source.revision || source.syncedAt || source.updatedAt;
}

function sameSourceGeneration(
  expected: RecordItem,
  current: RecordItem,
): boolean {
  return (
    sourceVersion(current) === sourceVersion(expected) &&
    current.docSyncToken === expected.docSyncToken
  );
}

async function currentEligibleSource(
  owner: string,
  source: RecordItem,
): Promise<RecordItem | null> {
  if (!isSourceEligible(source)) return null;
  const current = await get(owner, "source", source.id);
  if (
    !current ||
    !isSourceEligible(current) ||
    !sameSourceGeneration(source, current)
  )
    return null;
  return current;
}

/** Loads source state and provenance without transferring aggregate bodies. */
export async function loadChatSources(owner: string): Promise<RecordItem[]> {
  return listSourceMetadata(owner, 200);
}

/**
 * Rehydrates only sources selected by the legacy fallback predicate, after
 * indexed documents and live Gmail evidence are known. The current parent
 * must retain the same revision and document nonce before its body is used.
 */
export async function hydrateLegacySourceFallback(
  owner: string,
  scopedSources: readonly RecordItem[],
  documents: readonly SourceDocumentCandidate[],
  options: {
    selectedSourceIds?: readonly string[];
    liveMailbox?: boolean;
  } = {},
): Promise<RecordItem[]> {
  const candidates = scopedSources
    .filter(
      (source) =>
        isSourceEligible(source) &&
        (!source.docSyncToken ||
          (options.selectedSourceIds !== undefined && !documents.length)) &&
        (!options.liveMailbox || source.provider !== "gmail"),
    );
  const hydrated: RecordItem[] = [];
  for (let start = 0; start < candidates.length; start += FALLBACK_HYDRATION_CONCURRENCY) {
    const batch = candidates.slice(start, start + FALLBACK_HYDRATION_CONCURRENCY);
    const current = await Promise.all(
      batch.map((source) => currentEligibleSource(owner, source)),
    );
    hydrated.push(...current.filter((source): source is RecordItem => source !== null));
  }
  return hydrated;
}

const TRIVIAL_REPLY = /^(?:ok(?:ay)?|thanks?|thank you|hi|hello|acknowledged|received|done)$/iu;

function isTrivialReply(value: string): boolean {
  const trimmed = value.trim();
  const unquoted =
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
      ? trimmed.slice(1, -1).trim()
      : trimmed;
  return TRIVIAL_REPLY.test(unquoted.replace(/[.!]+$/u, "").trim());
}

/**
 * Skip retrieval only for self-contained acknowledgements. Any ambiguity,
 * source scope, or attachment retains normal retrieval behaviour.
 */
export function shouldRetrieveKnowledge(
  message: string,
  options: { sourceIds?: readonly string[]; hasAttachments?: boolean } = {},
): boolean {
  if (options.sourceIds !== undefined || options.hasAttachments) return true;
  if (isTrivialReply(message)) return false;
  const instruction = /^reply\s+with\s+exactly\s*:\s*(.+)$/iu.exec(message.trim());
  return !instruction || !isTrivialReply(instruction[1]);
}
