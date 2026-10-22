"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertCircle, Check, RefreshCw, Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { request, Spinner, type Memory, type StateUpdater } from "./oron-shared";
import { privateContextGeneration } from "./oron-private-context";
import "./oron-memory-proposals.css";

type MemoryProposal = {
  id: string;
  outcomeId: string;
  messageId: string;
  conversationId: string;
  title: string;
  content: string;
  memoryId?: string;
  target?: unknown;
  before?: { title: string; content: string };
  behaviorKey?: string;
  behaviorEvidence?: Array<{ messageId: string; conversationId: string; observedAt: string | number; quote: string }>;
  behaviorSemantic?: { family: string; scope: string; value: string; version: string };
  behaviorExplanation?: string;
  status: "pending" | "approved" | "rejected" | "stale";
  createdAt: string | number;
};
type Outcome = {
  id: string;
  objective: string;
  result: string;
  conversationId?: string;
  observableResult?: { messageId?: string; conversationId?: string } | string | null;
};
type Anchor = { outcomeId?: string; messageId?: string };
type AnchorResolution = { key: string; status: "loading" | "found" | "missing" | "manual"; message?: string };
type ProposalResponse = { proposals: MemoryProposal[] };
type OutcomesResponse = { outcomes: Outcome[] };
type MemoryMutation = <T,>(action: () => Promise<T>) => Promise<T | undefined>;

function answerMessageId(outcome: Outcome) {
  if (!outcome.observableResult || typeof outcome.observableResult !== "object") return undefined;
  return outcome.observableResult.messageId;
}

function displayDate(value: string | number) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" }).format(date);
}

