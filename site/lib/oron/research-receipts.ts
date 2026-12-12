import type { TrustedLinkSeed } from './link-exploration';
import { legacyResearchResourceUrls, selectPriorResearchLinks } from './research-input';

/** A current source snapshot is injected so receipt lookup cannot read source bodies. */
export type ResearchReceiptSource = {
  id: string;
  provider?: string;
  status?: string;
  accessStatus?: string;
  revision?: string | number;
  syncedAt?: string | number;
  updatedAt?: string | number;
  expiresAt?: string | number | null;
};

export type ResearchReceiptLookup = {
  database: D1Database;
  owner: string;
  /** The owned Gmail source used for the current live message reads. */
  gmailSourceId: string;
  /** Raw Gmail API message IDs from those current reads (without `gmail:`). */
  gmailMessageIds: readonly string[];
  /** Metadata-only snapshots from the current request's authorized sources. */
  currentSources: readonly ResearchReceiptSource[];
  now?: number;
};

// One fixed metadata allowlist. No request data or document body can add a column.
const sources = ['SourceIds', 'SourceRevisions'] as const;
const context = ['MemoryIds', 'WikiIds', 'AttachmentIds', 'ContextSourceIds'] as const;
const fields = {
  message: ['ConversationId', 'TaskCaptureId', ...sources, 'GmailMessageIds', 'ResearchResourceUrls', 'Completion', ...context],
  outcome: ['ConversationId', 'TaskCaptureId', 'Result', ...sources, 'Completion', 'ObservableMessageId', 'Trace', ...context],
  capture: ['ConversationId', ...sources, ...context],
} as const;
type Participant = keyof typeof fields;
type Row = {
  [P in Participant as `${P}${typeof fields[P][number]}`]: string | null;
} & Record<`${Participant}UnscopedContext`, number | null> & {
  messageId: string;
  messageCreatedAt: number;
  outcomeId: string;
};

function columns(part: Participant) {
  const table = { message: 'm', outcome: 'o', capture: 'capture' }[part];
  return [...fields[part], 'UnscopedContext'].map(field => {
    const key = field === 'ObservableMessageId' ? 'observableResult.messageId'
      : field === 'Trace' ? 'exploration.trace' : field[0].toLowerCase() + field.slice(1);
    // Keep JSON containers encoded so invalid strings and nulls cannot look like absent lists.
    const scalar = ['ConversationId', 'TaskCaptureId', 'Result', 'ObservableMessageId', 'UnscopedContext'].includes(field);
    return `${table}.data ${scalar ? '->>' : '->'} '$.${key}' AS ${part}${field}`;
  }).join(',\n    ');
}

function provenance(row: Row, part: Participant) {
  return {
    conversationId: row[`${part}ConversationId`],
    sourceIds: json(row[`${part}SourceIds`]), sourceRevisions: json(row[`${part}SourceRevisions`]),
    memoryIds: json(row[`${part}MemoryIds`]), wikiIds: json(row[`${part}WikiIds`]),
    attachmentIds: json(row[`${part}AttachmentIds`]), contextSourceIds: json(row[`${part}ContextSourceIds`]),
    unscopedContext: row[`${part}UnscopedContext`],
  };
}

type Data = Record<string, unknown>;

function json(value: string | null): unknown {
  if (!value) return undefined;
  try { return JSON.parse(value); } catch { return undefined; }
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every(item => typeof item === 'string') ? value : null;
}

function sameSet(actual: readonly string[], expected: readonly string[]): boolean {
  const actualSet = new Set(actual), expectedSet = new Set(expected);
  return actual.length === actualSet.size && expected.length === expectedSet.size && actualSet.size === expectedSet.size && [...actualSet].every(id => expectedSet.has(id));
}

function timestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') { const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : null; }
  return null;
}

function sourceRevision(source: ResearchReceiptSource): string | number | undefined {
  return source.revision ?? source.syncedAt ?? source.updatedAt;
}

