// Stable contracts for the cloud computer executor. See docs/architecture.md.
// Adapters depend on this file; nothing here depends on an adapter, a provider SDK or the OpenAI wire format.

export type Point = { x: number; y: number };
/** The only inputs a driver can be asked for. There is deliberately no typing, key press, drag, shell, file, clipboard,
 *  address-bar or remote-desktop action: the executor is read-only and navigates only by verified links. */
export type ScopedAction =
  | { type: 'click'; x: number; y: number }
  | { type: 'move'; x: number; y: number }
  | { type: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { type: 'wait'; ms: number };

/** What is under a screen point, from live DOM hit testing inside the sandbox browser. */
export type HitTarget = { kind: 'link'; href: string } | { kind: 'control' } | { kind: 'other' };
/** Live page inspection. A driver without a guard cannot be used: the orchestrator fails closed. */
export interface PageGuard {
  /** The address the browser shows now. Throws when it cannot be read. */
  location(signal: AbortSignal): Promise<string>;
  hitTest(point: Point, signal: AbortSignal): Promise<HitTarget>;
}

/** What the orchestrator asks a provider for. It never carries a key, a cookie or owner data. */
export type SandboxSpec = { leaseId: string; ttlMs: number; screen: { width: number; height: number }; startUrl: string; /** The job may ask for an owner hand-off, so the adapter may prepare for one. */ handoff?: boolean };

export interface SandboxDriver {
  readonly externalId: string;
  screenshot(signal: AbortSignal): Promise<Uint8Array>;
  act(action: ScopedAction, signal: AbortSignal): Promise<void>;
  /** Required in practice: without it no action is ever sent. Optional in the type so that absence is a checked state. */
  readonly guard?: PageGuard;
  /** Optional capability: an owner sign-in hand-off. Absent means the provider cannot do one and the job stops at sign-in as before. */
  readonly handoff?: HumanHandoff;
}

export type ListedSandbox = { externalId: string; leaseId: string | null; startedAt: number | null };

export interface SandboxProvider {
  readonly id: string;
  create(spec: SandboxSpec, signal: AbortSignal): Promise<SandboxDriver>;
  /** Idempotent: succeeds when the sandbox is already gone. */
  destroy(externalId: string, signal: AbortSignal): Promise<void>;
  /** Sandboxes carrying Oron's metadata, for reconciliation after a crash. */
  list(signal: AbortSignal): Promise<ListedSandbox[]>;
  /** Optional: independent provider evidence that the sandbox no longer exists. */
  verifyDestroyed?(externalId: string, signal: AbortSignal): Promise<boolean>;
}

/** Thrown by create() when a sandbox may exist although creation failed, so the orchestrator can destroy it. */
export class SandboxCreateError extends Error {
  readonly externalId: string | null;
  constructor(message: string, externalId: string | null = null, options?: ErrorOptions) { super(message, options); this.name = 'SandboxCreateError'; this.externalId = externalId; }
}

export type JobStatus = 'queued' | 'running' | 'awaiting_owner' | 'done' | 'blocked' | 'failed' | 'cancelled' | 'timed_out';
export const TERMINAL: readonly JobStatus[] = ['done', 'blocked', 'failed', 'cancelled', 'timed_out'];
export type Blocker = 'login' | 'challenge' | 'payment' | 'off_scope' | 'safety_check' | 'policy' | null;
export type Lead = { title: string; price: string; url: string; allowed: boolean; observed: boolean };
export type JobInput = { instruction: string; startUrl: string; allowedHosts: string[]; kind: 'general' | 'shopping_discovery'; /** Present and true only when the owner asked for a sign-in hand-off. */ handoff?: true };
export type JobResult = { summary: string; blocker: Blocker; leads: Lead[]; observations: string[]; /** What the provider read after the owner handed the sandbox back. Unverified until Shopping reads it. */ projection?: Projection | null };
export type JobUsage = { outerTurns: number; computerTurns: number; actions: number; screenshotBytes: number; toolErrors: number };
export type ComputerJob = {
  id: string; owner: string; key: string; provider: string; input: JobInput; status: JobStatus;
  createdAt: number; startedAt: number | null; finishedAt: number | null; cancelRequested: boolean;
  result: JobResult | null; error: string | null; usage: JobUsage; leaseId: string | null; handoff?: HandoffState;
};
/** `control` becomes `human` when the owner hand-off starts and never returns to `model` in that job. */
export type LeaseStatus = 'creating' | 'active' | 'released' | 'failed' | 'cleanup_failed';
export type ComputerLease = {
  id: string; jobId: string; owner: string; provider: string; externalId: string | null; status: LeaseStatus; control: 'model' | 'human';
  createdAt: number; expiresAt: number; releasedAt: number | null; cleanupError: string | null; cleanupAttempts: number;
  /** True when the provider independently confirmed the sandbox is gone; false when it is still there; absent when the provider cannot say. */
  destroyVerified?: boolean;
};

export interface JobStore {
  getJob(id: string): Promise<ComputerJob | null>;
  putJob(job: ComputerJob): Promise<void>;
  findJobByKey(owner: string, key: string): Promise<ComputerJob | null>;
  listJobs(owner: string, limit: number): Promise<ComputerJob[]>;
  /** Jobs that are queued or running, optionally for one owner. */
  activeJobs(owner?: string): Promise<ComputerJob[]>;
  /** Atomic: false when a lease with this id already exists. */
  insertLease(lease: ComputerLease): Promise<boolean>;
  getLease(id: string): Promise<ComputerLease | null>;
  putLease(lease: ComputerLease): Promise<void>;
  /** Leases that are not `released`. */
  openLeases(): Promise<ComputerLease[]>;
}

export type Limits = {
  maxConcurrentPerOwner: number; maxConcurrent: number; runtimeMs: number; teardownMs: number;
  outerTurns: number; computerTurns: number; actions: number; actionsPerBatch: number; requestBytes: number; responseBytes: number;
  screenshotBytes: number; screenshotBytesTotal: number; instructionChars: number; toolErrors: number; modelTimeoutMs: number;
};
export const DEFAULT_LIMITS: Limits = {
  maxConcurrentPerOwner: 1, maxConcurrent: 2, runtimeMs: 5 * 60_000, teardownMs: 20_000,
  outerTurns: 8, computerTurns: 40, actions: 120, actionsPerBatch: 8, requestBytes: 3_500_000, responseBytes: 400_000,
  screenshotBytes: 2_000_000, screenshotBytesTotal: 40_000_000, instructionChars: 1_000, toolErrors: 3, modelTimeoutMs: 60_000,
};
export const SCREEN = { width: 1024, height: 768 } as const;

export class ComputerError extends Error {
  readonly status: number; readonly code: string;
  constructor(status: number, message: string, code = 'computer_error') { super(message); this.name = 'ComputerError'; this.status = status; this.code = code; }
}
export const leaseIdFor = (jobId: string) => `lease_${jobId}`;

// ---- Owner sign-in hand-off (optional capability). See docs/design.md. ----
export type HandoffWindow = 'sign_in' | 'checkout';
/** Where the owner reaches the sandbox. Returned once to the authenticated owner; never stored, logged or sent to a model. */
export type HandoffExposure = { url: string; expiresAt: number };
/** The only thing read from a sandbox after a person has used it: short text fields from the product page. No screenshot,
 *  cookie, storage value, account detail or address. */
export type Projection = {
  url: string; title: string; variant: { name: string; value: string }[]; priceText: string; listPriceText: string; stockText: string; deliveryText: string;
  /** Only when the page shows them without personal information. */
  basketTotalText: string; minimumText: string;
};
export interface HumanHandoff {
  /** Starts a private window for the owner: widens the network to what the window needs and starts the provider's stream. */
  open(window: HandoffWindow, ttlMs: number, signal: AbortSignal): Promise<HandoffExposure>;
  /** Ends the window: stream off, read-only network rules restored and verified. Throws when that cannot be proven. */
  close(signal: AbortSignal): Promise<void>;
  /** Raw projection; the hand-off policy validates it. */
  project(signal: AbortSignal): Promise<unknown>;
}
export type HandoffPhase = 'waiting' | 'sign_in' | 'resumed' | 'checkout' | 'released' | 'expired' | 'failed';
export type HandoffState = { phase: HandoffPhase; deadline: number; windowExpiresAt: number | null; opens: number; checkoutUsed: boolean; note: string };
export type HandoffLimits = { /** Hard limit for the whole hand-off. */ totalMs: number; /** How long the sandbox waits for the owner between steps. */ waitMs: number; signInMs: number; checkoutMs: number };
export const DEFAULT_HANDOFF: HandoffLimits = { totalMs: 25 * 60_000, waitMs: 5 * 60_000, signInMs: 10 * 60_000, checkoutMs: 10 * 60_000 };
/** One provider step of a hand-off (open, close, read) is abandoned by the service after this long. */
export const HANDOFF_STEP_MS = 60_000;
export type HandoffMark = 'open' | 'resume' | 'checkout' | 'release';
/** Provider steps a mark may wait for. Release may queue behind a resume in flight (two steps) before its own close. */
const HANDOFF_MARK_STEPS: Record<HandoffMark, number> = { open: 1, resume: 2, checkout: 1, release: 3 };
/** How long the Site waits for a hand-off mark: longer than the service can take, so a slow success is never dropped. */
export const handoffCallMs = (mark: HandoffMark) => HANDOFF_MARK_STEPS[mark] * HANDOFF_STEP_MS + 10_000;
