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
import { type StateUpdater, type Navigate, type Memory as MemoryRecord, type State, request, Spinner, Empty } from "./oron-shared";
import { forgottenRecordIds, privateContextGeneration, publishPrivateContextForgotten, pruneStateAfterForget, type PrivateContextForgotten } from "./oron-private-context";
import { isSourceEligible } from "@/lib/oron/knowledge";
import MemoryKnowledge from "./oron-memory-knowledge";
import "./oron-memory-knowledge.css";

type CorrectionAnchor = { outcomeId?: string; messageId?: string };
type MemoryMutation = <T,>(action: () => Promise<T>) => Promise<T | undefined>;

const RubberSegment = lazy(() => import("@/components/react-bits/RubberSegment"));

export default function Memory({
  state,
  onState,
  onError,
  onNotice,
  onNavigate,
}: {
  state: State;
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
  const memoryMutationRef = useRef(false);
  const editorRef = useRef({ adding, editingId, title, content });
  useLayoutEffect(() => { editorRef.current = { adding, editingId, title, content }; }, [adding, editingId, title, content]);
  const activeConversationId = useRef(state.activeConversationId);
  useEffect(() => { activeConversationId.current = state.activeConversationId; }, [state.activeConversationId]);

  const withMemoryMutation = useCallback<MemoryMutation>(async <T,>(action: () => Promise<T>) => {
    if (memoryMutationRef.current) return undefined;
    memoryMutationRef.current = true;
    setMemoryMutationBusy(true);
    try {
      return await action();
    } finally {
      memoryMutationRef.current = false;
      setMemoryMutationBusy(false);
    }
  }, []);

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
  }, []);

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
                {memory.origin === "user" && <small className="memory-origin">From your instructions</small>}
                <p>{memory.content}</p>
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