function sourceIsCurrent(source: ResearchReceiptSource, now: number): boolean {
  const expiresAt = timestamp(source.expiresAt);
  return source.provider === 'gmail' && (source.status === 'ready' || source.status === 'stale') &&
    !['revoked', 'denied', 'disconnected', 'forgotten'].includes(source.accessStatus ?? '') &&
    (expiresAt === null || expiresAt > now) && sourceRevision(source) !== undefined;
}

function requestedConfiguration(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const checks = (value as Data).checks;
  return Array.isArray(checks) && checks.some(check => !!check && typeof check === 'object' &&
    (check as Data).id === 'requested_configuration' && (check as Data).status === 'satisfied');
}

/** Reject a row with other source, memory, wiki, attachment, or unscoped dependencies.
 * This deliberately makes cross-conversation URL receipts Gmail-only. */
function gmailOnlyProvenance(record: Data, source: ResearchReceiptSource, now: number): boolean {
  // SQLite returns JSON false as 0. Reject malformed non-null flags as well as true.
  if (record.unscopedContext != null && record.unscopedContext !== 0) return false;
  for (const value of [record.memoryIds, record.wikiIds, record.attachmentIds]) {
    if (value !== undefined && (!Array.isArray(value) || value.length !== 0)) return false;
  }
  const ids = strings(record.sourceIds), contextIds = record.contextSourceIds === undefined ? [] : strings(record.contextSourceIds);
  const revisions = record.sourceRevisions;
  if (!ids || !sameSet(ids, [source.id]) || contextIds === null || !sameSet(contextIds, [])) return false;
  if (!Array.isArray(revisions) || !revisions.length) return false;
  const current = sourceRevision(source);
  return revisions.every(ref => {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return false;
    const data = ref as Data, expiresAt = timestamp(data.expiresAt);
    return data.id === source.id && data.revision === current && (expiresAt === null || expiresAt > now);
  });
}

function receiptUrls(message: Data, outcome: Data): string[] {
  const turn = {
    id: message.id as string,
    role: 'assistant',
    content: null,
    conversationId: message.conversationId as string,
    taskCaptureId: message.taskCaptureId as string,
    sourceIds: message.sourceIds as string[],
  };
  const verified = new Set(legacyResearchResourceUrls(turn, outcome));
  if (!verified.size) return [];
  const stored = message.researchResourceUrls;
  // Newer receipts must still be matched to the actual successful trace. Older
  // rows can recover the same pointer directly from that trace.
  if (stored !== undefined) {
    const values = strings(stored);
    if (!values) return [];
    return values.filter(url => verified.has(url));
  }
  return [...verified];
}

const receiptQuery = `SELECT
    m.id AS messageId,m.created_at AS messageCreatedAt,
    ${columns('message')},
    o.id AS outcomeId,
    ${columns('outcome')},
    ${columns('capture')}
    FROM (SELECT id,owner,data,created_at FROM records
      WHERE owner=? AND kind='message' AND json_extract(data,'$.role')='assistant'
        AND created_at>=?
        AND json_array_length(data,'$.sourceIds')=1 AND json_extract(data,'$.sourceIds[0]')=?
        AND json_array_length(data,'$.gmailMessageIds')=json_array_length(?)
        AND NOT EXISTS (SELECT 1 FROM json_each(?) current
          WHERE current.value NOT IN (SELECT prior.value FROM json_each(data,'$.gmailMessageIds') prior))
        AND NOT EXISTS (SELECT 1 FROM json_each(data,'$.gmailMessageIds') prior
          WHERE prior.type<>'text' OR prior.value NOT IN (SELECT current.value FROM json_each(?) current))
        AND ((json_array_length(data,'$.researchResourceUrls')>0
          AND NOT EXISTS (SELECT 1 FROM json_each(data,'$.researchResourceUrls') url WHERE url.type<>'text'))
          OR (json_type(data,'$.researchResourceUrls') IS NULL AND EXISTS (
            SELECT 1 FROM records candidate_outcome
            WHERE candidate_outcome.owner=records.owner AND candidate_outcome.kind='task-outcome'
              AND json_extract(candidate_outcome.data,'$.observableResult.messageId')=records.id
              AND json_extract(candidate_outcome.data,'$.result')='answered'
              AND EXISTS (SELECT 1 FROM json_each(candidate_outcome.data,'$.completion.checks') completion_check
                WHERE CASE WHEN completion_check.type='object' THEN
                  json_extract(completion_check.value,'$.id')='requested_configuration'
                  AND json_extract(completion_check.value,'$.status')='satisfied' END))))
      ORDER BY created_at DESC,id DESC LIMIT 8) m
    JOIN records conversation ON conversation.owner=m.owner AND conversation.kind='conversation'
      AND conversation.id=json_extract(m.data,'$.conversationId')
    JOIN records capture ON capture.owner=m.owner AND capture.kind='task-capture'
      AND capture.id=json_extract(m.data,'$.taskCaptureId')
    JOIN records o ON o.owner=m.owner AND o.kind='task-outcome'
      AND json_extract(o.data,'$.taskCaptureId')=capture.id
      AND json_extract(o.data,'$.observableResult.messageId')=m.id
    ORDER BY m.created_at DESC,m.id DESC`;

