"use client";

import { Component, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { ORON_AGENT_ID, type OronAgentStage, type OronAgentState, type OronForwardedProps } from "@/lib/oron/agent-ui-contract";
import { loadCopilotUi } from "./copilot-sdk";
import { OronRunError } from "./run-error";
import type { ChatResult, OronRuntime, OronRuntimeActivity, OronRuntimeInput, OronRuntimeRun } from "./agent-runtime";

type CopilotUi = typeof import("@copilotkit/react-core/v2");
type ControllerProps = { ui: CopilotUi; onRuntimeChange: (runtime: OronRuntime) => void };

const stageLabels: Record<OronAgentStage, string> = {
  validate: "Checking your request",
  gather_context: "Gathering authorised context",
  public_research: "Researching public sources",
  synthesize: "Preparing your answer",
  validate_and_persist: "Validating and saving your answer",
};

function readAgentState(value: unknown): OronAgentState | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<OronAgentState>;
  if (!candidate.run || typeof candidate.run !== "object") return null;
  return candidate as OronAgentState;
}

function activityFor(state: OronAgentState | null): OronRuntimeActivity[] {
  const run = state?.run;
  if (run?.status === "running" && run.queuePosition !== undefined) return [{ id: "queue", label: run.queuePosition > 0 ? `Queued behind ${run.queuePosition} earlier ${run.queuePosition === 1 ? "message" : "messages"}` : "Queued; starting shortly", status: "pending" }];
  const enteredStages = run?.stages || [];
  if (!run || !enteredStages.length) return [];
  const current = enteredStages.length - 1;
  return enteredStages.map((stage, index) => ({
    id: stage,
    label: stageLabels[stage],
    status: run.status === "succeeded" || index < current
      ? "complete"
      : run.status === "running"
        ? "pending"
        : "error",
  }));
}

function errorFor(state: OronAgentState | null) {
  if (!state || state.run.status === "running" || state.run.status === "succeeded") return undefined;
  if (state.run.errorCode === "cancelled") return "The agent run was cancelled.";
  if (state.run.errorCode === "attempt_pending") return "This request may still be completing. Check this conversation shortly.";
  if (state.run.errorCode === "attempt_unavailable") return "The saved result is no longer available. Send the message again.";
  if (state.run.errorCode === "attempt_failed") return "The earlier request did not complete. Send the message again.";
  if (state.run.errorCode === "attempt_queued") return "An earlier message in this conversation is still running. This message is queued.";
  if (state.run.errorCode === "privacy_changed") return "Private context changed after this message was written. Review it, then Retry.";
  if (state.run.errorCode === "attempt_unknown") return "Oron may have saved this answer, but it could not be confirmed. Check this conversation before sending again.";
  return "Oron could not complete that run.";
}

const RETAIN_ATTEMPT = new Set(["attempt_pending", "attempt_queued", "attempt_unknown"]);

function isConnectionInterruption(error: unknown) {
  if (!(error instanceof Error)) return false;
  return error.name === "AbortError" || /abort|network|fetch|connection|stream/i.test(error.message);
}

function newId() {
  return crypto.randomUUID();
}

function attemptKey(input: OronRuntimeInput, message: string) {
  return JSON.stringify({
    conversationId: input.conversationId,
    message,
    web: input.web,
    sourceIds: input.sourceIds,
  });
}

type MutableAgent = {
  threadId: string;
  setState: (state: Record<string, never>) => void;
  setMessages: (messages: Array<{ id: string; role: "user"; content: string }>) => void;
};

function prepareFreshRun(agent: MutableAgent, conversationId: string, message: string) {
  agent.threadId = conversationId;
  // This is transport state only. Clearing it prevents a completed run's
  // milestones or receipt appearing while the next run establishes itself.
  agent.setState({});
  agent.setMessages([{ id: newId(), role: "user", content: message }]);
}

