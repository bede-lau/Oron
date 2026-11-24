"use client";
import { Form } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import { Archive, BookOpen, Database, FilePenLine, Inbox, Plus, Trash2, X } from "lucide-react";
import { FormEvent, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Wiki from "./oron-wiki";
import MemoryProposals from "./oron-memory-proposals";
import { PageIllustration, useConfirm } from "./oron-ui";
import { type StateUpdater, type Navigate, type Memory as MemoryRecord, type MemoryLearnRun, type MemoryLearningStatus, type State, request, Spinner, Empty } from "./oron-shared";
import { forgottenRecordIds, privateContextGeneration, publishPrivateContextForgotten, pruneStateAfterForget, type PrivateContextForgotten } from "./oron-private-context";
import { isSourceEligible } from "@/lib/oron/knowledge";
import MemoryKnowledge from "./oron-memory-knowledge";
import "./oron-memory-knowledge.css";
import AutoMemoryControls, { MemoryEvidenceDetails } from "./oron-auto-memory";

type CorrectionAnchor = { outcomeId?: string; messageId?: string };
type MemoryMutation = <T,>(action: () => Promise<T>) => Promise<T | undefined>;

const RubberSegment = lazy(() => import("@/components/react-bits/RubberSegment"));

export default function Memory({
  state,
  onState,
  onError,
  onNotice,
  onNavigate,
  wikiOpenRequest,
}: {
  state: State;
  wikiOpenRequest: number;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
  onNavigate: Navigate;
}) {
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<"overview" | "profile" | "wiki" | "proposals">("overview");
  const [pendingProposalCount, setPendingProposalCount] = useState(0);
  const [correctionAnchor, setCorrectionAnchor] = useState<CorrectionAnchor | null>(null);
  const [wikiContextRevision, setWikiContextRevision] = useState(0);
  const [memoryMutationBusy, setMemoryMutationBusy] = useState(false);
  const [learningStatus, setLearningStatus] = useState<MemoryLearningStatus | null>(null);
  const [learningEpoch, setLearningEpoch] = useState(0);
  const [memoryRefreshRetry, setMemoryRefreshRetry] = useState(0);
  const [learningLoading, setLearningLoading] = useState(true);
  const [learningBusy, setLearningBusy] = useState(false);
  const [learningAction, setLearningAction] = useState<"settings" | "learn" | null>(null);
  const [learningError, setLearningError] = useState<string | null>(null);
  const [learningMessage, setLearningMessage] = useState<string | null>(null);
  const [resolvingConflictId, setResolvingConflictId] = useState<string | null>(null);
  const [resolvingDecision, setResolvingDecision] = useState<"keep" | "accept" | null>(null);
  const memoryMutationRef = useRef(false);
  const learningEpochRef = useRef(0);
  const learningStatusRef = useRef<MemoryLearningStatus | null>(null);
  const pollInFlightRef = useRef(false);
  const learningMountedRef = useRef(true);
  const memoryRefreshPendingRef = useRef(false);
  const memoryRefreshRetryRef = useRef(false);
  const memoryRefreshTargetRef = useRef<{ generation: number; epoch: number } | null>(null);
  const editorRef = useRef({ adding, editingId, title, content });
  useLayoutEffect(() => { editorRef.current = { adding, editingId, title, content }; }, [adding, editingId, title, content]);
  const activeConversationId = useRef(state.activeConversationId);
  useEffect(() => { activeConversationId.current = state.activeConversationId; }, [state.activeConversationId]);
  useEffect(() => {
    learningMountedRef.current = true;
    return () => { learningMountedRef.current = false; };
  }, []);

  const withMemoryMutation = useCallback<MemoryMutation>(async <T,>(action: () => Promise<T>) => {
    if (memoryMutationRef.current) {
      if (memoryRefreshPendingRef.current) memoryRefreshRetryRef.current = true;
      return undefined;
    }
    memoryMutationRef.current = true;
    setMemoryMutationBusy(true);
    try {
      return await action();
    } finally {
      memoryMutationRef.current = false;
      setMemoryMutationBusy(false);
      if (memoryRefreshRetryRef.current && memoryRefreshPendingRef.current) {
        memoryRefreshRetryRef.current = false;
        window.setTimeout(() => setMemoryRefreshRetry((revision) => revision + 1), 0);
      }
    }
  }, []);

  const advanceLearningEpoch = useCallback(() => {
    const epoch = learningEpochRef.current + 1;
    learningEpochRef.current = epoch;
    setLearningEpoch(epoch);
    return epoch;
  }, []);

  const publishLearningStatus = useCallback((status: MemoryLearningStatus) => {
    learningStatusRef.current = status;
    setLearningStatus(status);
  }, []);

  const refreshMemoriesOnly = useCallback(async (generationAtStart: number, epochAtStart: number) => {
    const refreshed = await request<State>("/api/state");
    if (privateContextGeneration() !== generationAtStart || learningEpochRef.current !== epochAtStart) return false;
    onState((current) => {
      if (privateContextGeneration() !== generationAtStart || learningEpochRef.current !== epochAtStart) return current;
      return { ...current, memories: refreshed.memories };
    });
    return true;
  }, [onState]);

  const requestMemoryRefresh = useCallback(async (generation: number, epoch: number) => {
    memoryRefreshPendingRef.current = true;
    memoryRefreshTargetRef.current = { generation, epoch };
    const result = await withMemoryMutation(async () => {
      if (privateContextGeneration() !== generation || learningEpochRef.current !== epoch) {
        memoryRefreshPendingRef.current = false;
        return false;
      }
      try {
        const applied = await refreshMemoriesOnly(generation, epoch);
        if (applied) memoryRefreshPendingRef.current = false;
        return applied;
      } catch {
        if (privateContextGeneration() === generation && learningEpochRef.current === epoch) {
          setLearningError("Learned memories could not be refreshed. Reload the page to reconcile them.");
        }
        memoryRefreshPendingRef.current = false;
        return false;
      }
    });
    if (result === undefined && memoryRefreshPendingRef.current) memoryRefreshRetryRef.current = true;
  }, [refreshMemoriesOnly, withMemoryMutation]);

  useEffect(() => {
    let active = true;
    const epochAtStart = learningEpochRef.current;
    const generationAtStart = privateContextGeneration();
    void request<MemoryLearningStatus>("/api/memory/learning")
      .then((status) => {
        if (active && epochAtStart === learningEpochRef.current && generationAtStart === privateContextGeneration()) publishLearningStatus(status);
      })
      .catch((error) => {
        if (active && epochAtStart === learningEpochRef.current && generationAtStart === privateContextGeneration()) setLearningError(error instanceof Error ? error.message : "Automatic memory settings could not be loaded.");
      })
      .finally(() => {
        if (active) setLearningLoading(false);
      });
    return () => { active = false; };
  }, [publishLearningStatus]);

  useEffect(() => {
    const queueHasWork = Boolean(learningStatus?.queue.queued || learningStatus?.queue.running);
    if (view !== "profile" || !learningStatus?.enabled || learningBusy) return;
    let active = true;
    const poll = async () => {
      if (!active || document.visibilityState === "hidden" || pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      const epochAtStart = learningEpochRef.current;
      const generationAtStart = privateContextGeneration();
      try {
        const status = await request<MemoryLearningStatus>("/api/memory/learning");
        if (!active || epochAtStart !== learningEpochRef.current || generationAtStart !== privateContextGeneration()) return;
        const previous = learningStatusRef.current;
        const learnedMemoryDataChanged = Boolean(previous && (
          status.counts.active !== previous.counts.active ||
          status.queue.done !== previous.queue.done ||
          status.lastRunAt !== previous.lastRunAt ||
          (previous.queue.queued + previous.queue.running > 0 && status.queue.queued + status.queue.running === 0)
        ));
        publishLearningStatus(status);
        setLearningError(null);
        if (learnedMemoryDataChanged) {
          if (previous && status.counts.active !== previous.counts.active) setLearningMessage("Learned personal memories updated.");
          else setLearningMessage("Automatic learning progress updated.");
          void requestMemoryRefresh(generationAtStart, epochAtStart);
        }
      } catch {
        /* Keep the last known progress visible and retry on the next interval. */
      } finally {
        pollInFlightRef.current = false;
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), queueHasWork ? 4000 : 15000);
    const onVisible = () => { if (document.visibilityState === "visible") void poll(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [view, learningStatus?.enabled, learningStatus?.queue.queued, learningStatus?.queue.running, learningBusy, learningEpoch, requestMemoryRefresh]);

  useEffect(() => {
    if (!memoryRefreshPendingRef.current) return;
    const target = memoryRefreshTargetRef.current;
    if (!target) return;
    void requestMemoryRefresh(target.generation, target.epoch);
  }, [memoryRefreshRetry, requestMemoryRefresh]);

  const toggleAutomaticMemory = (enabled: boolean) => {
    const epochAtStart = advanceLearningEpoch();
    memoryRefreshPendingRef.current = false;
    memoryRefreshRetryRef.current = false;
    setLearningError(null);
    setLearningMessage(null);
    void withMemoryMutation(async () => {
      setLearningBusy(true);
      setLearningAction("settings");
      try {
        const status = await request<MemoryLearningStatus>("/api/memory/learning", {
          method: "POST",
          body: JSON.stringify({ enabled }),
        });
        if (epochAtStart !== learningEpochRef.current) return;
        publishLearningStatus(status);
        setLearningMessage(enabled ? "Automatic memory is on." : "Automatic memory is off.");
      } catch (error) {
        if (epochAtStart === learningEpochRef.current) setLearningError(error instanceof Error ? error.message : "Automatic memory could not be updated.");
      } finally {
        setLearningBusy(false);
        setLearningAction(null);
      }
    });
  };

  const learnNow = () => {
    if (!learningStatus?.enabled) return;
    const epochAtStart = advanceLearningEpoch();
    memoryRefreshPendingRef.current = false;
    memoryRefreshRetryRef.current = false;
    setLearningError(null);
    setLearningMessage(null);
    void withMemoryMutation(async () => {
      setLearningBusy(true);
      setLearningAction("learn");
      const generationAtStart = privateContextGeneration();
      try {
        const result = await request<MemoryLearnRun>("/api/memory/learn", {
          method: "POST",
          body: JSON.stringify({ limit: 8 }),
        });
        if (epochAtStart !== learningEpochRef.current || generationAtStart !== privateContextGeneration()) return;
        publishLearningStatus(result.status);
        const progress = [result.saved > 0 ? `${result.saved} saved` : "", result.updated > 0 ? `${result.updated} updated` : "", result.conflicts > 0 ? `${result.conflicts} pending review` : ""].filter(Boolean).join(" · ");
        setLearningMessage(`${progress || (result.status.queue.failed > 0 ? "Some items could not be processed. Try Learn now again later." : "No new personal facts in this batch.")}${result.hasMore ? " More items remain; select Learn now to continue." : ""}`);
        if (result.saved > 0 || result.updated > 0) await refreshMemoriesOnly(generationAtStart, epochAtStart);
      } catch (error) {
        if (epochAtStart === learningEpochRef.current && generationAtStart === privateContextGeneration()) setLearningError(error instanceof Error ? error.message : "Oron could not learn from connected sources.");
      } finally {
        setLearningBusy(false);
        setLearningAction(null);
      }
    });
  };

  const resolveMemoryConflict = (id: string, decision: "keep" | "accept") => {
    const epochAtStart = advanceLearningEpoch();
    memoryRefreshPendingRef.current = false;
    memoryRefreshRetryRef.current = false;
    setLearningError(null);
    setLearningMessage(null);
    void withMemoryMutation(async () => {
      setResolvingConflictId(id);
      setResolvingDecision(decision);
      const generationAtStart = privateContextGeneration();
      try {
        const status = await request<MemoryLearningStatus>(`/api/memory/conflicts/${encodeURIComponent(id)}/resolve`, {
          method: "POST",
          body: JSON.stringify({ decision }),
        });
        if (epochAtStart !== learningEpochRef.current || generationAtStart !== privateContextGeneration()) return;
        publishLearningStatus(status);
        setLearningMessage(decision === "keep" ? "Current memory kept." : "Suggested update accepted.");
        await refreshMemoriesOnly(generationAtStart, epochAtStart);
      } catch (error) {
        if (epochAtStart === learningEpochRef.current && generationAtStart === privateContextGeneration()) setLearningError(error instanceof Error ? error.message : "The suggested memory change could not be resolved.");
      } finally {
        setResolvingConflictId(null);
        setResolvingDecision(null);
      }
    });
  };

  const remainingLearningItems = learningStatus?.backfill.remaining || 0;
  const failedLearningItems = learningStatus?.queue.failed || 0;
  const learningProgress = `${remainingLearningItems > 0 ? ` ${remainingLearningItems} items remaining.` : ""}${failedLearningItems > 0 ? ` ${failedLearningItems} items need a retry.` : ""}`;
  const automaticMemoryMessage = learningAction
    ? learningAction === "learn" ? "Learning from your sources…" : "Saving automatic memory settings…"
    : learningMessage
    ? `${learningMessage}${learningProgress}`
    : learningStatus
      ? `${learningStatus.enabled ? "Automatic memory is on." : "Automatic memory is off."}${learningProgress}`
      : null;

  const [handledWikiOpenRequest, setHandledWikiOpenRequest] = useState(0);
  if (wikiOpenRequest !== handledWikiOpenRequest) {
    setHandledWikiOpenRequest(wikiOpenRequest);
    if (wikiOpenRequest) {
      setView("wiki");
      setWikiContextRevision(revision => revision + 1);
    }
  }

  useEffect(() => {
    const onCorrection = (event: Event) => {
      const anchor = (event as CustomEvent<CorrectionAnchor>).detail;
      if (!anchor || (!anchor.outcomeId && !anchor.messageId)) return;
      setCorrectionAnchor(anchor);
      setView("proposals");
    };
    window.addEventListener("oron:memory-correction", onCorrection);
    const onPrivateContextForgotten = (event: Event) => {
      const detail = (event as CustomEvent<PrivateContextForgotten>).detail;
      if (!detail) return;
      const epochAtStart = learningEpochRef.current + 1;
      learningEpochRef.current = epochAtStart;
      setLearningEpoch(epochAtStart);
      memoryRefreshPendingRef.current = false;
      memoryRefreshRetryRef.current = false;
      const forgottenMemories = forgottenRecordIds(detail, "memory");
      if (detail.target.kind === "memory") forgottenMemories.add(detail.target.id);
      const currentStatus = learningStatusRef.current;
      if (currentStatus) {
        const nextStatus = {
          ...currentStatus,
          conflicts: detail.receipt
            ? currentStatus.conflicts.filter((conflict) => !forgottenMemories.has(conflict.memoryId))
            : [],
        };
        learningStatusRef.current = nextStatus;
        setLearningStatus(nextStatus);
      }
      const generationAtStart = privateContextGeneration();
      void request<MemoryLearningStatus>("/api/memory/learning")
        .then((status) => {
          if (learningMountedRef.current && epochAtStart === learningEpochRef.current && generationAtStart === privateContextGeneration()) publishLearningStatus(status);
        })
        .catch((error) => {
          if (learningMountedRef.current && epochAtStart === learningEpochRef.current && generationAtStart === privateContextGeneration()) {
            setLearningError(error instanceof Error ? error.message : "Automatic memory status could not be refreshed.");
          }
        });
      const outcomes = forgottenRecordIds(detail, "task-outcome");
      setCorrectionAnchor((current) => !detail.receipt || Boolean(current && (outcomes.has(current.outcomeId || "") || detail.receipt.messageIds.includes(current.messageId || ""))) ? null : current);
    };
    window.addEventListener("oron:private-context-forgotten", onPrivateContextForgotten);
    let storageDispatch: number | undefined;
    try {
      const stored = window.sessionStorage.getItem("oron:memory-correction");
      if (stored) {
        const anchor = JSON.parse(stored) as CorrectionAnchor;
        if (anchor.outcomeId || anchor.messageId) {
          storageDispatch = window.setTimeout(() => window.dispatchEvent(new CustomEvent("oron:memory-correction", { detail: anchor })), 0);
        }
        window.sessionStorage.removeItem("oron:memory-correction");
      }
    } catch {
      try { window.sessionStorage.removeItem("oron:memory-correction"); } catch { /* Storage can be unavailable in private contexts. */ }
    }
    return () => {
      window.removeEventListener("oron:memory-correction", onCorrection);
      window.removeEventListener("oron:private-context-forgotten", onPrivateContextForgotten);
      if (storageDispatch !== undefined) window.clearTimeout(storageDispatch);
    };
  }, [publishLearningStatus]);

  const openNew = () => {
    setEditingId(undefined);
    setTitle("");
    setContent("");
    setAdding(true);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !content.trim()) return;
    const submitted = { adding, editingId, title, content };
    await withMemoryMutation(async () => {
      setSaving(true);
      try {
        const memory = await request<MemoryRecord>("/api/memory", {
          method: "POST",
          body: JSON.stringify({ id: editingId, title, content }),
        });
        onState((current) => ({
          ...current,
          memories: [memory, ...current.memories.filter((m) => m.id !== memory.id)],
        }));
        const currentEditor = editorRef.current;
        if (currentEditor.adding === submitted.adding && currentEditor.editingId === submitted.editingId && currentEditor.title === submitted.title && currentEditor.content === submitted.content) {
          setTitle("");
          setContent("");
          setAdding(false);
          setEditingId(undefined);
        }
        onNotice("Memory saved.");
      } catch (e) {
        onError(e instanceof Error ? e.message : "Memory could not be saved.");
      } finally {
        setSaving(false);
      }
    });
  };
  const removePrivateContext = async (kind: "memory" | "wiki-page", id: string, label: string) => {
    const removed = await withMemoryMutation(async () => {
      const itemName = kind === "memory" ? "memory" : "compiled note";
      if (!(await confirm(`Remove “${label}” from Oron's ${itemName}?`))) return false;
      let forgottenDetail: PrivateContextForgotten | null = null;
      try {
        const response = await request<{ forgotten?: unknown }>(`/api/${kind === "memory" ? "memory" : "wiki"}/${encodeURIComponent(id)}`, { method: "DELETE" });
        forgottenDetail = publishPrivateContextForgotten(kind, id, response);
        onState((current) => pruneStateAfterForget(current, forgottenDetail!));
        if (kind === "memory") setWikiContextRevision((revision) => revision + 1);
        const currentEditor = editorRef.current;
        const removedMemoryIds = forgottenRecordIds(forgottenDetail, "memory");
        if (kind === "memory" && (!forgottenDetail.receipt || currentEditor.editingId === id || removedMemoryIds.has(currentEditor.editingId || ""))) {
          setEditingId(undefined);
          setAdding(false);
          setTitle("");
          setContent("");
        }
      } catch (e) {
        onError(e instanceof Error ? e.message : `${kind === "memory" ? "Memory" : "Note"} could not be removed.`);
        return false;
      }
      const forgottenGeneration = privateContextGeneration();

      try {
        const selectedConversationId = activeConversationId.current;
        const snapshotMessageIds = new Set(
          state.activeConversationId === selectedConversationId
            ? state.messages.filter((message) => message.conversationId === selectedConversationId).map((message) => message.id)
            : [],
        );
        const [refreshed, thread] = await Promise.all([
          request<State>("/api/state"),
          selectedConversationId
            ? request<{ conversation: State["conversations"][number]; messages: State["messages"]; olderCursor: string | null }>(`/api/conversations/${encodeURIComponent(selectedConversationId)}`)
            : Promise.resolve(null),
        ]);
        if (privateContextGeneration() !== forgottenGeneration) return true;
        const prunedRefreshed = pruneStateAfterForget(refreshed, forgottenDetail!);
        const currentEditor = editorRef.current;
        if (currentEditor.adding && currentEditor.editingId && !prunedRefreshed.memories.some((memory) => memory.id === currentEditor.editingId)) {
          setEditingId(undefined);
          setAdding(false);
          setTitle("");
          setContent("");
        }
        onState((current) => {
          const safeCurrent = pruneStateAfterForget(current, forgottenDetail!);
          const selectionChanged = safeCurrent.activeConversationId !== selectedConversationId;
          const retainedMessages = !selectionChanged && selectedConversationId
            ? safeCurrent.messages.filter((message) => message.conversationId === selectedConversationId && !snapshotMessageIds.has(message.id))
            : [];
          const safeThreadMessages = thread ? pruneStateAfterForget({ ...prunedRefreshed, messages: thread.messages }, forgottenDetail!).messages : [];
          const messages = !selectionChanged && thread
            ? [...safeThreadMessages, ...retainedMessages.filter((message) => !safeThreadMessages.some((saved) => saved.id === message.id))]
            : current.messages;
          const conversations = [...prunedRefreshed.conversations];
          for (const conversation of safeCurrent.conversations) {
            const existingIndex = conversations.findIndex((item) => item.id === conversation.id);
            if (existingIndex < 0) conversations.push(conversation);
            else if (Number(conversation.updatedAt) > Number(conversations[existingIndex].updatedAt)) conversations[existingIndex] = conversation;
          }
          if (!selectionChanged && thread && !conversations.some((item) => item.id === thread.conversation.id)) conversations.push(thread.conversation);
          return {
            ...safeCurrent,
            memories: prunedRefreshed.memories,
            conversations,
            messages,
            olderCursor: !selectionChanged && thread ? thread.olderCursor : current.olderCursor,
          };
        });
        onNotice(`${kind === "memory" ? "Memory" : "Note"} removed.`);
        return true;
      } catch {
        onNotice(`${kind === "memory" ? "Memory" : "Note"} removed, but related content could not be refreshed. Reload Oron to reconcile those changes.`);
        return true;
      }
    });
    return removed === true;
  };
  return (
    <section className="page memory-page">
      <header className="page-header">
        <div>
          <h1>Memory</h1>
          <p>Your preferences and knowledge, ready for the next conversation.</p>
        </div>
        {view === "profile" && state.memories.length > 0 && !adding && <Button variant="default" size="default" className="primary-button" onClick={openNew} disabled={memoryMutationBusy}>
          <Plus size={16} aria-hidden="true" /> Add memory
        </Button>}
      <PageIllustration page="memory" /></header>
      <div className="memory-view-switcher"><Suspense fallback={<div className="h-9" aria-hidden="true" />}><RubberSegment aria-label="Memory view" className="memory-rubber" items={[{value:"overview",label:"Overview",icon:<Database size={15} aria-hidden="true" />},{value:"profile",label:<>Personal<span className="memory-tab-count"> ({state.memories.length})</span></>,icon:<BookOpen size={15} aria-hidden="true" />},{value:"wiki",label:"Wiki",icon:<Archive size={15} aria-hidden="true" />},{value:"proposals",label:<>Proposals{pendingProposalCount ? <span className="memory-tab-count"> ({pendingProposalCount})</span> : null}</>,icon:<Inbox size={15} aria-hidden="true" />}]} value={view} onChange={value => setView(value as "overview" | "profile" | "wiki" | "proposals")} trackColor="var(--muted)" thumbColor="var(--card)" textColor="var(--muted-foreground)" activeTextColor="var(--foreground)" size="md" radius={10} inset={3} equalSlots stretch={35} squash={2} speed={2} glide={25} draggable /></Suspense></div>
      <div hidden={view !== "overview"}><MemoryKnowledge sources={state.sources} onBrowseWiki={() => setView("wiki")} onNavigate={onNavigate} /></div>
      <div className="memory-profile" hidden={view !== "profile"}>
      <div className="memory-notes">
      <AutoMemoryControls
        enabled={learningStatus?.enabled ?? false}
        loading={learningLoading}
        busy={learningBusy || memoryMutationBusy}
        error={learningError}
        status={automaticMemoryMessage}
        learning={learningAction === "learn"}
        conflicts={learningStatus?.conflicts}
        sources={state.sources}
        resolvingConflictId={resolvingConflictId}
        resolvingDecision={resolvingDecision}
        onToggle={toggleAutomaticMemory}
        onLearn={learnNow}
        onResolve={resolveMemoryConflict}
      />
      {adding && (
        <Card className="p-5 gap-4"><Form className=" flex flex-col gap-4" onSubmit={save}>
          <div className="form-head">
            <h2>{editingId ? "Edit memory" : "New memory"}</h2>
            <Button variant="ghost" size="icon"
              type="button"
              className="icon-button"
              onClick={() => setAdding(false)}
              aria-label="Close"
            >
              <X size={17} aria-hidden="true" />
            </Button>
          </div>
          <Field>
<FieldLabel>Title</FieldLabel>
<Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="For example, travel preferences"
              required
              autoFocus
            />
          </Field>
          <Field>
<FieldLabel>Details</FieldLabel>
<Textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="What should Oron remember?"
              rows={4}
              required
            />
          </Field>
          <Button variant="default" size="default"
            className={`primary-button${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || memoryMutationBusy || !title.trim() || !content.trim()}
          >
            {saving && <Spinner />} Save memory
          </Button>
        </Form></Card>
      )}
      <div className="memory-list">
        {state.memories.length === 0 && !adding ? (
          <Empty
            icon={BookOpen}
            title="A little context goes a long way"
            text="Sources and reviewed wiki notes are separate from personal memory. Add details Oron should remember, or browse connected knowledge."
            action={
              <div className="memory-knowledge-empty-actions">
                <Button variant="default" size="default" className="primary-button" onClick={openNew} disabled={memoryMutationBusy}>
                  <Plus size={16} aria-hidden="true" /> Add personal memory
                </Button>
                <Button variant="outline" size="default" className="secondary-button" onClick={() => setView("overview")}>
                  Browse connected knowledge
                </Button>
              </div>
            }
          />
        ) : (
          state.memories.map((memory) => (
            <Card render={<article />} className="memory-card" key={memory.id}>
              <div>
                <h2>{memory.title}</h2>
                {memory.origin === "auto" ? (
                  <small className="memory-origin">
                    {memory.reviewed ? "Edited by you · learned automatically" : "Learned automatically"}
                    {memory.learned ? ` · ${memory.learned.category} · v${memory.learned.version}${memory.learned.status === "conflict" ? " · Needs review" : ""}` : ""}
                  </small>
                ) : memory.origin === "user" && <small className="memory-origin">From your instructions</small>}
                <p>{memory.content}</p>
                {memory.origin === "auto" && memory.learned && <MemoryEvidenceDetails evidence={memory.learned.evidence} sources={state.sources} />}
              </div>
              <div className="row-actions">
                <Button variant="ghost" size="icon"
                  className="icon-button"
                  aria-label={`Edit ${memory.title}`}
                  disabled={memoryMutationBusy}
                  onClick={() => {
                    setEditingId(memory.id);
                    setTitle(memory.title);
                    setContent(memory.content);
                    setAdding(true);
                  }}
                >
                  <FilePenLine size={16} aria-hidden="true" />
                </Button>
                <Button variant="destructive-outline" size="icon"
                  className="icon-button destructive"
                  disabled={memoryMutationBusy}
                  onClick={() => void removePrivateContext("memory", memory.id, memory.title)}
                  aria-label={`Remove ${memory.title}`}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </Button>
              </div>
            </Card>
          ))
        )}
      </div>
      </div>
      </div>
      <div hidden={view !== "wiki"}><Wiki sourceCount={state.sources.filter((source) => isSourceEligible(source)).length} mutationBusy={memoryMutationBusy} contextRevision={wikiContextRevision} onForget={(id, label) => removePrivateContext("wiki-page", id, label)} withMemoryMutation={withMemoryMutation} /></div>
      <div hidden={view !== "proposals"}>
        <MemoryProposals memories={state.memories} active={view === "proposals"} onState={onState} onError={onError} onNotice={onNotice} initialAnchor={correctionAnchor} onPendingCountChange={setPendingProposalCount} mutationBusy={memoryMutationBusy} withMemoryMutation={withMemoryMutation} />
      </div>
    </section>
  );
}
