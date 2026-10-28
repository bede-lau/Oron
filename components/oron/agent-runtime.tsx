"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import type { ChatAttachment } from "@/lib/oron/attachment-types";
import type { Conversation } from "@/lib/oron/conversations";
import type { AssistantReply } from "@/lib/oron/format";
import { OronAgentRuntimeLoader } from "./agent-runtime-loader";

export type ChatResult = {
  venueResearch?: import('@/lib/oron/venue-receipt').VenueResearchReceipt;
  actionIds?: string[];
  reply: AssistantReply;
  id: string;
  userId: string;
  conversation: Conversation;
  createdAt: number;
  attachments?: ChatAttachment[];
  /** Privacy revision bound to the validated saved receipt (post-arrival checks compare against it). */
  privacyRevision?: number;
};

export type OronRuntimeInput = {
  message: string;
  conversationId: string;
  web: boolean;
  sourceIds?: string[];
  /** A durable request key kept across transport retries of this one message. */
  attemptId?: string;
  /** Owner-pressed Retry of the same key after a definite failure. */
  retryFailed?: boolean;
  /** Server privacy revision the message was accepted at. */
  privacyRevision?: number;
};
export { OronRunError } from "./run-error";

export type OronRuntimeActivity = {
  id: string;
  label: string;
  status: "pending" | "complete" | "error";
};

export type OronRuntimeRun = {
  id: string;
  conversationId: string;
  objective: string;
  status: "running" | "succeeded" | "failed" | "cancelled";
  startedAt: number;
  finishedAt?: number;
  messageId?: string;
};

export type OronWorkspaceRequest = OronRuntimeRun & { transport: "native" | "agent" };

export type OronRuntime = {
  ready: boolean;
  transport: "copilotkit" | "native";
  run: (input: OronRuntimeInput) => Promise<ChatResult>;
  activity: OronRuntimeActivity[];
  currentRun?: OronRuntimeRun;
  error?: string;
};

const unavailable = async (): Promise<ChatResult> => {
  throw new Error("Oron's agent runtime is still connecting.");
};

export const nativeOronRuntime: OronRuntime = {
  ready: false,
  transport: "native",
  run: unavailable,
  activity: [],
};

const OronRuntimeContext = createContext<OronRuntime>(nativeOronRuntime);

/**
 * The workspace is deliberately outside the dynamically loaded SDK provider.
 * Loading (or failing to load) the browser-only CopilotKit chunk therefore
 * cannot remount the composer, its draft, or workspace settings.
 */
export function OronRuntimeProvider({ children }: { children: ReactNode }) {
  const [runtime, setRuntime] = useState<OronRuntime>(nativeOronRuntime);
  const updateRuntime = useCallback((next: OronRuntime) => {
    setRuntime(current => current === next ? current : next);
  }, []);
  const context = useMemo(() => runtime, [runtime]);

  return (
    <OronRuntimeContext.Provider value={context}>
      {children}
      <OronAgentRuntimeLoader onRuntimeChange={updateRuntime} />
    </OronRuntimeContext.Provider>
  );
}

export function useOronRuntime() {
  return useContext(OronRuntimeContext);
}