function apiError(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export default function MemoryProposals({
  memories,
  onState,
  onError,
  onNotice,
  initialAnchor,
  active,
  onPendingCountChange,
  mutationBusy = false,
  withMemoryMutation,
}: {
  memories: Memory[];
  onState: StateUpdater;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  initialAnchor?: Anchor | null;
  active: boolean;
  onPendingCountChange?: (count: number) => void;
  mutationBusy?: boolean;
  withMemoryMutation?: MemoryMutation;
}) {
  const [proposals, setProposals] = useState<MemoryProposal[]>([]);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [anchorOutcome, setAnchorOutcome] = useState<Outcome | null>(null);
  const [anchorResolution, setAnchorResolution] = useState<AnchorResolution | null>(null);
  const [userSelectedOutcome, setUserSelectedOutcome] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [busyProposalId, setBusyProposalId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<"approve" | "reject" | null>(null);
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  const [outcomeId, setOutcomeId] = useState("");
  const [memoryId, setMemoryId] = useState("");
  const [lostTarget, setLostTarget] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [privateContextRevision, setPrivateContextRevision] = useState(0);
  const composeRef = useRef({ outcomeId, memoryId, title, content });
  useLayoutEffect(() => { composeRef.current = { outcomeId, memoryId, title, content }; }, [outcomeId, memoryId, title, content]);
  const loadSequence = useRef(0);
  const mutationEpoch = useRef(0);
  const currentLoad = useRef<AbortController | null>(null);
  const currentAnchorRead = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const runMutation: MemoryMutation = withMemoryMutation ?? (async <T,>(action: () => Promise<T>) => action());

  const pendingCount = useMemo(() => proposals.filter((proposal) => proposal.status === "pending").length, [proposals]);
  const answeredOutcomes = useMemo(() => {
    const available = anchorOutcome ? [anchorOutcome, ...outcomes.filter((outcome) => outcome.id !== anchorOutcome.id)] : outcomes;
    return available.filter((outcome) =>
      (outcome.result === "answered" || outcome.result === "success") && Boolean(answerMessageId(outcome)),
    );
  }, [anchorOutcome, outcomes]);

  const memoriesKey = memories.map((memory) => `${memory.id}\u0000${memory.title}\u0000${memory.content}`).join("\u0001");

  const invalidateLoads = useCallback(() => {
    mutationEpoch.current += 1;
    loadSequence.current += 1;
    currentLoad.current?.abort();
    currentLoad.current = null;
    if (mounted.current) setLoading(false);
  }, []);

  const load = useCallback(async () => {
    currentLoad.current?.abort();
    const controller = new AbortController();
    currentLoad.current = controller;
    const sequence = ++loadSequence.current;
    const epoch = mutationEpoch.current;
    const contextGeneration = privateContextGeneration();
    const isCurrent = () => mounted.current && sequence === loadSequence.current && epoch === mutationEpoch.current && contextGeneration === privateContextGeneration();
    setLoading(true);
    setLoadError("");
    try {
      const [proposalData, learningData] = await Promise.all([
        request<ProposalResponse>("/api/learning/memory-proposals", { signal: controller.signal }),
        request<OutcomesResponse>("/api/learning", { signal: controller.signal }),
      ]);
      if (!isCurrent()) return;
      setProposals(Array.isArray(proposalData.proposals) ? proposalData.proposals : []);
      setOutcomes(Array.isArray(learningData.outcomes) ? learningData.outcomes : []);
    } catch (error) {
      if (!isCurrent() || (error instanceof DOMException && error.name === "AbortError")) return;
      setLoadError(apiError(error, "Memory proposals could not be loaded."));
    } finally {
      if (isCurrent()) {
        setLoading(false);
        currentLoad.current = null;
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      currentLoad.current?.abort();
      currentLoad.current = null;
      currentAnchorRead.current?.abort();
      currentAnchorRead.current = null;
      loadSequence.current += 1;
    };
  }, []);
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => { void load(); }, 0);
    return () => window.clearTimeout(timer);
  }, [active, memoriesKey, load]);
  useEffect(() => {
    const onPrivateContextForgotten = () => {
      setPrivateContextRevision((revision) => revision + 1);
      invalidateLoads();
      currentAnchorRead.current?.abort();
      currentAnchorRead.current = null;
      setProposals([]);
      setOutcomes([]);
      setAnchorOutcome(null);
      setOutcomeId("");
      setUserSelectedOutcome(false);
      setAnchorResolution(initialAnchor ? {
        key: initialAnchor.messageId ? `message:${initialAnchor.messageId}` : `outcome:${initialAnchor.outcomeId || ""}`,
        status: "missing",
        message: "This answer was removed with its private context. Choose a different saved answer.",
      } : null);
      setItemErrors({});
      if (active) window.setTimeout(() => void load(), 0);
    };
    window.addEventListener("oron:private-context-forgotten", onPrivateContextForgotten);
    return () => window.removeEventListener("oron:private-context-forgotten", onPrivateContextForgotten);
  }, [active, initialAnchor, invalidateLoads, load]);
  useEffect(() => { onPendingCountChange?.(pendingCount); }, [onPendingCountChange, pendingCount]);

  useEffect(() => {
    if (!memoryId || memories.some((memory) => memory.id === memoryId)) return;
    const timer = window.setTimeout(() => {
      setMemoryId("");
      setLostTarget(true);
      onNotice("The selected memory was removed. Choose a target again before submitting this correction.");
    }, 0);
    return () => window.clearTimeout(timer);
  }, [memoriesKey, memoryId, memories, onNotice]);

  useEffect(() => {
    if (!initialAnchor) return;
    const key = initialAnchor.messageId ? `message:${initialAnchor.messageId}` : `outcome:${initialAnchor.outcomeId || ""}`;
    let controller: AbortController | undefined;
    const contextGeneration = privateContextGeneration();
    const timer = window.setTimeout(() => {
      setOutcomeId("");
      setAnchorOutcome(null);
      setUserSelectedOutcome(false);
      setAnchorResolution({ key, status: "loading", message: "Checking the saved answer…" });
      controller = new AbortController();
      currentAnchorRead.current?.abort();
      currentAnchorRead.current = controller;
      const isCurrent = () => contextGeneration === privateContextGeneration() && currentAnchorRead.current === controller;
      void (async () => {
        try {
          let outcome: Outcome | undefined;
          if (initialAnchor.messageId) {
            const response = await fetch(`/api/learning/memory-proposals/anchor?messageId=${encodeURIComponent(initialAnchor.messageId)}`, { signal: controller?.signal });
            const payload = await response.json().catch(() => ({})) as { outcome?: Outcome; error?: string };
            if (!isCurrent()) return;
            if (!response.ok) {
              const failure = new Error(payload.error || "The saved answer could not be verified.") as Error & { status?: number };
              failure.status = response.status;
              throw failure;
            }
            outcome = payload.outcome;
          } else if (initialAnchor.outcomeId) {
            const data = await request<OutcomesResponse>("/api/learning", { signal: controller.signal });
            if (!isCurrent()) return;
            setOutcomes(Array.isArray(data.outcomes) ? data.outcomes : []);
            outcome = data.outcomes?.find((item) => item.id === initialAnchor.outcomeId);
          }
          if (!isCurrent()) return;
          if (!outcome || !["answered", "success"].includes(outcome.result) || !answerMessageId(outcome) || (initialAnchor.messageId && answerMessageId(outcome) !== initialAnchor.messageId)) {
            setAnchorResolution({ key, status: "missing", message: "This answer is no longer available. Choose a saved answer below to attach the correction." });
            return;
          }
          setAnchorOutcome(outcome);
          setOutcomeId(outcome.id);
          setAnchorResolution({ key, status: "found" });
        } catch (error) {
          if (error instanceof DOMException && error.name === "AbortError") return;
          if (!isCurrent()) return;
          const status = error && typeof error === "object" && "status" in error ? error.status : undefined;
          setAnchorResolution({
            key,
            status: "missing",
            message: status === 404
              ? "This answer is no longer available. Choose a saved answer below to attach the correction."
              : "The saved answer could not be verified. Choose a saved answer below to attach the correction.",
          });
        }
      })();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      controller?.abort();
      if (currentAnchorRead.current === controller) currentAnchorRead.current = null;
    };
  }, [initialAnchor, privateContextRevision]);

  const selectedOutcomeId = outcomeId;

  useEffect(() => {
    const onCorrection = (event: Event) => {
      const detail = (event as CustomEvent<Anchor>).detail;
      if (!detail) return;
      setOutcomeId("");
      setUserSelectedOutcome(false);
      void load();
    };
    window.addEventListener("oron:memory-correction", onCorrection);
    return () => window.removeEventListener("oron:memory-correction", onCorrection);
  }, [answeredOutcomes, load]);

  const incomingAnchorKey = initialAnchor?.messageId
    ? `message:${initialAnchor.messageId}`
    : initialAnchor?.outcomeId ? `outcome:${initialAnchor.outcomeId}` : "";
  const anchorConfirmed = !incomingAnchorKey || (anchorResolution?.key === incomingAnchorKey && anchorResolution.status === "found");
  const anchorMessage = anchorResolution?.key === incomingAnchorKey ? anchorResolution.message : undefined;
  const selectedOutcome = answeredOutcomes.find((outcome) => outcome.id === selectedOutcomeId);
  const missingTarget = Boolean(memoryId && !memories.some((memory) => memory.id === memoryId));
  const canSubmit = Boolean(selectedOutcome && !missingTarget && !lostTarget && (anchorConfirmed || (userSelectedOutcome && anchorResolution?.key === incomingAnchorKey)));

  async function submitCorrection(event: FormEvent) {
    event.preventDefault();
    if (!selectedOutcome || missingTarget || lostTarget || loading || !canSubmit || !title.trim() || !content.trim() || saving || mutationBusy) return;
    const submitted = { outcomeId: selectedOutcome.id, memoryId, title, content };
    await runMutation(async () => {
      onError("");
      invalidateLoads();
      setSaving(true);
      try {
        const proposal = await request<MemoryProposal>("/api/learning/memory-proposals", {
          method: "POST",
          body: JSON.stringify({ outcomeId: selectedOutcome.id, title: title.trim(), content: content.trim(), ...(memoryId ? { memoryId } : {}) }),
        });
        setProposals((current) => [proposal, ...current.filter((item) => item.id !== proposal.id)]);
        const currentCompose = composeRef.current;
        if (currentCompose.outcomeId === submitted.outcomeId && currentCompose.memoryId === submitted.memoryId && currentCompose.title === submitted.title && currentCompose.content === submitted.content) {
          setTitle("");
          setContent("");
          setMemoryId("");
        }
        if (proposal.status === "pending") onNotice("Correction submitted for review. Your active memories have not changed.");
        else if (proposal.status === "approved") onNotice("This correction has already been approved.");
        else if (proposal.status === "rejected") onNotice("This correction has already been rejected. Your active memories are unchanged.");
        else onNotice("This correction is out of date. Submit a fresh correction based on the current answer and memory.");
      } catch (error) {
        onError(apiError(error, "The correction could not be submitted."));
      } finally {
        invalidateLoads();
        setSaving(false);
      }
    });
  }

  async function review(proposal: MemoryProposal, action: "approve" | "reject") {
    if (proposal.status !== "pending" || busyProposalId || mutationBusy) return;
    await runMutation(async () => {
      onError("");
      invalidateLoads();
      let refreshAfterReview = false;
      setBusyProposalId(proposal.id);
      setBusyAction(action);
      setItemErrors((current) => ({ ...current, [proposal.id]: "" }));
      try {
        const response = await fetch(`/api/learning/memory-proposals/${encodeURIComponent(proposal.id)}/${action}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        const result = await response.json().catch(() => ({})) as MemoryProposal | { proposal?: MemoryProposal; memory?: Memory; error?: string };
        const wrapped = result && typeof result === "object" && "proposal" in result;
        const updatedProposal = action === "reject"
          ? result as MemoryProposal
          : wrapped ? result.proposal : undefined;
        const updatedMemory = action === "approve" && wrapped ? result.memory : undefined;
        const responseError = result && typeof result === "object" && "error" in result ? result.error : undefined;
        if (!response.ok || !updatedProposal) {
          const detail = responseError || `The proposal could not be ${action === "approve" ? "approved" : "rejected"}.`;
          throw new Error(response.status === 409 ? `STALE_REVIEW: ${detail}` : detail);
        }
        setProposals((current) => current.map((item) => item.id === proposal.id ? updatedProposal : item));
        if (action === "approve" && updatedMemory) {
          const memory = updatedMemory;
          onState((current) => ({ ...current, memories: [memory, ...current.memories.filter((item) => item.id !== memory.id)] }));
          onNotice("Correction approved and memory updated.");
        } else if (action === "reject") {
          onNotice("Correction rejected. Your active memories are unchanged.");
        }
      } catch (error) {
        const message = apiError(error, `The proposal could not be ${action === "approve" ? "approved" : "rejected"}.`);
        setItemErrors((current) => ({ ...current, [proposal.id]: message }));
        if (/STALE_REVIEW|stale|409|changed|review/i.test(message)) {
          refreshAfterReview = true;
          setItemErrors((current) => ({ ...current, [proposal.id]: "This answer or memory changed since the proposal was made. Review a fresh correction before approving it." }));
        }
      } finally {
        invalidateLoads();
        setBusyProposalId(null);
        setBusyAction(null);
        if (refreshAfterReview) await load();
      }
    });
  }

  return (
    <section id="proposals" className="memory-proposals" aria-labelledby="memory-proposals-title">
      <div className="memory-proposals-heading">
        <div>
          <h2 id="memory-proposals-title">Suggested corrections</h2>
          <p>Corrections become memory only after you approve them.</p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} Refresh
        </Button>
      </div>

      <Card className="memory-proposal-compose">
        <form className="memory-proposal-form" onSubmit={submitCorrection}>
          <div>
            <h3>Suggest a correction</h3>
            <p>Choose the answer that needs correcting, then describe what Oron should remember.</p>
          </div>
          <Field>
            <FieldLabel htmlFor="memory-proposal-outcome">Answer to correct</FieldLabel>
            <select id="memory-proposal-outcome" className="memory-proposal-select" value={selectedOutcomeId} onChange={(event) => {
              setOutcomeId(event.target.value);
              setUserSelectedOutcome(Boolean(event.target.value));
              if (event.target.value && incomingAnchorKey) setAnchorResolution({ key: incomingAnchorKey, status: "manual" });
            }} required>
              <option value="">Choose a recent answer</option>
              {answeredOutcomes.map((outcome) => <option key={outcome.id} value={outcome.id}>{outcome.objective || "Answer"}</option>)}
            </select>
            {anchorMessage && <p className="memory-proposal-help" role={anchorResolution?.status === "missing" ? "alert" : "status"}>{anchorMessage}</p>}
            {!loading && !loadError && answeredOutcomes.length === 0 && <p className="memory-proposal-help">No recent answers are available to correct.</p>}
          </Field>
          <Field>
            <FieldLabel htmlFor="memory-proposal-target">Update a memory</FieldLabel>
            <select id="memory-proposal-target" className="memory-proposal-select" value={lostTarget ? "__choose_target__" : memoryId} onChange={(event) => {
              const nextId = event.target.value;
              setMemoryId(nextId);
              setLostTarget(false);
              const existing = memories.find((memory) => memory.id === nextId);
              if (existing) setTitle(existing.title);
            }}>
              {lostTarget && <option value="__choose_target__" disabled>Choose a target again</option>}
              <option value="">Create a new memory</option>
              {memories.map((memory) => <option key={memory.id} value={memory.id}>{memory.title}</option>)}
            </select>
            {(lostTarget || missingTarget) && <p className="memory-proposal-help" role="alert">The selected memory was removed. Choose a target again before submitting this correction.</p>}
          </Field>
          <Field>
            <FieldLabel htmlFor="memory-proposal-title">Memory title</FieldLabel>
            <Input id="memory-proposal-title" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} placeholder="For example, preferred writing style" required />
          </Field>
          <Field>
            <FieldLabel htmlFor="memory-proposal-content">Corrected details</FieldLabel>
            <Textarea id="memory-proposal-content" value={content} onChange={(event) => setContent(event.target.value)} maxLength={4000} rows={4} placeholder="What should Oron remember going forward?" required />
          </Field>
          <Button variant="default" size="default" className={`primary-button${saving ? " is-busy" : ""}`} type="submit" disabled={saving || mutationBusy || loading || missingTarget || lostTarget || !canSubmit || !title.trim() || !content.trim()}>
            {saving ? <Spinner /> : <Send size={15} aria-hidden="true" />} Submit for review
          </Button>
        </form>
      </Card>

      {loadError && <div className="memory-proposals-error" role="alert">
        <AlertCircle size={16} aria-hidden="true" />
        <span>{loadError}</span>
        <Button variant="outline" size="sm" onClick={() => void load()}>Try again</Button>
      </div>}

      <div className="memory-proposal-list" aria-live="polite" aria-busy={loading}>
        {loading ? <p className="memory-proposal-status"><Spinner /> Loading proposals…</p> : proposals.length === 0 ? (
          <div className="memory-proposals-empty">
            <p>No corrections are waiting for review.</p>
            <span>Once you submit a correction, it will appear here before it can update memory.</span>
          </div>
        ) : proposals.map((proposal) => {
          const busy = busyProposalId === proposal.id;
          const pending = proposal.status === "pending";
          const behaviorEvidence = Array.isArray(proposal.behaviorEvidence)
            ? proposal.behaviorEvidence.filter((evidence) => typeof evidence?.quote === "string" && evidence.quote.trim())
            : [];
          const behaviorConversations = new Set(behaviorEvidence.map((evidence) => evidence.conversationId).filter(Boolean)).size;
          const isRepeatedBehavior = Boolean(proposal.behaviorKey && behaviorEvidence.length >= 2 && behaviorConversations >= 2);
          const sourceOutcome = outcomes.find((outcome) => outcome.id === proposal.outcomeId);
          return <Card render={<article />} className="memory-proposal-card" key={proposal.id}>
            <div className="memory-proposal-topline">
              <div>
                <h3>{proposal.title}</h3>
                <p className="memory-proposal-source">From answer: {sourceOutcome?.objective || "Saved answer"}{proposal.createdAt ? ` · ${displayDate(proposal.createdAt)}` : ""}</p>
              </div>
              <div className="memory-proposal-tags">
                {isRepeatedBehavior && <span className="memory-proposal-behavior-tag">{proposal.behaviorSemantic ? "Matching paraphrases" : "Repeated preference"}</span>}
                <span className={`memory-proposal-status-tag is-${proposal.status}`}>{proposal.status === "pending" ? "Needs review" : proposal.status === "stale" ? "Review again" : proposal.status}</span>
              </div>
            </div>
            {proposal.before ? <div className="memory-proposal-diff">
              <div><h4>Before</h4><p><strong>{proposal.before.title}</strong>{proposal.before.content ? <span>{proposal.before.content}</span> : null}</p></div>
              <div><h4>Proposed</h4><p><strong>{proposal.title}</strong><span>{proposal.content}</span></p></div>
            </div> : <div className="memory-proposal-diff is-new"><div><h4>Proposed memory</h4><p><strong>{proposal.title}</strong><span>{proposal.content}</span></p></div></div>}
            {isRepeatedBehavior && <section className="memory-proposal-behavior-evidence" aria-label="Repeated preference evidence">
              <p className="memory-proposal-behavior-summary">{proposal.behaviorSemantic ? `You said this in different words in ${behaviorConversations} separate conversations. Your exact words are shown below; the first one would be saved.` : `This preference was stated in ${behaviorConversations} separate conversations.`} It will only be used in future answers if you approve it.</p>
              {proposal.behaviorSemantic && typeof proposal.behaviorExplanation === "string" && <p className="memory-proposal-behavior-note">{proposal.behaviorExplanation}</p>}
              <ul>
                {behaviorEvidence.map((evidence, index) => <li key={`${evidence.conversationId}-${evidence.observedAt}-${index}`}><q>{evidence.quote}</q></li>)}
              </ul>
              <p className="memory-proposal-behavior-note">While it is waiting for review, it does not change Oron&apos;s memory or replies.</p>
            </section>}
            {proposal.status === "stale" && <p className="memory-proposal-stale" role="status">The answer or target memory changed after this correction was submitted. Review a fresh correction before approving.</p>}
            {itemErrors[proposal.id] && <p className="memory-proposal-item-error" role="alert">{itemErrors[proposal.id]}</p>}
            {pending && <div className="memory-proposal-actions">
              <Button variant="outline" size="sm" onClick={() => void review(proposal, "reject")} disabled={Boolean(busyProposalId) || mutationBusy}>
                {busy && busyAction === "reject" ? <Spinner /> : <X size={15} aria-hidden="true" />} Reject
              </Button>
              <Button variant="default" size="sm" className="primary-button" onClick={() => void review(proposal, "approve")} disabled={Boolean(busyProposalId) || mutationBusy || proposal.status === "stale"}>
                {busy && busyAction === "approve" ? <Spinner /> : <Check size={15} aria-hidden="true" />} Approve correction
              </Button>
            </div>}
          </Card>;
        })}
      </div>
    </section>
  );
}
