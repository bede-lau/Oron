import type { AssistantReply } from './format';
import type { Conversation } from './conversations';

/** The only agent exposed to the browser through the AG-UI transport. */
export const ORON_AGENT_ID = 'oron';

/**
 * These are execution milestones, not model thoughts, tool calls, or a
 * percentage estimate. A stage is emitted only beside the work it describes.
 */
export type OronAgentStage =
  | 'validate'
  | 'gather_context'
  | 'public_research'
  | 'synthesize'
  | 'validate_and_persist';

export type OronAgentRun = {
  id: string;
  conversationId: string;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  stage?: OronAgentStage;
  /** Only milestones actually entered for this run, in execution order. */
  stages: OronAgentStage[];
  startedAt: number;
  finishedAt?: number;
  errorCode?: string;
  /** Present only while this durably admitted turn waits for earlier turns in its conversation. */
  queuePosition?: number;
};

/** Safe final receipt. It is built only after Oron's normal persistence gate. */
export type OronAgentReceipt = {
  venueResearch?: import('./venue-receipt').VenueResearchReceipt;
  actionIds?: string[];
  messageId: string;
  userMessageId: string;
  conversationId: string;
  createdAt: number;
  reply: AssistantReply;
  /** The conversation and preview verified for this committed receipt. */
  conversation: Conversation;
  /** Durable privacy revision read in the same consistent snapshot that validated this receipt. */
  privacyRevision?: number;
};

export type OronAgentState = {
  run: OronAgentRun;
  receipt?: OronAgentReceipt;
};

export type OronForwardedProps = {
  /** Oron's own persisted conversation ID; never an arbitrary AG-UI thread. */
  conversationId: string;
  /**
   * A browser-generated key for one send attempt. It survives an uncertain
   * transport retry, but a deliberately new send receives a new key.
   */
  attemptId: string;
  /** The app's existing strict source-selection switch. */
  sourceIds?: string[];
  /** A request for public research; ignored for an explicit source selection. */
  web?: boolean;
  /** Owner-pressed Retry of this same key after a definite failure (never a transport replay). */
  retryFailed?: boolean;
  /** Owner privacy revision this message was composed at; stale revisions are refused. */
  privacyRevision?: number;
};

export function isOronAgentStage(value: unknown): value is OronAgentStage {
  return typeof value === 'string' && [
    'validate', 'gather_context', 'public_research', 'synthesize', 'validate_and_persist',
  ].includes(value);
}
