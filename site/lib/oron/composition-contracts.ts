import type { CompositionIntent, CompositionLane } from './integration-admission';

/** Independent from WORKFLOW_LIMITS: composition is a parent orchestration budget. */
export const COMPOSITION_LIMITS = {
  maxChildren: 8,
  concurrency: 2,
  maxInvocations: 24,
  maxWriteOperations: 10,
  maxActionDrafts: 4,
  maxInboxDeliveries: 2,
  defaultDeadlineMs: 60_000,
  maxDeadlineMs: 120_000,
  maxScopeChars: 600,
} as const;

export type CompositionStatus = 'planned' | 'running' | 'awaiting_approval' | 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'stale' | 'paused_unknown';
export type CompositionChildStatus = 'queued' | 'running' | 'awaiting_approval' | 'succeeded' | 'partial' | 'failed' | 'cancelled' | 'stale' | 'paused_unknown';
export type CompositionOperation = 'calendar.read' | 'gmail.read' | 'drive.read' | 'notion.read' | 'github.read' | 'vault.read' | 'vault.export' | 'private.reads' | 'public.research' | 'browser.form.prepare' | 'action.email.draft' | 'action.calendar.draft' | 'action.task.draft' | 'action.notion.draft' | 'action.batch' | 'inbox.whatsapp.reply' | 'inbox.telegram_business.reply';
export type CompositionReceipt = { id: string; provider: string; status: 'verified' | 'pending_review'; url?: string };
export type CompositionEvidence = { id: string; title: string; url?: string; fieldPaths?: string[] };
export type CompositionPrivateSubstep = {
  id: string;
  lane: Extract<CompositionLane, 'calendar' | 'gmail' | 'drive' | 'notion' | 'github' | 'vault'>;
  scope: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'stale';
  /** A durable provider-attempt marker. A resumed parent never repeats a succeeded step. */
  invocations: number;
  evidence?: CompositionEvidence[];
  documents?: Array<{ id: string; sourceId: string | null; content: string; provider: string }>;
  sourceRevisions?: Array<{ id: string; revision: string | number }>;
  detail?: string;
};
export type CompositionChild = {
  id: string; owner: string; parentId: string; parentFence: number; operation: CompositionOperation; lane: CompositionLane;
  scope: string; scopeHash: string; deadlineAt: number; idempotencyKey: string; dependsOn: string[]; /** Explicit evidence providers this consumer requires; an empty list is intentionally evidence-independent. */ evidenceProviders?: string[]; status: CompositionChildStatus;
  /** Typed provider clauses retained for grouped private reads; never exposed by publicComposition. */ substeps?: CompositionPrivateSubstep[];
  invocations: number; /** Planned provider/action calls represented by this typed child. */ invocationCost: number; writeOperations: number; evidence: CompositionEvidence[]; /** source guard refs are durable and rechecked before any dependent draft/form proposal */ sourceRevisions: Array<{ id: string; revision: string | number }>; /** protected bodies stay in the durable child and are never returned by publicComposition */ documents?: Array<{ id: string; sourceId: string | null; content: string; provider: string }>; receiptRefs: string[]; /** Per-member durable receipt mapping for a grouped action child. */ actionReceipts?: Record<string, string>; actionFailures?:Record<string,string>; detail?: string;
  createdAt: number; updatedAt: number;
};
export type CompositionParent = {
  id: string; owner: string; conversationId: string; requestHash: string; request: string; intent: CompositionIntent; head: string | null; selectedSourceIds: string[] | null;
  privacyRevision: number; status: CompositionStatus; lease: { fence: number; until: number }; cancelled: boolean;
  budget: { reservedChildren: number; reservedInvocations: number; reservedWrites: number; invocations: number; writes: number };
  childIds: string[]; createdAt: number; updatedAt: number;
};

export type BrowserCompositionAdapter = {
  /** Prepare only; an owned submit must be a later, separately approved operation. */
  prepare(input: { owner: string; parentId: string; childId: string; scope: string; idempotencyKey: string; signal?: AbortSignal }): Promise<{ receipt: CompositionReceipt; evidence?: CompositionEvidence[] }>;
  resumeApproved?(input: { owner: string; parentId: string; childId: string; approvalId: string; signal?: AbortSignal }): Promise<{ receipt: CompositionReceipt; evidence?: CompositionEvidence[] }>;
};

export type CompositionLaneAdapter = (child: CompositionChild, signal?: AbortSignal) => Promise<{ evidence?: CompositionEvidence[]; documents?: NonNullable<CompositionChild['documents']>; sourceRevisions?: CompositionChild['sourceRevisions']; receipt?: CompositionReceipt; /** A typed grouped child may own several independently approved operations. */ receipts?: CompositionReceipt[]; actionReceipts?: Record<string, string>; actionFailures?:Record<string,string>;detail?:string;status?: 'awaiting_approval'|'partial'|'failed' }>;
export type CompositionAdapters = Partial<Record<CompositionLane, CompositionLaneAdapter>> & { browserForm?: BrowserCompositionAdapter; now?: () => number };
