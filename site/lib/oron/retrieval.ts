import { isSourceEligible } from "./knowledge";
import { db, listSourceMetadata, type RecordItem } from "./store";

type SourceDocumentCandidate = { sourceId: string };
const FALLBACK_HYDRATION_BATCH_KEYS = 64;
type SourceRow = { id: string; data: string; created_at: number; updated_at: number };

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

async function readLegacySourceRows(owner: string, ids: string[]): Promise<SourceRow[]> {
  try {
    const result = await db().prepare(`WITH requested_legacy_sources AS (SELECT value AS id FROM json_each(?))
      SELECT s.id,s.data,s.created_at,s.updated_at
      FROM requested_legacy_sources r CROSS JOIN records s ON s.id=r.id AND s.owner=? AND s.kind='source'`)
      .bind(JSON.stringify(ids), owner).all<SourceRow>();
    return result.results || [];
  } catch (error) {
    if (
      ids.length < 2 ||
      !(error instanceof Error) ||
      !error.message.includes("D1 query result exceeded the maximum response size limit")
    ) throw error;
    const middle = Math.floor(ids.length / 2);
    return [
      ...await readLegacySourceRows(owner, ids.slice(0, middle)),
      ...await readLegacySourceRows(owner, ids.slice(middle)),
    ];
  }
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
  for (let start = 0; start < candidates.length; start += FALLBACK_HYDRATION_BATCH_KEYS) {
    const batch = candidates.slice(start, start + FALLBACK_HYDRATION_BATCH_KEYS)
      .filter((source) => isSourceEligible(source));
    if (!batch.length) continue;
    const rows = await readLegacySourceRows(owner, [...new Set(batch.map((source) => source.id))]);
    const latest = new Map(rows.map((row) => [row.id, row]));
    for (const expected of batch) {
      const row = latest.get(expected.id);
      if (!row) continue;
      const current: RecordItem = {
        ...JSON.parse(row.data), id: row.id, createdAt: row.created_at, updatedAt: row.updated_at,
      };
      if (isSourceEligible(current) && sameSourceGeneration(expected, current)) {
        hydrated.push(current);
      }
    }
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