/**
 * Finds only fresh-read URL pointers. It intentionally projects no message or
 * email content, and it returns no old factual evidence for synthesis.
 */
export async function lookupResearchReceiptLinks(input: ResearchReceiptLookup): Promise<TrustedLinkSeed[]> {
  const now = input.now ?? Date.now();
  const messageIds = [...input.gmailMessageIds];
  if (!sameSet(messageIds, messageIds) || !messageIds.length) return [];
  const source = input.currentSources.find(candidate => candidate.id === input.gmailSourceId);
  if (!source || !sourceIsCurrent(source, now)) return [];

  const rows = (await input.database.prepare(receiptQuery).bind(input.owner, now - 24 * 60 * 60 * 1000,
      input.gmailSourceId, JSON.stringify(messageIds), JSON.stringify(messageIds), JSON.stringify(messageIds)).all<Row>()).results ?? [];

  for (const row of rows) {
    const message: Data = {
      id: row.messageId, taskCaptureId: row.messageTaskCaptureId,
      ...provenance(row, 'message'),
      gmailMessageIds: json(row.messageGmailMessageIds), researchResourceUrls: json(row.messageResearchResourceUrls),
      completion: json(row.messageCompletion),
    };
    const outcome: Data = {
      id: row.outcomeId, taskCaptureId: row.outcomeTaskCaptureId,
      result: row.outcomeResult, ...provenance(row, 'outcome'),
      completion: json(row.outcomeCompletion), observableResult: {messageId: row.outcomeObservableMessageId},
      exploration: {trace: json(row.outcomeTrace)},
    };
    const capture = provenance(row, 'capture');
    const gmailIds = strings(message.gmailMessageIds);
    if (!gmailIds || !sameSet(gmailIds, messageIds) || message.conversationId !== outcome.conversationId ||
      message.conversationId !== capture.conversationId || message.taskCaptureId !== outcome.taskCaptureId ||
      outcome.taskCaptureId !== row.messageTaskCaptureId || outcome.result !== 'answered' ||
      (outcome.observableResult as Data).messageId !== message.id || !requestedConfiguration(message.completion) ||
      !requestedConfiguration(outcome.completion) ||
      !gmailOnlyProvenance(message, source, now) || !gmailOnlyProvenance(outcome, source, now) ||
      !gmailOnlyProvenance(capture, source, now)) continue;
    const urls = receiptUrls(message, outcome);
    if (!urls.length) continue;
    // Reuse the product URL predicate and its bounded configuration-first sort.
    const seeds = selectPriorResearchLinks([{role: 'assistant', content: null, sourceIds: [source.id], gmailMessageIds: gmailIds, researchResourceUrls: urls}], messageIds.map(id => ({id: `gmail:${id}`, sourceId: source.id})));
    if (seeds.length) return seeds;
  }
  return [];
}