function AgentRuntimeController({ ui, onRuntimeChange }: ControllerProps) {
  const { agent, isReady } = ui.useAgent({ agentId: ORON_AGENT_ID });
  const { copilotkit } = ui.useCopilotKit();
  const attempts = useRef(new Map<string, string>());
  const [runMeta, setRunMeta] = useState<OronRuntimeRun | undefined>();
  const state = readAgentState(agent.state);
  const activity = useMemo(() => activityFor(state), [state]);
  const stateError = errorFor(state);
  const currentRun = useMemo<OronRuntimeRun | undefined>(() => {
    if (!runMeta) return undefined;
    if (state?.run.id !== runMeta.id) return runMeta;
    return { ...runMeta, status: runMeta.status === "failed" && state.run.status === "running" ? "failed" : state.run.status, startedAt: state.run.startedAt,
      ...(state.run.finishedAt ? { finishedAt: state.run.finishedAt } : {}),
      ...(state.receipt?.messageId ? { messageId: state.receipt.messageId } : {}) };
  }, [runMeta, state]);

  const run = useCallback(async (input: OronRuntimeInput): Promise<ChatResult> => {
    const message = input.message.trim();
    if (!message) throw new Error("Write a message before running Oron.");
    if (!input.conversationId) throw new Error("Choose a conversation before running Oron.");
    if (!isReady) throw new Error("Oron's agent runtime is still connecting.");

    // The persisted conversation is authoritative. Start every transport run
    // with precisely one user message so no browser transcript can be replayed.
    prepareFreshRun(agent, input.conversationId, message);
    const runId = newId();
    setRunMeta({ id: runId, conversationId: input.conversationId, objective: message, status: "running", startedAt: Date.now() });
    const key = attemptKey(input, message);
    const attemptId = input.attemptId ?? attempts.current.get(key) ?? newId();
    attempts.current.set(key, attemptId);
    const forwardedProps: OronForwardedProps = {
      conversationId: input.conversationId,
      attemptId,
      ...(input.sourceIds !== undefined ? { sourceIds: input.sourceIds } : {}),
      ...(input.web ? { web: true } : {}),
      ...(input.retryFailed ? { retryFailed: true } : {}),
      ...(input.privacyRevision !== undefined ? { privacyRevision: input.privacyRevision } : {}),
    };

    try {
      await copilotkit.runAgent({ agent, runId, forwardedProps });
    } catch (error) {
      setRunMeta(current => current?.id === runId ? { ...current, status: "failed", finishedAt: Date.now() } : current);
      const failedState = readAgentState(agent.state);
      if (failedState?.run.id === runId && failedState.run.status === "failed") {
        if (!RETAIN_ATTEMPT.has(failedState.run.errorCode || "")) attempts.current.delete(key);
        throw new OronRunError(errorFor(failedState) || "Oron could not complete that run.", failedState.run.errorCode);
      }
      if (isConnectionInterruption(error)) {
        throw new OronRunError("Connection interrupted; check this conversation before retrying.", "connection_interrupted");
      }
      throw error;
    }
    const finalState = readAgentState(agent.state);
    const receipt = finalState?.receipt;
    if (finalState?.run.id === runId && finalState.run.status === "succeeded" && receipt && receipt.conversationId === input.conversationId) {
      attempts.current.delete(key);
      return {
        reply: receipt.reply,
        actionIds: receipt.actionIds,
        venueResearch: receipt.venueResearch,
        id: receipt.messageId,
        userId: receipt.userMessageId,
        conversation: receipt.conversation,
        createdAt: receipt.createdAt,
        ...(typeof receipt.privacyRevision === "number" ? { privacyRevision: receipt.privacyRevision } : {}),
      };
    }
    if (finalState?.run.id === runId && finalState.run.status === "failed") {
      if (!RETAIN_ATTEMPT.has(finalState.run.errorCode || "")) attempts.current.delete(key);
      throw new OronRunError(errorFor(finalState) || "Oron could not complete that run.", finalState.run.errorCode);
    }
    setRunMeta(current => current?.id === runId ? { ...current, status: "failed", finishedAt: Date.now() } : current);
    throw new OronRunError("Connection interrupted; check this conversation before retrying.", "connection_interrupted");
  }, [agent, copilotkit, isReady]);

  useEffect(() => {
    onRuntimeChange({
      ready: isReady,
      transport: "copilotkit",
      run,
      activity,
      currentRun,
      ...(stateError ? { error: stateError } : {}),
    });
  }, [activity, currentRun, isReady, onRuntimeChange, run, stateError]);

  return null;
}

type LoadedRuntimeProps = { onRuntimeChange: (runtime: OronRuntime) => void };

class RuntimeConnectionBoundary extends Component<LoadedRuntimeProps & { children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onRuntimeChange({
      ready: false,
      transport: "native",
      run: async () => { throw new Error("Oron's agent runtime could not be loaded."); },
      activity: [],
      error: "Oron's agent runtime could not be loaded.",
    });
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function createLoadedRuntime(ui: CopilotUi): ComponentType<LoadedRuntimeProps> {
  const Provider = ui.CopilotKitProvider;
  return function LoadedRuntime({ onRuntimeChange }) {
    return (
      <RuntimeConnectionBoundary onRuntimeChange={onRuntimeChange}>
        <Provider runtimeUrl="/api/copilotkit" agentId={ORON_AGENT_ID} enableInspector={false}>
          <AgentRuntimeController ui={ui} onRuntimeChange={onRuntimeChange} />
        </Provider>
      </RuntimeConnectionBoundary>
    );
  };
}

/** Loads the browser-only SDK beside, rather than around, the Oron workspace. */
export function OronAgentRuntimeLoader({ onRuntimeChange }: LoadedRuntimeProps) {
  const [LoadedRuntime, setLoadedRuntime] = useState<ComponentType<LoadedRuntimeProps> | null>(null);

  useEffect(() => {
    let active = true;
    void loadCopilotUi()
      .then(ui => {
        if (active) setLoadedRuntime(() => createLoadedRuntime(ui));
      })
      .catch(() => {
        if (active) onRuntimeChange({
          ready: false,
          transport: "native",
          run: async () => { throw new Error("Oron's agent runtime could not be loaded."); },
          activity: [],
          error: "Oron's agent runtime could not be loaded.",
        });
      });
    return () => { active = false; };
  }, [onRuntimeChange]);

  return LoadedRuntime ? <LoadedRuntime onRuntimeChange={onRuntimeChange} /> : null;
}
