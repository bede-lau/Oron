import type { State } from "./oron-shared";

export type PrivateRecordKind = "memory" | "wiki-page";
export type ForgottenReceipt = {
  records: { kind: string; id: string }[];
  messageIds: string[];
  conversationIds: string[];
};
export type PrivateContextForgotten = {
  generation: number;
  target: { kind: PrivateRecordKind; id: string };
  receipt: ForgottenReceipt | null;
};

let generation = 0;
const recentForgets: PrivateContextForgotten[] = [];

export function privateContextGeneration() {
  return generation;
}

export function privateContextEventsSince(previousGeneration: number) {
  if (recentForgets.length && previousGeneration < recentForgets[0].generation - 1) return null;
  return recentForgets.filter((event) => event.generation > previousGeneration);
}

function normalizeReceipt(value: unknown): ForgottenReceipt | null {
  if (!value || typeof value !== "object") return null;
  const receipt = (value as { forgotten?: unknown }).forgotten ?? value;
  if (!receipt || typeof receipt !== "object") return null;
  const candidate = receipt as Partial<ForgottenReceipt>;
  if (!Array.isArray(candidate.records) || !Array.isArray(candidate.messageIds) || !Array.isArray(candidate.conversationIds)) return null;
  const records = candidate.records.filter((item): item is { kind: string; id: string } => Boolean(item && typeof item.kind === "string" && typeof item.id === "string"));
  const messageIds = candidate.messageIds.filter((id): id is string => typeof id === "string");
  const conversationIds = candidate.conversationIds.filter((id): id is string => typeof id === "string");
  return { records, messageIds, conversationIds };
}

export function publishPrivateContextForgotten(kind: PrivateRecordKind, id: string, response?: unknown): PrivateContextForgotten {
  const detail = { generation: ++generation, target: { kind, id }, receipt: normalizeReceipt(response) } satisfies PrivateContextForgotten;
  recentForgets.push(detail);
  if (recentForgets.length > 128) recentForgets.splice(0, recentForgets.length - 128);
  window.dispatchEvent(new CustomEvent<PrivateContextForgotten>("oron:private-context-forgotten", { detail }));
  return detail;
}

export function forgottenRecordIds(detail: PrivateContextForgotten | null | undefined, kind: string): Set<string> {
  return new Set(detail?.receipt?.records.filter((record) => record.kind === kind).map((record) => record.id) || []);
}

export function pruneStateAfterForget(state: State, detail: PrivateContextForgotten): State {
  const receipt = detail.receipt;
  const deletedMemories = new Set([detail.target.kind === "memory" ? detail.target.id : "", ...forgottenRecordIds(detail, "memory")]);
  const deletedConversations = new Set(receipt?.conversationIds || []);
  const deletedMessages = new Set(receipt?.messageIds || []);
  if (!receipt) {
    return {
      ...state,
      memories: [],
      conversations: [],
      messages: [],
      activeConversationId: null,
      conversationCursor: null,
      olderCursor: null,
      drafts: [],
      followups: state.followups ? [] : state.followups,
      learning: state.learning ? { ...state.learning, outcomes: [], proposals: [] } : state.learning,
    };
  }

  const removedMessagesByConversation = new Map<string, number>();
  const messages = state.messages.filter((message) => {
    const removed = deletedConversations.has(message.conversationId || "") || deletedMessages.has(message.id);
    if (removed && message.conversationId) removedMessagesByConversation.set(message.conversationId, (removedMessagesByConversation.get(message.conversationId) || 0) + 1);
    return !removed;
  });
  const conversations = state.conversations
    .filter((conversation) => !deletedConversations.has(conversation.id))
    .map((conversation) => {
      const removedCount = removedMessagesByConversation.get(conversation.id) || 0;
      if (!removedCount) return conversation;
      return { ...conversation, preview: "", messageCount: Math.max(0, conversation.messageCount - removedCount) };
    });
  const activeRemoved = Boolean(state.activeConversationId && deletedConversations.has(state.activeConversationId));
  const outcomeIds = forgottenRecordIds(detail, "task-outcome");
  const proposalIds = forgottenRecordIds(detail, "memory-proposal");
  const draftIds = forgottenRecordIds(detail, "draft");
  const followupIds = forgottenRecordIds(detail, "followup");
  return {
    ...state,
    memories: state.memories.filter((memory) => !deletedMemories.has(memory.id)),
    conversations,
    messages,
    activeConversationId: activeRemoved ? null : state.activeConversationId,
    olderCursor: activeRemoved ? null : state.olderCursor,
    conversationCursor: state.conversationCursor,
    learning: state.learning ? {
      ...state.learning,
      outcomes: state.learning.outcomes.filter((outcome) => !outcomeIds.has(outcome.id)),
      proposals: state.learning.proposals.filter((proposal) => !proposalIds.has(proposal.id)),
    } : state.learning,
    drafts: state.drafts.filter((draft) => !draftIds.has(draft.id)),
    followups: state.followups?.filter((followup) => !followupIds.has(followup.id)),
  };
}

