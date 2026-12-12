"use client";
import Link from 'next/link';
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isSourceEligible } from "@/lib/oron/knowledge";
import { Archive, ArrowDown, ArrowUpRight, ChevronDown, BookOpen, CalendarDays, Bot, Check, CircleAlert, Clock3, FilePenLine, FileText, FolderOpen, GitBranch, Globe2, Lightbulb, ImagePlus, MessageCircle, MoreHorizontal, PanelLeft, Plus, RefreshCw, Search, Settings2, ShieldCheck, ShoppingBag, Sun, Trash2, X } from "lucide-react";
import { ClipboardEvent, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { usePageMotion } from "./oron-motion";
import { ConfirmProvider, useConfirm } from "./oron-ui";
import { OronMark, OronAvatar } from "@/components/oron/marks";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Message as ChatMessage, MessageAvatar, MessageContent, MessageFooter, MessageHeader } from "@/components/ui/message";
import { ButtonGroup } from "@/components/ui/button-group";
import { ChatActionCard } from "./oron-chat-actions";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Attachment, AttachmentMedia, AttachmentContent, AttachmentTitle, AttachmentDescription } from "@/components/ui/attachment";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverTrigger, PopoverPopup } from "@/components/ui/popover";
import { Command, CommandInput, CommandList, CommandEmpty, CommandItem } from "@/components/ui/command";
import { OronRunError, OronRuntimeProvider, useOronRuntime, type ChatResult, type OronWorkspaceRequest } from "@/components/oron/agent-runtime";
import { OronCopilotComposer } from "@/components/oron/copilot-composer";
import { ORON_SKILLS } from "@/components/oron/agent-skills";
import { ExactSidebar } from "@/components/oron/exact-chat-shell";
import {ReviewedCallLink} from "@/components/oron/reviewed-call-link";
import { ExactThinking, ExactSources, ExactQuestion } from "@/components/oron/exact-agent-cards";
import { Alert, AlertDescription, AlertAction } from "@/components/ui/alert";
import {
  AgentAnswerActions,
  AgentComposerFrame,
  AgentContextCards,
  AgentPromptCards,
  AgentSourceCards,
  AgentThinking,
} from "@/components/oron/beautiful-chat";
import type { Conversation } from "@/lib/oron/conversations";
import { CHAT_ATTACHMENT_ACCEPT, CHAT_ATTACHMENT_MIME_TYPES, MAX_CHAT_ATTACHMENTS, MAX_CHAT_ATTACHMENT_BYTES, MAX_CHAT_ATTACHMENT_TOTAL_BYTES, chatAttachmentMimeType, isChatImage, validateChatAttachments, type ChatAttachment } from "@/lib/oron/attachment-types";
import { type Page, type Theme, type AccentSet, type StateUpdater, type Navigate, type ConversationSearchMatch, type Message, type PendingAttachment, type ComposerDraft, type Reply, type State, fileSize, request, readReply, plainText, toDate, formatStamp, formatClock, StatusDot, Spinner, ReplyCard } from "./oron-shared";
import { ComputerJobCard } from "./oron-computer-job";
import { venueReceiptRows } from "../lib/oron/venue-receipt";
import { privateContextEventsSince, privateContextGeneration, pruneStateAfterForget, type PrivateContextForgotten } from "./oron-private-context";
import { contentHidden, discardMode, discardUnbound, indexedDbOutbox, loadOutbox, recoveryDecision, restoredStatus, unboundDiscardView, OutboxLimitError, OUTBOX_LIMIT, type OutboxRecord } from "./oron-outbox";
import { cancelRemoteTurn, deliveredResultDecision, fetchPrivacyRevision, fetchTurnStatus, isSendable, nextDispatchable, POLL_TURN_CODES, retryStillEligible, submitNativeTurn } from "./oron-turn-client";

const Brief = lazy(() => import("./oron-brief-page"));
const Memory = lazy(() => import("./oron-memory-page"));
const Sources = lazy(() => import("./oron-sources-page"));
const Shopping = lazy(() => import("./oron-shopping-page"));
const Drafts = lazy(() => import("./oron-drafts-page"));
const Settings = lazy(() => import("./oron-settings-page"));
const Agents = lazy(() => import("./oron-agents-page"));
const Projects = lazy(() => import("./oron-project-pages"));

type TaskScope = { sourceIds: string[] | null; web: boolean } | null;
/** A message the owner has sent from this tab. `waiting` and `held` exist only in
 * this tab (and its durable journal); `queued` means the server durably admitted
 * it behind an earlier turn. The request key never changes except by an explicit,
 * durably stored owner action (Retry after a privacy change or removed receipt). */
type OutgoingTurn = {
  localId: string; requestId: string; conversationId: string | null; text: string; files: PendingAttachment[];
  web: boolean; sourceIds?: string[]; draftKey: string;
  status: "waiting" | "queued" | "running" | "failed" | "held" | "recovered" | "cancelling"; error?: string;
  /** The next send is an explicit owner retry of this same key after a definite failure. */
  retry?: boolean;
  failureCode?: string;
  privateContextAtSubmit: number; conversationMessageIds: Set<string>; createdAt: number;
  /** Server privacy revision this message was accepted at; admission and writes require it current. */
  privacyRevision: number;
  /** Conversation recorded in the durable journal; sending requires it to equal `conversationId`. */
  durableConversationId: string | null;
  /** A restored message whose earlier outcome could not be confirmed: discard only, never resend. */
  unconfirmed?: boolean;
  /** A restored message the server could not be asked about yet: check again or discard. */
  unverified?: boolean;
  /** Set synchronously by Discard; a discarded message is never sent or resumed again. */
  discarded?: boolean;
  /** The in-progress Retry attempt that currently owns this message. */
  retryToken?: string;
};
function outboxRecord(item: OutgoingTurn, scope: string): OutboxRecord {
  // A confirmed discard intent is stored content-free: only the identity needed to cancel it.
  if (item.status === "cancelling") return { scope, localId: item.localId, requestId: item.requestId, conversationId: item.conversationId, text: "", web: item.web, draftKey: item.draftKey, createdAt: item.createdAt, privacyRevision: item.privacyRevision, cancelRequested: true, files: [] };
  return { scope, localId: item.localId, requestId: item.requestId, conversationId: item.conversationId, text: item.text, web: item.web, ...(item.sourceIds ? { sourceIds: item.sourceIds } : {}), draftKey: item.draftKey, createdAt: item.createdAt, privacyRevision: item.privacyRevision, files: item.files.map(file => ({ id: file.id, name: file.name, mimeType: file.mimeType, size: file.size, blob: file.file })) };
}
const MAX_OUTGOING_TURNS = OUTBOX_LIMIT;
const MAX_TURN_POLLS = 40;
const outgoingLabel: Record<OutgoingTurn["status"], string> = {
  waiting: "Waiting to send",
  queued: "Queued behind an earlier message",
  running: "Sending",
  failed: "Not sent",
  held: "Waiting for the message above",
  recovered: "Restored after the page closed; not sent yet",
  cancelling: "Discarding; Oron will not send this message",
};
type ChatCommands = { newChat: () => void; select: (id: string) => void; prompt: (text: string) => void; focusComposer: () => void; handoff: (text: string, conversationId?: string, scope?: TaskScope) => Promise<boolean> };

const nav: { id: Page; label: string; short: string; icon: typeof MessageCircle }[] = [
  { id: "chat", label: "Chat", short: "Chat", icon: MessageCircle },
  { id: "agents", label: "Agents", short: "Agents", icon: Bot },
  { id: "projects", label: "Projects", short: "Projects", icon: FolderOpen },
  { id: "brief", label: "Morning brief", short: "Brief", icon: Sun },
  { id: "drafts", label: "Drafts", short: "Drafts", icon: FilePenLine },
  { id: "memory", label: "Memory", short: "Memory", icon: BookOpen },
  { id: "sources", label: "Sources", short: "Sources", icon: Archive },
  { id: "shopping", label: "Shopping", short: "Shop", icon: ShoppingBag },
  { id: "settings", label: "Settings", short: "Settings", icon: Settings2 },
];

const starterPrompts = [
  { label: "Find my focus", preview: "What needs my attention today?", prompt: "What needs my attention today?", icon: Clock3 },
  { label: "Plan the week", preview: "Turn priorities into a practical plan.", prompt: "Help me turn my priorities into a practical plan for the week.", icon: CalendarDays },
  { label: "Compare options", preview: "Find the right fit for a purchase.", prompt: "Help me compare options for a purchase. Ask what matters to me first.", icon: ShoppingBag },
  { label: "Draft a reply", preview: "Find the words I’m looking for.", prompt: "Help me write a thoughtful reply. Ask me who it is for and what I want to say.", icon: FilePenLine },
  { label: "Connect the dots", preview: "Find the thread in my recent notes.", prompt: "Summarize my recent notes and identify the connections between them.", icon: BookOpen },
  { label: "Explore an idea", preview: "Give a new thought some shape.", prompt: "Help me explore an idea and turn it into a useful next step. Ask me about the idea first.", icon: Lightbulb },
  { label: "Learn something", preview: "Make a complex topic feel simple.", prompt: "Help me understand a topic with clear examples. Ask me what I want to learn.", icon: Search },
  { label: "Make a decision", preview: "Work through the tradeoffs.", prompt: "Help me think through a decision. Ask about my options, constraints, and what matters most.", icon: GitBranch },
];

function replyText(reply: Reply, includeSourceUrls = false) {
  const content = [reply.summary, ...reply.sections.flatMap((section) => [section.title, ...section.items]), reply.followUp || ""];
  if (includeSourceUrls && reply.sources.length) content.push("Sources", ...reply.sources.map((source) => `${source.title}: ${source.url}`));
  return content.filter(Boolean).join("\n\n");
}

function normalizeSelectionText(value: string) {
  return value.replace(/\s+/gu, " ").trim();
}
/* The theme lives in localStorage, which is external to React, so it is read
   through useSyncExternalStore rather than synced into state from an effect.
   The server snapshot is "system", matching what layout.tsx renders. */
const THEME_KEY = "oron-theme";
const ACCENT_KEY = "oron-accent";
const accentSets: AccentSet[] = ["aurora", "tide", "citrus", "slate"];
const appearanceListeners = new Set<() => void>();

function readStoredTheme(): Theme {
  try {
    const value = window.localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" || value === "system"
      ? value
      : "system";
  } catch {
    return "system";
  }
}

function subscribeTheme(onChange: () => void) {
  appearanceListeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    appearanceListeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

function useTheme(): [Theme, (next: Theme) => void] {
  const theme = useSyncExternalStore(
    subscribeTheme,
    readStoredTheme,
    () => "system" as Theme,
  );

  const apply = useCallback((next: Theme) => {
    const root = document.documentElement;
    /* Suppress transitions for one frame so the swap is instant rather than
       every element on the page crossfading at once. */
    root.classList.add("theme-swapping");
    if (next === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", next);
    root.classList.toggle("dark", next === "dark" || (next === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches));
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      /* Private browsing; the choice simply will not persist. */
    }
    appearanceListeners.forEach((listener) => listener());
    void root.offsetHeight;
    window.requestAnimationFrame(() =>
      root.classList.remove("theme-swapping"),
    );
  }, []);

  return [theme, apply];
}

function readStoredAccent(): AccentSet {
  try {
    const value = window.localStorage.getItem(ACCENT_KEY);
    return accentSets.includes(value as AccentSet) ? (value as AccentSet) : "aurora";
  } catch {
    return "aurora";
  }
}

function useAccent(): [AccentSet, (next: AccentSet) => void] {
  const accent = useSyncExternalStore(
    subscribeTheme,
    readStoredAccent,
    () => "aurora" as AccentSet,
  );

  const apply = useCallback((next: AccentSet) => {
    document.documentElement.setAttribute("data-accent", next);
    try {
      window.localStorage.setItem(ACCENT_KEY, next);
    } catch {
      /* Private browsing; the choice simply will not persist. */
    }
    appearanceListeners.forEach((listener) => listener());
  }, []);

  return [accent, apply];
}

type InitialWorkspace = { initialState?: State; initialError?: string; initialRenderTime?: number };

const subscribeToRenderTime = () => () => {};
const browserRenderTime = () => undefined;

export default function OronApp(props: InitialWorkspace) {
  return <OronRuntimeProvider><ConfirmProvider><OronWorkspace {...props} /></ConfirmProvider></OronRuntimeProvider>;
}

function OronWorkspace({ initialState, initialError, initialRenderTime }: InitialWorkspace) {
  const [page, setPage] = useState<Page>("chat");
  const [visited, setVisited] = useState<Page[]>(["chat"]);
  const [state, setState] = useState<State | null>(initialState || null);
  const [loading, setLoading] = useState(!initialState && !initialError);
  const [error, setError] = useState<string | null>(initialError || null);
  const [notice, setNotice] = useState<string | null>(null);
  const [requestRun, setRequestRun] = useState<OronWorkspaceRequest>();
  const [wikiOpenRequest, setWikiOpenRequest] = useState(0);
  const [chatHistoryOpen, setChatHistoryOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatHistoryQuery, setChatHistoryQuery] = useState("");
  const [chatAttachmentMenuOpen, setChatAttachmentMenuOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const [accent, setAccent] = useAccent();
  const chatCommandsRef = useRef<ChatCommands | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  usePageMotion(mainRef, page, Boolean(state));
  const pendingSection = useRef<string | undefined>(undefined);
  const pendingChatFocus = useRef(false);
  const updateState = useCallback<StateUpdater>((update) => {
    setState((current) => current ? (typeof update === "function" ? update(current) : update) : current);
  }, []);

  useEffect(() => {
    const onPrivateContextForgotten = (event: Event) => {
      const detail = (event as CustomEvent<PrivateContextForgotten>).detail;
      if (detail) setState((current) => current ? pruneStateAfterForget(current, detail) : current);
    };
    window.addEventListener("oron:private-context-forgotten", onPrivateContextForgotten);
    return () => window.removeEventListener("oron:private-context-forgotten", onPrivateContextForgotten);
  }, []);

  const navigate = useCallback<Navigate>((next, section) => {
    if (next !== "chat") {
      setChatHistoryOpen(false);
      setChatSearchOpen(false);
      setChatHistoryQuery("");
      setChatAttachmentMenuOpen(false);
    }
    pendingSection.current = section;
    setPage(next);
    setVisited((items) => items.includes(next) ? items : [...items, next]);
    if (window.location.hash !== `#${next}`) window.location.hash = next;
  }, []);

  const handoffToChat = useCallback<ChatCommands["handoff"]>(async (text, conversationId, scope) => {
    const opened = await chatCommandsRef.current?.handoff(text, conversationId, scope);
    if (opened) {
      pendingChatFocus.current = true;
      navigate("chat");
    }
    return !!opened;
  }, [navigate]);

  useEffect(() => {
    const syncRoute = () => {
      const hash = window.location.hash.slice(1);
      const next = nav.some((item) => item.id === hash) ? hash as Page : "chat";
      if (hash === "main") return;
      if (next !== "chat") {
        setChatHistoryOpen(false);
        setChatSearchOpen(false);
        setChatHistoryQuery("");
        setChatAttachmentMenuOpen(false);
      }
      setPage(next);
      setVisited((items) => items.includes(next) ? items : [...items, next]);
    };
    syncRoute();
    window.addEventListener("hashchange", syncRoute);
    return () => window.removeEventListener("hashchange", syncRoute);
  }, []);

  useEffect(() => {
    document.title = `${nav.find((item) => item.id === page)?.label || "Chat"} · Oron`;
    const section = pendingSection.current ? document.getElementById(pendingSection.current) : null;
    const heading = section || mainRef.current?.querySelector<HTMLElement>(".workspace-view:not([hidden]) h1");
    if (page === "chat" && pendingChatFocus.current) {
      chatCommandsRef.current?.focusComposer();
      pendingChatFocus.current = false;
    } else if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    if (section) section.scrollIntoView({ block: "start", behavior: "instant" });
    else window.scrollTo({ top: 0, behavior: "instant" });
    pendingSection.current = undefined;
  }, [page]);

  const refresh = async (quiet = false) => {
    if (!quiet) setLoading(true);
    try {
      let refreshed: State | undefined;
      for (let attempt = 0; attempt < 2 && !refreshed; attempt += 1) {
        const generation = privateContextGeneration();
        const candidate = await request<State>("/api/state");
        if (generation === privateContextGeneration()) refreshed = candidate;
      }
      if (refreshed) setState(refreshed);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load Oron.");
    } finally {
      if (!quiet) setLoading(false);
    }
  };
  useEffect(() => {
    if (initialState || initialError) return;
    let current = true;
    (async () => {
      try {
        let nextState: State | undefined;
        for (let attempt = 0; attempt < 2 && !nextState; attempt += 1) {
          const generation = privateContextGeneration();
          const candidate = await request<State>("/api/state");
          if (generation === privateContextGeneration()) nextState = candidate;
        }
        if (current && nextState) {
          setState(nextState);
          setError(null);
        }
      } catch (e: unknown) {
        if (current) setError(e instanceof Error ? e.message : "Unable to load Oron.");
      } finally {
        if (current) setLoading(false);
      }
    })();
    return () => { current = false; };
  }, [initialState, initialError]);
  const telegramLinked = state?.settings.telegramLinked;
  const hasTelegramToken = state?.settings.hasTelegramToken;
  const telegramMode = state?.settings.telegramMode;
  useEffect(() => {
    if (!telegramLinked || !hasTelegramToken || telegramMode !== "private-polling") return;

    let disposed = false;
    let inFlight = false;
    let timer: number | undefined;
    let nextDelay = 5_000;

    const poll = async () => {
      if (disposed || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      const privateContextAtPollStart = privateContextGeneration();
      try {
        const result = await request<{ processed?: number }>("/api/telegram/poll", { method: "POST", body: "{}" });
        nextDelay = 5_000;
        if (result.processed && result.processed > 0 && privateContextGeneration() === privateContextAtPollStart) {
          const refreshed = await request<State>("/api/state");
          if (!disposed && privateContextGeneration() === privateContextAtPollStart) setState(current => current ? {
            ...current,
            conversations: refreshed.conversations,
            settings: refreshed.settings,
          } : current);
        }
      } catch {
        // Keep polling in the background without turning transient transport errors into repeated alerts.
        nextDelay = 60_000;
      } finally {
        inFlight = false;
        if (!disposed && document.visibilityState === "visible") {
          timer = window.setTimeout(() => { timer = undefined; void poll(); }, nextDelay);
        }
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") {
        if (timer !== undefined) window.clearTimeout(timer);
        timer = undefined;
      } else if (!inFlight && timer === undefined) {
        void poll();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (document.visibilityState === "visible") void poll();
    return () => {
      disposed = true;
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [telegramLinked, hasTelegramToken, telegramMode]);
  useEffect(() => {
    const preference = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => { if (readStoredTheme() === "system") document.documentElement.classList.toggle("dark", preference.matches); };
    preference.addEventListener("change", sync);
    return () => preference.removeEventListener("change", sync);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 3600);
    return () => window.clearTimeout(timer);
  }, [notice]);

  if (loading && !state)
    return (
      <main className="loading-page" role="status">
        <Spinner size={22} />
        Loading your workspace…
      </main>
    );
  if (!state)
    return (
      <main className="loading-page">
        <div className="empty-panel error-page">
          <CircleAlert className="empty-icon" aria-hidden="true" />
          <div>
            <strong>Oron could not load.</strong>
            <p>{error || "Please try again."}</p>
          </div>
          <Button variant="default" size="default" className="primary-button" onClick={() => void refresh()}>
            <RefreshCw size={16} aria-hidden="true" /> Try again
          </Button>
        </div>
      </main>
    );

  const pendingDrafts = state.drafts.filter(
    (d) => d.status === "draft",
  ).length;

  return (
    <div className={`oron-shell exact-ui isolate relative${page === "chat" ? " chat-active" : ""}`}>
      <a className="skip-link" href="#main" onClick={(event) => { event.preventDefault(); mainRef.current?.focus(); }}>
        Skip to content
      </a>
      <ExactSidebar
        items={nav.map(item => ({ ...item, badge: item.id === "drafts" ? pendingDrafts : undefined }))}
        activePage={page}
        onNavigate={id => { const target = nav.find(item => item.id === id); if (target) navigate(target.id); }}
        userName={state.user.name}
        conversations={state.conversations}
        activeConversationId={state.activeConversationId}
        onNewChat={() => { navigate("chat"); chatCommandsRef.current?.newChat(); }}
        onSelectConversation={id => { navigate("chat"); chatCommandsRef.current?.select(id); }}
        onSearchConversations={() => { navigate("chat"); setChatHistoryOpen(true); setChatSearchOpen(true); }}
      />
      <main id="main" className={`main-panel${page === "chat" ? " chat-main-panel" : ""}`} tabIndex={-1} ref={mainRef}>
        <div className="notification-stack">
        {error && (
          <Alert className="notification-toast notification-toast-error" variant="error">
            <CircleAlert size={17} aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
            <AlertAction>
            <Button variant="ghost" size="default" aria-label="Dismiss error" onClick={() => setError(null)}>
              <X size={16} aria-hidden="true" />
            </Button></AlertAction>
          </Alert>
        )}
        {notice && (
          <Alert className="notification-toast notification-toast-success" variant="success" role="status">
            <Check size={17} aria-hidden="true" />
            <AlertDescription>{notice}</AlertDescription><AlertAction>
            <Button variant="ghost" size="default" aria-label="Dismiss notice" onClick={() => setNotice(null)}>
              <X size={16} aria-hidden="true" />
            </Button></AlertAction>
          </Alert>
        )}
        </div>
        <div className={`workspace-view${page === "chat" ? " chat-workspace" : ""}`} hidden={page !== "chat"}>
          <Chat
            active={page === "chat"}
            commandsRef={chatCommandsRef}
            historyOpen={chatHistoryOpen}
            setHistoryOpen={setChatHistoryOpen}
            historySearchOpen={chatSearchOpen}
            setHistorySearchOpen={setChatSearchOpen}
            historyQuery={chatHistoryQuery}
            setHistoryQuery={setChatHistoryQuery}
            attachmentMenuOpen={chatAttachmentMenuOpen}
            setAttachmentMenuOpen={setChatAttachmentMenuOpen}
            state={state}
            initialRenderTime={initialRenderTime}
            onState={updateState}
            onError={setError}
            onNotice={setNotice}
            onNavigate={navigate}
            onRequestRun={setRequestRun}
          />
        </div>
        <Suspense fallback={<div className="chat-load-status" role="status"><Spinner /> Loading page…</div>}>
        {visited.includes("agents") && <div className="workspace-view" hidden={page !== "agents"}><Agents active={page === "agents"} state={state} requestRun={requestRun} onNavigate={navigate} onPrompt={handoffToChat} /></div>}
        {visited.includes("projects") && <div className="workspace-view" hidden={page !== "projects"}><Projects active={page === "projects"} onPrompt={handoffToChat} onOpenWiki={() => { setWikiOpenRequest(value => value + 1); navigate("memory"); }} /></div>}
        {visited.includes("brief") && <div className="workspace-view" hidden={page !== "brief"}><Brief active={page === "brief"} state={state} onState={updateState} onError={setError} onNavigate={navigate} /></div>}
        {visited.includes("drafts") && <div className="workspace-view" hidden={page !== "drafts"}>
          <Drafts
            state={state}
            onState={updateState}
            onError={setError}
            onNotice={setNotice}
          />
        </div>}
        {visited.includes("memory") && <div className="workspace-view" hidden={page !== "memory"}>
          <Memory
            wikiOpenRequest={wikiOpenRequest}
            state={state}
            onState={updateState}
            onError={setError}
            onNotice={setNotice}
            onNavigate={navigate}
          />
        </div>}
        {visited.includes("sources") && <div className="workspace-view" hidden={page !== "sources"}>
          <Sources
            state={state}
            onState={updateState}
            onError={setError}
            onNotice={setNotice}
            onNavigate={navigate}
          />
        </div>}
        {visited.includes("shopping") && <div className="workspace-view" hidden={page !== "shopping"}>
          <Shopping onError={setError} onNotice={setNotice} />
        </div>}
        {visited.includes("settings") && <div className="workspace-view" hidden={page !== "settings"}>
          <Settings
            active={page === "settings"}
            state={state}
            onState={updateState}
            onError={setError}
            onNotice={setNotice}
            theme={theme}
            onTheme={setTheme}
            accent={accent}
            onAccent={setAccent}
            onNavigate={navigate}
          />
        </div>}
        </Suspense>
      </main>
    </div>
  );
}

function Chat({
  active,
  commandsRef,
  historyOpen,
  setHistoryOpen,
  historySearchOpen,
  setHistorySearchOpen,
  historyQuery,
  setHistoryQuery,
  attachmentMenuOpen,
  setAttachmentMenuOpen,
  state,
  initialRenderTime,
  onState,
  onError,
  onNotice,
  onNavigate,
  onRequestRun,
}: {
  active: boolean;
  commandsRef: React.RefObject<ChatCommands | null>;
  historyOpen: boolean;
  setHistoryOpen: (open: boolean) => void;
  historySearchOpen: boolean;
  setHistorySearchOpen: (open: boolean) => void;
  historyQuery: string;
  setHistoryQuery: (query: string) => void;
  attachmentMenuOpen: boolean;
  setAttachmentMenuOpen: (open: boolean) => void;
  state: State;
  initialRenderTime?: number;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
  onNavigate: Navigate;
  onRequestRun: (run: OronWorkspaceRequest) => void;
}) {
  const confirm = useConfirm();
  const agentRuntime = useOronRuntime();
  // Use the server's clock until hydration finishes, then format with the browser clock.
  const displayReferenceTime = useSyncExternalStore(subscribeToRenderTime, browserRenderTime, () => initialRenderTime);
  const [usingAgentRuntime, setUsingAgentRuntime] = useState(false);
  const [message, setMessage] = useState("");
  const [web, setWeb] = useState(false);
  const [strictSources, setStrictSources] = useState(false);
  const [sending, setSending] = useState(false);
  const outgoingRef = useRef<OutgoingTurn[]>([]);
  const [outgoing, setOutgoing] = useState<OutgoingTurn[]>([]);
  const drainingRef = useRef(false);
  // Restored messages wait for an explicit owner choice and do not lock navigation.
  const turnsOutstanding = sending || outgoing.some(item => item.status !== "recovered" && item.status !== "cancelling");
  const [outboxStorage] = useState(indexedDbOutbox);
  const outboxScope = state.user.outboxScope;
  const outboxScopeRef = useRef(outboxScope);
  useLayoutEffect(() => { outboxScopeRef.current = outboxScope; });
  /** Which composer is visible: a chat ID or the landing composer. */
  const activeComposerRef = useRef(state.activeConversationId || "landing");
  useLayoutEffect(() => { activeComposerRef.current = state.activeConversationId || "landing"; });
  const burstConversationRef = useRef<Promise<string> | null>(null);
  const acceptingRef = useRef<Array<{ text: string; files: PendingAttachment[]; composerKey: string }>>([]);
  const acceptChainRef = useRef<Promise<void>>(Promise.resolve());
  const messageRef = useRef(message);
  useLayoutEffect(() => { messageRef.current = message; });
  /** Last known server privacy revision; null while it must be re-read (after a forget). */
  const privacyRevisionRef = useRef<number | null>(state.user.privacyRevision ?? null);
  const latestRef = useRef({ agentRuntime, onRequestRun, onError, onNotice, onState });
  useLayoutEffect(() => { latestRef.current = { agentRuntime, onRequestRun, onError, onNotice, onState }; });
  const [historyMatches, setHistoryMatches] = useState<ConversationSearchMatch[]>([]);
  const [historySearchBusy, setHistorySearchBusy] = useState(false);
  const [historySearchError, setHistorySearchError] = useState("");
  const compactChat = true;
  const [conversationBusy, setConversationBusy] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const drafts = useRef(new Map<string, ComposerDraft>());
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const pendingAttachmentsRef = useRef<PendingAttachment[]>([]);
  const attachmentUrls = useRef(new Set<string>());
  const imagePickerRef = useRef<HTMLInputElement>(null);
  const filePickerRef = useRef<HTMLInputElement>(null);
  const scrollBefore = useRef<{ height: number; top: number } | null>(null);
  const currentConversation = state.conversations.find(chat => chat.id === state.activeConversationId);
  const [promptSearchOpen, setPromptSearchOpen] = useState(false);
  const [skillPickerOpen, setSkillPickerOpen] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [selectedAnswer, setSelectedAnswer] = useState<{ messageId: string; text: string } | null>(null);
  const [sourceIds, setSourceIds] = useState<string[]>(
    state.sources.filter((source) => isSourceEligible(source)).map((s) => s.id),
  );
  const previousReadySources = useRef(sourceIds);
  const [messageCache, setMessageCache] = useState(() => ({
    sourceMessages: state.messages,
    sourceConversationId: state.activeConversationId,
    localMessages: state.messages,
  }));
  let localMessages = messageCache.localMessages;
  if (messageCache.sourceMessages !== state.messages || messageCache.sourceConversationId !== state.activeConversationId) {
    const pendingMessages = messageCache.localMessages.filter((item) =>
        item.conversationId === state.activeConversationId &&
        item.id.startsWith("local-") &&
        !state.messages.some((message) => message.id === item.id),
    );
    localMessages = [...state.messages, ...pendingMessages];
    setMessageCache({
      sourceMessages: state.messages,
      sourceConversationId: state.activeConversationId,
      localMessages,
    });
  }
  const setLocalMessages = (next: Message[] | ((current: Message[]) => Message[])) => {
    setMessageCache((current) => ({
      ...current,
      localMessages: typeof next === "function" ? next(current.localMessages) : next,
    }));
  };
  const effectiveSelectedAnswer = selectedAnswer && localMessages.some((item) => item.id === selectedAnswer.messageId)
    ? selectedAnswer
    : null;
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const historySearchRef = useRef<HTMLInputElement>(null);
  const historyInboxRef = useRef<HTMLElement>(null);
  const historyToggleRef = useRef<HTMLButtonElement>(null);
  const historyReturnFocusRef = useRef<HTMLElement | null>(null);
  const historyCloseRef = useRef<HTMLButtonElement>(null);
  const followBottom = useRef(true);

  const updateAttachments = (items: PendingAttachment[]) => {
    pendingAttachmentsRef.current = items;
    setPendingAttachments(items);
  };
  const releaseAttachments = (items: PendingAttachment[]) => {
    for (const item of items) {
      URL.revokeObjectURL(item.url);
      attachmentUrls.current.delete(item.url);
    }
  };
  useEffect(() => {
    const onPrivateContextForgotten = (event: Event) => {
      const detail = (event as CustomEvent<PrivateContextForgotten>).detail;
      if (!detail) return;
      setLocalMessages((current) => detail.receipt
        ? current.filter((item) => !detail.receipt!.messageIds.includes(item.id) && !detail.receipt!.conversationIds.includes(item.conversationId || ""))
        : []);
      onState((current) => pruneStateAfterForget(current, detail));
      const removedActiveConversation = !detail.receipt || Boolean(state.activeConversationId && detail.receipt.conversationIds.includes(state.activeConversationId));
      if (removedActiveConversation) {
        drafts.current.clear();
        releaseAttachments(pendingAttachmentsRef.current);
        setMessage("");
        updateAttachments([]);
      } else {
        for (const id of detail.receipt?.conversationIds || []) {
          releaseAttachments(drafts.current.get(id)?.attachments || []);
          drafts.current.delete(id);
        }
      }
      // Unsent messages bound to forgotten context are discarded; the in-flight one is checked on completion.
      const discarded = outgoingRef.current.filter(item => item.status !== "running" && (!detail.receipt || (item.conversationId ? detail.receipt.conversationIds.includes(item.conversationId) : removedActiveConversation)));
      if (discarded.length) {
        releaseAttachments(discarded.flatMap(item => item.files));
        outgoingRef.current = outgoingRef.current.filter(item => !discarded.includes(item));
        setOutgoing([...outgoingRef.current]);
        void outboxStorage.remove(discarded.map(item => item.localId)).catch(() => undefined);
        // Cancel server-side too (reserving keys never admitted), so a poll loop or a
        // slower request can never execute a discarded message later.
        for (const item of discarded) if (item.conversationId) void cancelRemoteTurn(item.requestId, item.conversationId);
      }
      // The durable privacy revision moved. Only NEW messages adopt the fresh value;
      // messages accepted earlier keep theirs, so the server refuses them until the
      // owner explicitly retries (which confirms them against the current context).
      privacyRevisionRef.current = null;
      void fetchPrivacyRevision().then(revision => { if (privacyRevisionRef.current === null) privacyRevisionRef.current = revision; });
      if (!detail.receipt || (selectedAnswer && (detail.receipt.messageIds.includes(selectedAnswer.messageId) || detail.receipt.conversationIds.includes(state.activeConversationId || "")))) setSelectedAnswer(null);
      setHistoryMatches([]);
      setHistorySearchError("");
      setHistorySearchBusy(false);
    };
    window.addEventListener("oron:private-context-forgotten", onPrivateContextForgotten);
    return () => window.removeEventListener("oron:private-context-forgotten", onPrivateContextForgotten);
  }, [onState, outboxStorage, selectedAnswer, state.activeConversationId]);
  const addAttachments = (files: File[]) => {
    if (conversationBusy || olderBusy) return;
    const current = pendingAttachmentsRef.current;
    const known = new Set(current.map(item => item.file));
    const added = files.filter(file => {
      if (known.has(file)) return false;
      known.add(file);
      return true;
    });
    if (!added.length) return;
    try {
      validateChatAttachments([...current.map(item => item.file), ...added]);
      const next = added.map(file => {
        const url = URL.createObjectURL(file);
        attachmentUrls.current.add(url);
        return { id: crypto.randomUUID(), name: file.name, mimeType: chatAttachmentMimeType(file.name, file.type)!, size: file.size, file, url };
      });
      updateAttachments([...current, ...next]);
      requestAnimationFrame(() => composerRef.current?.focus());
    } catch (error) {
      onError(error instanceof Error ? error.message : "These files could not be added.");
    }
  };
  const removeAttachment = (id: string) => {
    const current = pendingAttachmentsRef.current;
    releaseAttachments(current.filter(item => item.id === id));
    updateAttachments(current.filter(item => item.id !== id));
    requestAnimationFrame(() => composerRef.current?.focus());
  };
  const pasteAttachments = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.files);
    if (!files.length) for (const item of Array.from(event.clipboardData.items)) {
      if (item.kind === "file") { const file = item.getAsFile(); if (file) files.push(file); }
    }
    if (!files.length) return;
    event.preventDefault();
    if (conversationBusy || olderBusy) return;
    addAttachments(files);
    const pastedText = event.clipboardData.getData("text/plain");
    if (pastedText && !/^file:\/\//i.test(pastedText)) {
      const start = event.currentTarget.selectionStart ?? message.length;
      const end = event.currentTarget.selectionEnd ?? start;
      setMessage(current => current.slice(0, start) + pastedText + current.slice(end));
    }
  };
  useEffect(() => {
    const urls = attachmentUrls.current;
    return () => { for (const url of urls) URL.revokeObjectURL(url); urls.clear(); };
  }, []);

  const dismissHistory = useCallback(() => {
    setHistoryOpen(false);
    setHistorySearchOpen(false);
    setHistoryQuery("");
    requestAnimationFrame(() => {
      const previous = historyReturnFocusRef.current;
      if (previous?.isConnected && previous.getBoundingClientRect().height > 0) previous.focus();
      else if (historyToggleRef.current?.getBoundingClientRect().height) historyToggleRef.current.focus();
      else composerRef.current?.focus();
    });
  }, [setHistoryOpen, setHistoryQuery, setHistorySearchOpen]);


  useEffect(() => {
    if (!historyOpen || !compactChat || !active) return;
    historyReturnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    historyCloseRef.current?.focus();
    const handleDrawerKey = (event: Event) => {
      if (!(event instanceof window.KeyboardEvent)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        dismissHistory();
      } else if (event.key === "Tab") {
        const inbox = historyInboxRef.current;
        const controls = Array.from(inbox?.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), [tabindex='0']") || []).filter(control => control.getBoundingClientRect().height > 0);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (!first || !last) return;
        if (!inbox?.contains(document.activeElement)) {
          event.preventDefault();
          first.focus();
        } else if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", handleDrawerKey);
    return () => window.removeEventListener("keydown", handleDrawerKey);
  }, [historyOpen, compactChat, active, dismissHistory]);

  useEffect(() => {
    if (historySearchOpen) historySearchRef.current?.focus();
  }, [historySearchOpen]);

  useEffect(() => {
    const query = historyQuery.trim();
    if (!active || !historySearchOpen || !query) return;
    let requestCurrent = true;
    const contextGeneration = privateContextGeneration();
    const timer = window.setTimeout(() => {
      setHistorySearchBusy(true);
      setHistorySearchError("");
      void request<{ matches: ConversationSearchMatch[] }>(`/api/conversations/search?q=${encodeURIComponent(query)}`)
        .then((data) => { if (requestCurrent && contextGeneration === privateContextGeneration()) setHistoryMatches(data.matches || []); })
        .catch((error) => { if (requestCurrent && contextGeneration === privateContextGeneration()) setHistorySearchError(error instanceof Error ? error.message : "Message search failed."); })
        .finally(() => { if (requestCurrent) setHistorySearchBusy(false); });
    }, 220);
    return () => { requestCurrent = false; window.clearTimeout(timer); };
  }, [active, historyQuery, historySearchOpen]);
  useEffect(() => {
    const available = state.sources.filter((source) => isSourceEligible(source)).map((source) => source.id);
    const added = available.filter((id) => !previousReadySources.current.includes(id));
    setSourceIds((ids) => [...new Set([...ids.filter((id) => available.includes(id)), ...added])]);
    previousReadySources.current = available;
  }, [state.sources]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || !active) return;
    if (localMessages.length === 0) {
      el.scrollTop = 0;
      scrollBefore.current = null;
    } else if (scrollBefore.current) {
      el.scrollTop = scrollBefore.current.top + el.scrollHeight - scrollBefore.current.height;
      scrollBefore.current = null;
    } else if (followBottom.current) el.scrollTop = el.scrollHeight;
  }, [localMessages, active]);

  const jumpToBottom = () => {
    followBottom.current = true;
    setAtBottom(true);
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };

  const rememberDraft = () => drafts.current.set(state.activeConversationId || "landing", { message, attachments: pendingAttachmentsRef.current });
  const restoreDraft = (id: string) => {
    const draft = drafts.current.get(id);
    setMessage(draft?.message || "");
    updateAttachments(draft?.attachments || []);
  };
  const selectConversation = async (id: string) => {
    if (turnsOutstanding || conversationBusy || olderBusy) return false;
    const contextGeneration = privateContextGeneration();
    rememberDraft();
    setConversationBusy(true);
    try {
      const thread = await request<{ conversation: Conversation; messages: Message[]; olderCursor: string | null }>(`/api/conversations/${encodeURIComponent(id)}`);
      if (contextGeneration !== privateContextGeneration()) return false;
      followBottom.current = true;
      setAtBottom(true);
      setLocalMessages(thread.messages);
      restoreDraft(id);
      onState(current => ({ ...current, activeConversationId: id, messages: thread.messages, olderCursor: thread.olderCursor }));
      setHistoryOpen(false);
      setHistorySearchOpen(false);
      setHistoryQuery("");
      requestAnimationFrame(() => composerRef.current?.focus());
      return true;
    } catch (e) { onError(e instanceof Error ? e.message : "This chat could not be opened."); return false; }
    finally { setConversationBusy(false); }
  };
  /** Show the landing composer (no chat selected) so an unbound restored message can be
   * resumed or discarded there. Nothing is sent, created or re-keyed: a journal entry whose
   * conversation binding never persisted keeps conversationId null until persistIdentity succeeds. */
  const openLandingComposer = () => {
    if (conversationBusy || olderBusy) return;
    rememberDraft();
    followBottom.current = true;
    setAtBottom(true);
    setLocalMessages([]);
    restoreDraft("landing");
    setHistoryOpen(false);
    setHistorySearchOpen(false);
    setHistoryQuery("");
    onState(current => ({ ...current, activeConversationId: null, messages: [], olderCursor: null }));
    requestAnimationFrame(() => composerRef.current?.focus());
  };
  const newConversation = async () => {
    if (turnsOutstanding || conversationBusy || olderBusy) return;
    rememberDraft();
    setConversationBusy(true);
    try {
      const chat = await request<Conversation>("/api/conversations", { method: "POST", body: "{}" });
      followBottom.current = true;
      setAtBottom(true);
      setLocalMessages([]);
      setMessage("");
      updateAttachments([]);
      setHistoryOpen(false);
      setHistorySearchOpen(false);
      setHistoryQuery("");
      onState(current => ({ ...current, conversations: [chat, ...current.conversations], activeConversationId: chat.id, messages: [], olderCursor: null }));
      requestAnimationFrame(() => composerRef.current?.focus());
    } catch (e) { onError(e instanceof Error ? e.message : "A new chat could not be created."); }
    finally { setConversationBusy(false); }
  };
  const deleteConversation = async (chat: Conversation) => {
    if (turnsOutstanding || conversationBusy || olderBusy || !(await confirm(`Delete “${chat.title}” and its messages? Saved memory and sources are kept.`))) return;
    setConversationBusy(true);
    try {
      await request(`/api/conversations/${encodeURIComponent(chat.id)}`, { method: "DELETE" });
      for (const item of outgoingRef.current.filter(entry => entry.conversationId === chat.id)) { releaseAttachments(item.files); removeOutgoing(item.localId); }
      releaseAttachments(drafts.current.get(chat.id)?.attachments || []);
      drafts.current.delete(chat.id);
      const remaining = state.conversations.filter(item => item.id !== chat.id);
      if (state.activeConversationId === chat.id) {
        const next = remaining[0];
        followBottom.current = true;
        setAtBottom(true);
        setLocalMessages([]);
        setMessage("");
        releaseAttachments(pendingAttachmentsRef.current);
        updateAttachments([]);
        onState(current => ({ ...current, conversations: current.conversations.filter(item => item.id !== chat.id), activeConversationId: null, messages: [], olderCursor: null }));
        onNotice("Chat deleted.");
        if (next) {
          try {
            const contextGeneration = privateContextGeneration();
            const thread = await request<{ messages: Message[]; olderCursor: string | null }>(`/api/conversations/${encodeURIComponent(next.id)}`);
            if (contextGeneration !== privateContextGeneration()) return;
            setLocalMessages(thread.messages);
            restoreDraft(next.id);
            onState(current => ({ ...current, activeConversationId: next.id, messages: thread.messages, olderCursor: thread.olderCursor }));
          } catch { onError("Chat deleted. The next chat could not be opened; choose a conversation from Messages."); }
        }
      } else onState(current => ({ ...current, conversations: current.conversations.filter(item => item.id !== chat.id) }));
      if (state.activeConversationId !== chat.id) onNotice("Chat deleted.");
    } catch (e) { onError(e instanceof Error ? e.message : "This chat could not be deleted."); }
    finally { setConversationBusy(false); }
  };
  const loadChats = async () => {
    if (!state.conversationCursor || conversationBusy) return;
    const contextGeneration = privateContextGeneration();
    setConversationBusy(true);
    try {
      const page = await request<{ conversations: Conversation[]; nextCursor: string | null }>(`/api/conversations?cursor=${encodeURIComponent(state.conversationCursor)}`);
      if (contextGeneration !== privateContextGeneration()) return;
      onState(current => ({ ...current, conversations: [...current.conversations, ...page.conversations.filter(chat => !current.conversations.some(item => item.id === chat.id))], conversationCursor: page.nextCursor }));
    } catch (e) { onError(e instanceof Error ? e.message : "Older chats could not be loaded."); }
    finally { setConversationBusy(false); }
  };
  const loadMessages = async () => {
    if (!state.activeConversationId || !state.olderCursor || olderBusy || turnsOutstanding || conversationBusy) return;
    const contextGeneration = privateContextGeneration();
    setOlderBusy(true);
    try {
      const thread = await request<{ messages: Message[]; olderCursor: string | null }>(`/api/conversations/${encodeURIComponent(state.activeConversationId)}?before=${encodeURIComponent(state.olderCursor)}`);
      if (contextGeneration !== privateContextGeneration()) return;
      const el = scrollRef.current;
      if (el) scrollBefore.current = { height: el.scrollHeight, top: el.scrollTop };
      followBottom.current = false;
      const merged = [...thread.messages, ...localMessages];
      setLocalMessages(merged);
      onState(current => ({ ...current, messages: merged, olderCursor: thread.olderCursor }));
    } catch (e) { onError(e instanceof Error ? e.message : "Earlier messages could not be loaded."); }
    finally { setOlderBusy(false); }
  };
  const publishOutgoing = () => setOutgoing([...outgoingRef.current]);
  const updateOutgoing = (localId: string, patch: Partial<OutgoingTurn>) => {
    outgoingRef.current = outgoingRef.current.map(item => item.localId === localId ? { ...item, ...patch } : item);
    publishOutgoing();
  };
  const findOutgoing = (localId: string) => outgoingRef.current.find(item => item.localId === localId);
  /** Still owned by this tab and not being discarded: the only state allowed to transmit or write results. */
  const sendableOutgoing = (localId: string) => { const item = findOutgoing(localId); return isSendable(item) ? item : undefined; };
  /** Removes a message locally and from the journal (only once nothing can still run it). */
  const removeOutgoing = (localId: string) => {
    outgoingRef.current = outgoingRef.current.filter(entry => entry.localId !== localId);
    publishOutgoing();
    void outboxStorage.remove([localId]).catch(() => undefined);
  };
  /**
   * Discard with a durable cancel intent. The journal copy is first replaced by a
   * content-free, never-resumable intent; only then is content hidden and the server
   * asked to cancel (which reserves the key even if the request was never admitted).
   * The intent stays until the server confirms cancellation or a committed outcome.
   * If neither the intent can be stored nor the server reached, the original message
   * stays visible but blocked (never sent) with an accurate failure — no durable claim.
   * `keepFiles`: the files moved to the composer (Edit), so their URLs stay alive.
   */
  const cancelOutgoing = async (localId: string, keepFiles = false) => {
    const found = findOutgoing(localId);
    if (!found) return;
    // Discard wins synchronously over any in-flight Retry/Resume/drain, whatever happens next:
    // the message leaves every sendable state before the first await.
    updateOutgoing(localId, { discarded: true, retryToken: undefined, status: "cancelling", retry: false });
    const item = findOutgoing(localId) ?? found;
    const dropFiles = () => { if (!keepFiles) releaseAttachments(item.files); };
    if (discardMode(item) === "unbound") {
      // The journal never recorded a conversation for this message (a binding whose
      // persistIdentity failed is still null on disk), so it was never sent: only the
      // stored copy must go. Hide it (and release its files) only once that copy is
      // durably removed or replaced by a content-free intent under its DURABLE identity;
      // otherwise keep it visible, blocked and honestly reported. A server answer cannot
      // stand in for that write: reload recovery of an unbound entry never asks the server.
      const scope = outboxScopeRef.current;
      const outcome = scope ? await discardUnbound(outboxStorage, outboxRecord({ ...item, conversationId: item.durableConversationId, status: "cancelling" }, scope)) : "removed";
      if (!findOutgoing(localId)) return;
      const view = unboundDiscardView(outcome);
      // Every storage write failed: no reload-proof guarantee is possible, so say so plainly.
      if (!view.hide) { updateOutgoing(localId, { error: view.error }); return; }
      dropFiles();
      removeOutgoing(localId);
      // Defensive only: reserve the key server-side if a chat was created in memory.
      if (item.conversationId) void cancelRemoteTurn(item.requestId, item.conversationId);
      return;
    }
    // Durably bound (the journal names this chat), so the request may have been sent:
    // the server's cancellation outcome is authoritative for this key.
    const boundConversationId = item.durableConversationId!;
    const scope = outboxScopeRef.current;
    let intentStored = !scope;
    if (scope) {
      try { await outboxStorage.update([outboxRecord({ ...item, status: "cancelling" }, scope)]); intentStored = true; }
      catch { intentStored = false; }
    }
    if (!findOutgoing(localId)) return;
    if (intentStored) { dropFiles(); updateOutgoing(localId, { status: "cancelling", text: "", files: [], error: undefined, retry: false }); }
    else updateOutgoing(localId, { status: "cancelling", retry: false, error: "Discarding: this browser could not save the discard, so the message stays here, blocked, until the server confirms it." });
    const result = await cancelRemoteTurn(item.requestId, boundConversationId);
    if (!findOutgoing(localId)) return;
    if (!result.ok) {
      updateOutgoing(localId, { error: intentStored
        ? "The discard is not confirmed yet (offline or server error). This message will not be sent; retry the discard."
        : "The discard could not be saved in this browser or confirmed by the server. The message is blocked and will not be sent; retry the discard." });
      return;
    }
    if (!intentStored) dropFiles();
    if (result.status === "succeeded") {
      // It committed before the cancel arrived: show the saved answer in its own chat
      // if it is still valid now (revision read after the status response).
      const response = await fetchTurnStatus(item.requestId, boundConversationId);
      const revisionAfter = await fetchPrivacyRevision();
      if (findOutgoing(localId) && response?.status === "succeeded" && response.privacyRevision === revisionAfter) applyRecoveredReceipt({ ...item, conversationId: boundConversationId, files: [] }, response as unknown as ChatResult);
      else removeOutgoing(localId);
      latestRef.current.onNotice("That message had already been answered before it was discarded.");
      return;
    }
    if (result.status === "unknown") latestRef.current.onNotice("A discarded message may already have been saved. Check the conversation.");
    removeOutgoing(localId);
  };
  /** Stores identity changes (conversation binding, deliberate new key, revision) before
   * they can be sent. Rejects on storage failure so the caller holds the message. */
  const persistIdentity = async (localIds: string[]) => {
    if (!outboxScope || !localIds.length) return;
    // A discarded message's journal copy belongs to its cancel intent; never overwrite it.
    const items = outgoingRef.current.filter(entry => localIds.includes(entry.localId) && !entry.discarded);
    if (!items.length) return;
    try { await outboxStorage.update(items.map(item => outboxRecord(item, outboxScope))); }
    catch (error) { throw new OronRunError(`${error instanceof Error ? error.message : "Browser storage failed."} The message was held and not sent.`, "storage_failed"); }
    outgoingRef.current = outgoingRef.current.map(entry => localIds.includes(entry.localId) ? { ...entry, durableConversationId: entry.conversationId } : entry);
  };
  /** A burst typed on the landing screen creates exactly one conversation, and every
   * bound message's journal copy names it before any of them is sent. */
  const resolveConversation = async (item: OutgoingTurn) => {
    let conversationId = findOutgoing(item.localId)?.conversationId ?? item.conversationId;
    if (!conversationId) {
      if (!burstConversationRef.current) {
        burstConversationRef.current = request<Conversation>("/api/conversations", { method: "POST", body: "{}" }).then(chat => {
          drafts.current.delete("landing");
          // Open the new chat only if the owner is still on the landing composer.
          latestRef.current.onState(current => ({ ...current, conversations: [chat, ...current.conversations], ...(current.activeConversationId === null && activeComposerRef.current === "landing" ? { activeConversationId: chat.id } : {}) }));
          return chat.id;
        });
      }
      try { conversationId = await burstConversationRef.current; } catch (error) { burstConversationRef.current = null; throw error; }
      const bound = conversationId;
      outgoingRef.current = outgoingRef.current.map(entry => entry.conversationId === null ? { ...entry, conversationId: bound, draftKey: bound } : entry);
      publishOutgoing();
    }
    await persistIdentity(outgoingRef.current.filter(entry => entry.conversationId && entry.conversationId !== entry.durableConversationId).map(entry => entry.localId));
    return conversationId;
  };
  /** Sends one accepted message; returns "stop" when later messages must wait for the owner. */
  const dispatchTurn = async (item: OutgoingTurn): Promise<"done" | "stop"> => {
    const { agentRuntime: runtime, onRequestRun: reportRun, onError: reportError, onNotice: notify } = latestRef.current;
    let conversationId: string | null = item.conversationId;
    let workspaceRequest: OronWorkspaceRequest | undefined;
    try {
      conversationId = await resolveConversation(item);
      if (!sendableOutgoing(item.localId)) return "done";
      updateOutgoing(item.localId, { status: "running", conversationId, error: undefined });
      const useAgent = !item.files.length && runtime.ready;
      workspaceRequest = { id: crypto.randomUUID(), conversationId, objective: item.text || item.files.map(file => file.name).join(", "), status: "running", startedAt: Date.now(), transport: useAgent ? "agent" : "native" };
      reportRun(workspaceRequest);
      setUsingAgentRuntime(useAgent);
      let result: ChatResult | null = null;
      for (let attempt = 0; !result; attempt += 1) {
        // Discarded or forgotten while waiting: never transmit again.
        const live = sendableOutgoing(item.localId);
        if (!live) return "done";
        try {
          result = useAgent
            ? await runtime.run({ message: item.text, conversationId, web: item.web, ...(item.sourceIds ? { sourceIds: item.sourceIds } : {}), attemptId: live.requestId, privacyRevision: live.privacyRevision, ...(live.retry ? { retryFailed: true } : {}) })
            : await submitNativeTurn({ requestId: live.requestId, text: item.text, web: item.web, ...(item.sourceIds ? { sourceIds: item.sourceIds } : {}), files: item.files, privacyRevision: live.privacyRevision, retry: live.retry }, conversationId);
        } catch (error) {
          // The server durably holds this request behind an earlier turn: poll with the same key.
          if (error instanceof OronRunError && POLL_TURN_CODES.has(error.code || "") && attempt < MAX_TURN_POLLS) {
            if (!sendableOutgoing(item.localId)) return "done";
            updateOutgoing(item.localId, { status: "queued", retry: false });
            await new Promise(resolve => setTimeout(resolve, 1500));
            if (!sendableOutgoing(item.localId)) return "done";
            updateOutgoing(item.localId, { status: "running" });
            continue;
          }
          throw error;
        }
      }
      if (!result) throw new Error("Your message was not sent.");
      if (!sendableOutgoing(item.localId)) return "done";
      // Post-arrival authority for both transports, ALWAYS: a success held in transit can be
      // invalidated without any privacy-revision change (a source refresh, a cited memory
      // update) or by a forget in another session. The canonical receipt is re-read for the
      // same request key — its full source/memory/evidence validation runs server-side — and
      // the privacy revision is read after it; nothing is regenerated.
      const scopeAtArrival = outboxScopeRef.current;
      const generationAtArrival = privateContextGeneration();
      const confirmed = await fetchTurnStatus(item.requestId, conversationId);
      const delivery = deliveredResultDecision(result.id, confirmed, await fetchPrivacyRevision());
      if (!sendableOutgoing(item.localId) || outboxScopeRef.current !== scopeAtArrival) return "done";
      if (delivery === "drop") {
        releaseAttachments(item.files);
        removeOutgoing(item.localId);
        notify("That reply’s sources or memories changed or were removed before it could be shown, so it was left out of this chat.");
        reportRun({ ...workspaceRequest, status: "failed", finishedAt: Date.now() });
        return "done";
      }
      if (delivery === "unverified" || privateContextGeneration() !== generationAtArrival) {
        // Kept out of local state; same request key, never regenerated. "Check again" (or a
        // reload) reconciles it through the recovery path.
        updateOutgoing(item.localId, { status: "recovered", unverified: true, error: "Oron received a reply but could not confirm it is still available. Check again to show it." });
        reportRun({ ...workspaceRequest, status: "failed", finishedAt: Date.now() });
        return "done";
      }
      const receipt = confirmed as unknown as Partial<ChatResult>;
      result = { ...result, reply: receipt.reply ?? result.reply, conversation: receipt.conversation ?? result.conversation, actionIds: receipt.actionIds ?? result.actionIds, venueResearch: receipt.venueResearch ?? result.venueResearch, privacyRevision: receipt.privacyRevision };
      let user: Message = { id: result.userId, role: "user", content: item.text, conversationId, attachments: result.attachments || [], createdAt: result.createdAt - 1 };
      let assistant: Message = { actionIds: result.actionIds, venueResearch: result.venueResearch, id: result.id, role: "assistant", content: result.reply, conversationId, createdAt: result.createdAt };
      let savedConversation = result.conversation;
      if (privateContextGeneration() !== item.privateContextAtSubmit) {
        let canonical: { conversation: Conversation; messages: Message[] } | null = null;
        for (let attempt = 0; attempt < 2 && !canonical; attempt += 1) {
          const generationAtCheck = privateContextGeneration();
          try {
            const snapshot = await request<{ conversation: Conversation; messages: Message[] }>(
              `/api/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(result.id)}?userId=${encodeURIComponent(result.userId)}`,
            );
            if (privateContextGeneration() !== generationAtCheck) continue;
            if (snapshot.messages.length === 2 && snapshot.messages[0]?.id === result.userId && snapshot.messages[0]?.role === "user" && snapshot.messages[1]?.id === result.id && snapshot.messages[1]?.role === "assistant" && snapshot.messages.every((entry) => entry.conversationId === conversationId)) {
              canonical = snapshot;
            }
          } catch {
            if (privateContextGeneration() !== generationAtCheck) continue;
            break;
          }
        }
        if (!canonical) {
          const removedIds = [result.userId, result.id];
          setLocalMessages((items) => items.filter((entry) => !removedIds.includes(entry.id)));
          latestRef.current.onState((current) => ({ ...current, messages: current.messages.filter((entry) => !removedIds.includes(entry.id)) }));
          drafts.current.delete(item.draftKey);
          drafts.current.delete(conversationId);
          releaseAttachments(item.files);
          removeOutgoing(item.localId);
          notify("That reply was removed with its private context. Oron could not verify it, so it was left out of this chat.");
          reportRun({ ...workspaceRequest, status: "failed", finishedAt: result.createdAt });
          return "done";
        }
        [user, assistant] = canonical.messages as [Message, Message];
        savedConversation = canonical.conversation;
      }
      // Results belong to their own chat: never inject them into another active chat.
      if (activeComposerRef.current === conversationId) setLocalMessages(items => [...items.filter(entry => entry.id !== user.id && entry.id !== assistant.id), user, assistant]);
      if (result.actionIds?.length) window.dispatchEvent(new Event("oron-action-created"));
      latestRef.current.onState(current => ({
        ...current,
        messages: current.activeConversationId === conversationId ? [...current.messages.filter(entry => entry.id !== user.id && entry.id !== assistant.id), user, assistant] : current.messages,
        conversations: [savedConversation, ...current.conversations.filter(chat => chat.id !== savedConversation.id)],
      }));
      drafts.current.delete(item.draftKey);
      drafts.current.delete(conversationId);
      releaseAttachments(item.files);
      removeOutgoing(item.localId);
      reportRun({ ...workspaceRequest, status: "succeeded", finishedAt: Date.now(), messageId: result.id });
      return "done";
    } catch (e) {
      if (workspaceRequest) reportRun({ ...workspaceRequest, status: "failed", finishedAt: Date.now() });
      if (!sendableOutgoing(item.localId)) return "done";
      const reason = e instanceof Error ? e.message : "Your message was not sent.";
      const code = e instanceof OronRunError ? e.code : e instanceof TypeError ? "connection_interrupted" : undefined;
      const forgets = privateContextGeneration() === item.privateContextAtSubmit ? [] : privateContextEventsSince(item.privateContextAtSubmit);
      const contextForgotten = forgets === null || Boolean(forgets?.some((detail) => {
        if (!detail.receipt) return true;
        return Boolean(conversationId && detail.receipt.conversationIds.includes(conversationId)) ||
          [...item.conversationMessageIds].some((id) => detail.receipt!.messageIds.includes(id));
      }));
      if (contextForgotten) {
        drafts.current.delete(item.draftKey);
        if (conversationId) drafts.current.delete(conversationId);
        void cancelOutgoing(item.localId);
        reportError(`${reason} The conversation’s private context was removed, so this message and its attachments were discarded.`);
        return "done";
      }
      // The key is kept: Retry re-sends this same key, so a saved answer is replayed, never regenerated.
      updateOutgoing(item.localId, { status: "failed", error: reason, failureCode: code, retry: false });
      outgoingRef.current = outgoingRef.current.map(entry => entry.status === "waiting" ? { ...entry, status: "held" } : entry);
      publishOutgoing();
      reportError(code === "storage_failed" ? reason : code === "privacy_changed" ? `${reason} Retry confirms it against the current context.` : `${reason} Retry uses this same message key, so a saved answer is replayed rather than generated again.`);
      return "stop";
    }
  };
  const drainOutgoing = async () => {
    if (drainingRef.current) return;
    drainingRef.current = true;
    setSending(true);
    try {
      for (;;) {
        const next = nextDispatchable(outgoingRef.current);
        if (!next || await dispatchTurn(next) === "stop") break;
      }
    } finally {
      drainingRef.current = false;
      if (!outgoingRef.current.some(item => item.conversationId === null)) burstConversationRef.current = null;
      setSending(false);
    }
  };
  const resumeHeld = (includeRecovered = false) => {
    outgoingRef.current = outgoingRef.current.map(item => !item.discarded && (item.status === "held" || (includeRecovered && item.status === "recovered" && !item.unconfirmed && !item.unverified)) ? { ...item, status: "waiting", error: undefined } : item);
    publishOutgoing();
    void drainOutgoing();
  };
  /** Explicit owner Retry. The same key is reused (a saved answer replays; a definitely
   * failed turn re-queues with its action dedupe). Only a cancelled/privacy-changed key
   * gets a new one, stored durably before it can be sent. */
  const retryOutgoing = async (localId: string) => {
    const start = findOutgoing(localId);
    if (!start || start.status !== "failed" || start.discarded || start.retryToken) return;
    // Claim the message for this attempt synchronously; after EVERY await the exact
    // attempt must still own a failed, undiscarded message, or it stops silently.
    const token = crypto.randomUUID();
    updateOutgoing(localId, { retryToken: token });
    const owned = () => { const item = findOutgoing(localId); return retryStillEligible(item, token) ? item : undefined; };
    const revision = await fetchPrivacyRevision();
    const item = owned();
    if (!item) return;
    if (revision === null) { updateOutgoing(localId, { retryToken: undefined }); onError("Oron could not check the current private context. Try again shortly."); return; }
    const newKey = item.failureCode === "privacy_changed" || item.failureCode === "attempt_unavailable";
    updateOutgoing(localId, { privacyRevision: revision, ...(newKey ? { requestId: crypto.randomUUID() } : {}), retry: !newKey, privateContextAtSubmit: privateContextGeneration() });
    try { await persistIdentity([localId]); }
    catch (error) {
      if (owned()) { updateOutgoing(localId, { retryToken: undefined, error: error instanceof Error ? error.message : "Browser storage failed." }); onError(error instanceof Error ? error.message : "Browser storage failed."); }
      return;
    }
    if (!owned()) return; // Discarded while storing: the discard's cancel intent governs.
    updateOutgoing(localId, { status: "waiting", retryToken: undefined, error: undefined, failureCode: undefined });
    onError("");
    resumeHeld();
  };
  const discardOutgoing = (localId: string, restore = false) => {
    const item = findOutgoing(localId);
    if (!item) return;
    if (item.status === "cancelling") { void cancelOutgoing(localId); return; } // Retry the pending discard.
    if (restore) {
      if (messageRef.current.trim() || pendingAttachmentsRef.current.length) { onError("Send or clear the current draft before editing this message."); return; }
      // Move text/files into the composer first; the files' preview URLs stay alive there.
      setMessage(item.text);
      updateAttachments([...pendingAttachmentsRef.current, ...item.files]);
      requestAnimationFrame(() => composerRef.current?.focus());
    }
    void cancelOutgoing(localId, restore);
    onError("");
    resumeHeld();
  };
  const applyRecoveredReceipt = (item: OutgoingTurn, result: ChatResult) => {
    const conversationId = item.conversationId!;
    // The canonical saved prompt (a content-free discard intent no longer holds the text).
    const user: Message = { id: result.userId, role: "user", content: typeof (result as ChatResult & { userContent?: unknown }).userContent === "string" ? (result as ChatResult & { userContent: string }).userContent : item.text, conversationId, attachments: result.attachments || [], createdAt: result.createdAt - 1 };
    const assistant: Message = { actionIds: result.actionIds, venueResearch: result.venueResearch, id: result.id, role: "assistant", content: result.reply, conversationId, createdAt: result.createdAt };
    latestRef.current.onState(current => ({
      ...current,
      conversations: [result.conversation, ...current.conversations.filter(chat => chat.id !== result.conversation.id)],
      messages: current.activeConversationId === conversationId ? [...current.messages.filter(entry => entry.id !== user.id && entry.id !== assistant.id), user, assistant] : current.messages,
    }));
    releaseAttachments(item.files);
    removeOutgoing(item.localId);
    latestRef.current.onNotice("A reply saved before the page closed was restored.");
  };
  /** Reconcile restored messages with the server. The privacy revision is read AFTER
   * each status response, and every application is fenced by account scope and local
   * forget generation, so a forget elsewhere can never be undone by a late response.
   * Content stays hidden (unverified) until this check permits disclosure. */
  const reconcileRecovered = async (localIds: string[]) => {
    const scope = outboxScopeRef.current;
    for (const localId of localIds) {
      const item = findOutgoing(localId);
      if (!item || item.status !== "recovered") continue;
      const generation = privateContextGeneration();
      const response = item.conversationId ? await fetchTurnStatus(item.requestId, item.conversationId) : null;
      const revisionAfter = await fetchPrivacyRevision();
      if (outboxScopeRef.current !== scope || privateContextGeneration() !== generation) continue;
      const current = findOutgoing(localId);
      if (!current || current.status !== "recovered" || current.discarded) continue;
      const decision = recoveryDecision(current, response, revisionAfter);
      if (decision.kind === "apply") applyRecoveredReceipt(current, decision.receipt as unknown as ChatResult);
      else if (decision.kind === "drop") { void cancelOutgoing(localId); latestRef.current.onNotice(decision.reason); }
      else if (decision.kind === "unconfirmed") updateOutgoing(localId, { unconfirmed: true, unverified: false, error: decision.reason });
      else if (decision.kind === "unverified") updateOutgoing(localId, { unverified: true, error: decision.reason });
      else updateOutgoing(localId, { unverified: false, retry: decision.retry, error: undefined });
    }
  };
  /** Resume restored messages of ONE chat (the one whose control was used), in their
   * original order and with their original keys; other chats' entries are untouched. */
  const resumeRecovered = async (conversationId: string | null) => {
    const eligible = () => outgoingRef.current.filter(item => item.status === "recovered" && !item.discarded && item.conversationId === conversationId && !item.unconfirmed && !item.unverified).map(item => item.localId);
    // Re-validate right before sending: context may have changed since the page loaded.
    await reconcileRecovered(eligible());
    const ids = eligible();
    outgoingRef.current = outgoingRef.current.map(item => ids.includes(item.localId) ? { ...item, status: "waiting", error: undefined } : item);
    publishOutgoing();
    onError("");
    void drainOutgoing();
  };
  const recoveredScope = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!outboxScope || recoveredScope.current === outboxScope) return;
    if (recoveredScope.current !== undefined) {
      // The account scope changed while Chat stayed mounted: drop every prior-scope
      // message, file and pending acceptance locally. In-flight callbacks are fenced
      // by the scope/liveness checks, so none of them can write into this session.
      releaseAttachments(outgoingRef.current.flatMap(item => item.files));
      outgoingRef.current = [];
      acceptingRef.current = [];
      burstConversationRef.current = null;
      privacyRevisionRef.current = state.user.privacyRevision ?? null;
      setOutgoing([]);
    }
    recoveredScope.current = outboxScope;
    const scope = outboxScope;
    void (async () => {
      let records: OutboxRecord[];
      try { records = await loadOutbox(outboxStorage, scope); } catch { latestRef.current.onError("Oron could not read this browser’s unsent-message store."); return; }
      if (outboxScopeRef.current !== scope || !records.length) return;
      const generation = privateContextGeneration();
      const restored: OutgoingTurn[] = records.map(record => ({
        localId: record.localId, requestId: record.requestId, conversationId: record.conversationId, durableConversationId: record.conversationId, text: record.text, web: record.web,
        ...(record.sourceIds ? { sourceIds: record.sourceIds } : {}), draftKey: record.draftKey, createdAt: record.createdAt, privacyRevision: record.privacyRevision,
        // Content stays hidden until the server check; a pending discard is never resumable.
        status: restoredStatus(record), unverified: !record.cancelRequested, privateContextAtSubmit: generation, conversationMessageIds: new Set<string>(),
        files: record.files.map(file => {
          const blob = file.blob instanceof File ? file.blob : new File([file.blob], file.name, { type: file.mimeType });
          const url = URL.createObjectURL(blob);
          attachmentUrls.current.add(url);
          return { id: file.id, name: file.name, mimeType: file.mimeType, size: file.size, file: blob, url };
        }),
      }));
      outgoingRef.current = [...restored, ...outgoingRef.current];
      setOutgoing([...outgoingRef.current]);
      for (const item of restored.filter(entry => entry.status === "cancelling")) void cancelOutgoing(item.localId);
      await reconcileRecovered(restored.filter(entry => entry.status === "recovered").map(item => item.localId));
    })();
    // Runs once per authenticated owner scope; helpers read live state through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outboxScope, outboxStorage]);
  /** Accepts a message only after its journal copy is stored. Acceptance is serialized
   * (submission order), the same composer contents cannot be accepted twice while
   * pending, and only what was accepted is removed from a possibly newer composer. */
  const send = (submittedText: string) => {
    const value = submittedText.trim();
    const files = [...pendingAttachmentsRef.current];
    if ((!value && !files.length) || conversationBusy || olderBusy) return Promise.resolve();
    // Duplicate Enter on the same composer contents while the first save is pending is one
    // message; identical text from a different chat's composer is a different message.
    const composerKey = state.activeConversationId || "landing";
    if (acceptingRef.current.some(pending => pending.composerKey === composerKey && pending.text === value && pending.files.length === files.length && pending.files.every((file, index) => file === files[index]))) return Promise.resolve();
    if (outgoingRef.current.length + acceptingRef.current.length >= MAX_OUTGOING_TURNS) { onError("Wait for Oron to catch up before sending more messages."); return Promise.resolve(); }
    const snapshot = { text: value, files, composerKey };
    acceptingRef.current = [...acceptingRef.current, snapshot];
    const conversationId = state.activeConversationId;
    const scopeAtSubmit = outboxScope;
    const item: OutgoingTurn = {
      localId: `local-${crypto.randomUUID()}`, requestId: crypto.randomUUID(), conversationId, durableConversationId: conversationId, text: value, files,
      web: strictSources ? false : web, ...(strictSources ? { sourceIds: [...sourceIds] } : {}), draftKey: conversationId || "landing",
      status: "waiting", privacyRevision: privacyRevisionRef.current ?? -1,
      privateContextAtSubmit: privateContextGeneration(),
      conversationMessageIds: new Set(state.messages.filter((entry) => entry.conversationId === conversationId).map((entry) => entry.id)),
      // This callback is invoked by an explicit submit event, never during render.
      // eslint-disable-next-line react-hooks/purity
      createdAt: Date.now(),
    };
    const accept = async () => {
      try {
        const revision = privacyRevisionRef.current ?? await fetchPrivacyRevision();
        if (revision === null) throw new Error("Oron could not confirm the current private context, so the message was not sent. Your draft is unchanged.");
        privacyRevisionRef.current = revision;
        item.privacyRevision = revision;
        // The journal copy (with the owner-wide bound checked atomically) precedes acceptance.
        if (outboxScope) await outboxStorage.add(outboxRecord(item, outboxScope), OUTBOX_LIMIT);
      } catch (error) {
        onError(error instanceof OutboxLimitError ? error.message : error instanceof Error && error.message.includes("private context") ? error.message : "This browser could not keep a recovery copy of your message (storage may be full or blocked), so it was not sent. Your draft is unchanged.");
        return;
      } finally {
        acceptingRef.current = acceptingRef.current.filter(pending => pending !== snapshot);
      }
      // Re-check validity after the asynchronous write: an account change or a forget
      // affecting this chat while storing must not resurrect an obsolete message.
      const forgets = privateContextGeneration() === item.privateContextAtSubmit ? [] : privateContextEventsSince(item.privateContextAtSubmit);
      const invalidated = outboxScopeRef.current !== scopeAtSubmit || forgets === null || Boolean(forgets?.some(detail => !detail.receipt || (conversationId ? detail.receipt.conversationIds.includes(conversationId) : activeComposerRef.current === "landing") || [...item.conversationMessageIds].some(id => detail.receipt!.messageIds.includes(id))));
      if (invalidated) {
        void outboxStorage.remove([item.localId]).catch(() => undefined);
        releaseAttachments(files.filter(file => !pendingAttachmentsRef.current.includes(file)));
        onError("The private context or account changed while this message was being saved, so it was not sent.");
        return;
      }
      onError("");
      followBottom.current = true;
      setAtBottom(true);
      // Remove only what this message took, and only from the composer it came from:
      // another chat's identical text, newer typing and newly added files stay.
      if (activeComposerRef.current === composerKey) {
        if (messageRef.current.trim() === value) setMessage("");
        updateAttachments(pendingAttachmentsRef.current.filter(file => !files.includes(file)));
      } else {
        const savedDraft = drafts.current.get(composerKey);
        if (savedDraft) {
          const remaining = { message: savedDraft.message.trim() === value ? "" : savedDraft.message, attachments: savedDraft.attachments.filter(file => !files.includes(file)) };
          if (!remaining.message && !remaining.attachments.length) drafts.current.delete(composerKey); else drafts.current.set(composerKey, remaining);
        }
      }
      setAttachmentMenuOpen(false);
      item.status = outgoingRef.current.some(entry => entry.status === "failed" || entry.status === "held") ? "held" : "waiting";
      outgoingRef.current = [...outgoingRef.current, item];
      publishOutgoing();
      void drainOutgoing();
    };
    acceptChainRef.current = acceptChainRef.current.then(accept, accept);
    return acceptChainRef.current;
  };

  const applySuggestion = useCallback((text: string) => {
    setMessage(text);
    composerRef.current?.focus();
  }, []);

  const handoffTask = async (text: string, conversationId?: string, scope?: TaskScope): Promise<boolean> => {
    if (turnsOutstanding || conversationBusy || olderBusy) { onError("Wait for the current request before opening another task."); return false; }
    const targetId = conversationId || state.activeConversationId;
    const targetDraft = targetId && targetId !== state.activeConversationId ? drafts.current.get(targetId) : { message, attachments: pendingAttachmentsRef.current };
    if (text && (targetDraft?.attachments.length || (targetDraft?.message.trim() && targetDraft.message.trim() !== text.trim()))) {
      onError("That chat has an unsent draft. Open it to review the draft before adding this answer.");
      return false;
    }
    if (conversationId && !await selectConversation(conversationId)) return false;
    if (text) {
      if (scope) { setStrictSources(scope.sourceIds !== null); setSourceIds(scope.sourceIds ?? state.sources.filter(isSourceEligible).map(source => source.id)); setWeb(scope.sourceIds !== null ? false : scope.web); }
      setMessage(text);
    }
    requestAnimationFrame(() => composerRef.current?.focus());
    return true;
  };

  useLayoutEffect(() => {
    commandsRef.current = { newChat: () => { void newConversation(); }, select: id => { void selectConversation(id); }, prompt: applySuggestion, focusComposer: () => composerRef.current?.focus(), handoff: handoffTask };
    return () => { commandsRef.current = null; };
  });

  const captureAnswerSelection = useCallback(() => {
    const selection = window.getSelection();
    const text = selection?.toString().trim() || "";
    const answerRoot = (node: Node | null) => {
      const element = node instanceof Element ? node : node?.parentElement || null;
      return element?.closest<HTMLElement>("[data-answer-message-id]") || null;
    };
    const anchor = answerRoot(selection?.anchorNode || null);
    const focus = answerRoot(selection?.focusNode || null);
    const messageId = anchor?.dataset.answerMessageId;
    if (!text || !messageId || anchor !== focus) {
      setSelectedAnswer(null);
      return;
    }
    const item = localMessages.find((message) => message.id === messageId);
    const reply = item && readReply(item.content);
    if (!reply || !normalizeSelectionText(replyText(reply)).includes(normalizeSelectionText(text))) {
      setSelectedAnswer(null);
      return;
    }
    setSelectedAnswer((current) => current?.messageId === messageId && current.text === text ? current : { messageId, text });
  }, [localMessages]);

  useEffect(() => {
    document.addEventListener("selectionchange", captureAnswerSelection);
    return () => document.removeEventListener("selectionchange", captureAnswerSelection);
  }, [captureAnswerSelection]);

  const answerTarget = useCallback((messageId: string, reply: Reply) => effectiveSelectedAnswer?.messageId === messageId ? effectiveSelectedAnswer.text : replyText(reply), [effectiveSelectedAnswer]);

  const prepareAnswerFollowUp = useCallback((messageId: string, reply: Reply, intent: "refine" | "shorten") => {
    setMessage(`${intent === "shorten" ? "Make this more concise" : "Refine this"}:\n\n${answerTarget(messageId, reply)}`);
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [answerTarget]);

  const copyAnswer = useCallback(async (messageId: string, reply: Reply) => {
    const selected = effectiveSelectedAnswer?.messageId === messageId;
    const text = selected ? effectiveSelectedAnswer.text : replyText(reply, true);
    try {
      await navigator.clipboard.writeText(text);
      onNotice(selected ? "Selected text copied." : "Answer and sources copied.");
    } catch {
      onError("Could not copy the answer. Select and copy the text instead.");
    }
  }, [effectiveSelectedAnswer, onError, onNotice]);

  const correctAnswerMemory = useCallback((messageId: string) => {
    const detail = {messageId};
    try {
      sessionStorage.setItem("oron:memory-correction", JSON.stringify(detail));
    } catch {
      onError("The correction could not be opened. Choose Memory, then Proposals to select this answer.");
      return;
    }
    window.dispatchEvent(new CustomEvent("oron:memory-correction", {detail}));
    onNavigate("memory", "proposals");
  }, [onError, onNavigate]);

  const lastAssistantId = localMessages.findLast(message => message.role !== "user")?.id;
  const actionReviewMessages = useMemo(() => {
    const latest = new Map<string, string>();
    for (const item of localMessages) {
      if (item.role === "user" || !item.actionIds?.length || !readReply(item.content)) continue;
      for (const actionId of item.actionIds) latest.set(actionId, item.id);
    }
    return latest;
  }, [localMessages]);
  const renderedMessages = useMemo(() => localMessages.map((item, index) => {
    const stamp = formatStamp(item.createdAt, displayReferenceTime);
    const reply = readReply(item.content);
    const sameRoleBefore = localMessages[index - 1]?.role === item.role;
    const sameRoleAfter = localMessages[index + 1]?.role === item.role;
    const turnGroup = sameRoleBefore ? (sameRoleAfter ? "middle" : "last") : (sameRoleAfter ? "first" : "single");
    const showAvatar = !sameRoleAfter;
    return (
      <ChatMessage align={item.role === "user" ? "end" : "start"} data-turn-group={turnGroup} key={item.id}>
        <MessageAvatar aria-hidden={!showAvatar}>{showAvatar ? (item.role === "user" ? <Avatar><AvatarFallback>{state.user.name.slice(0, 1).toUpperCase()}</AvatarFallback></Avatar> : <OronAvatar />) : null}</MessageAvatar>
        <MessageContent>
          <MessageHeader className="visually-hidden"><strong>{item.role === "user" ? state.user.name : "Oron"}</strong></MessageHeader>
          <Bubble variant={item.role === "user" ? "tinted" : "ghost"} align={item.role === "user" ? "end" : "start"}>
            <BubbleContent data-answer-message-id={item.role !== "user" && reply ? item.id : undefined}>
              {!!item.attachments?.length && <div className="chat-upload-list">{item.attachments.map((file) => <Attachment className="chat-upload-card" key={file.id}>
                <a href={file.url} download={isChatImage(file.mimeType) ? undefined : file.name} target={isChatImage(file.mimeType) ? "_blank" : undefined} rel="noreferrer" aria-label={`${isChatImage(file.mimeType) ? "Open" : "Download"} ${file.name}`}>
                  <AttachmentMedia variant={isChatImage(file.mimeType) ? "image" : "icon"}>{isChatImage(file.mimeType) ? <img src={file.url} alt="" loading="lazy" /> : <FileText aria-hidden="true" />}</AttachmentMedia>
                  <AttachmentContent><AttachmentTitle title={file.name}>{file.name}</AttachmentTitle><AttachmentDescription>{fileSize(file.size)}</AttachmentDescription></AttachmentContent>
                </a>
              </Attachment>)}</div>}
              {reply ? <ReplyCard reply={reply} showSources={false} showFollowUp={item.id !== lastAssistantId || !!item.questionDismissedAt} /> : plainText(item.content) ? <p>{plainText(item.content)}</p> : null}
              {reply?.followUp && !item.questionDismissedAt && item.id === lastAssistantId && <ExactQuestion key={item.id} question={reply.followUp} disabled={sending} onAnswer={value => { if (value) applySuggestion(value); else requestAnimationFrame(() => composerRef.current?.focus()); }} />}
            </BubbleContent>
          </Bubble>
          {item.role !== "user" && reply && <>
            {item.compositionParentId&&<Link href="/compositions">Review combined task</Link>}
            {[...new Set(item.actionIds)].filter(id => actionReviewMessages.get(id) === item.id).map(id => <ChatActionCard actionId={id} key={id} />)}
            {reply.computerJobId && <ComputerJobCard key={reply.computerJobId} jobId={reply.computerJobId} />}
            {item.id===lastAssistantId && reply.callHandoff && <ReviewedCallLink {...reply.callHandoff} />}
            <ExactSources sources={reply.sources || []} />
            {item.venueResearch?.accounting && <details aria-label="Venue lookup receipt"><summary>Venue lookup receipt</summary><dl>{venueReceiptRows(item.venueResearch).map(row => <div key={row.label}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl></details>}
          </>}
          <MessageFooter className="chat-message-footer">
            <time className="chat-message-time" dateTime={toDate(item.createdAt)?.toISOString()} title={stamp.full}>{stamp.short}</time>
            {item.role !== "user" && reply && <div className="agent-answer-controls" onMouseDown={(event) => { if (window.getSelection()?.toString()) event.preventDefault(); }}>
              {effectiveSelectedAnswer?.messageId === item.id && <span className="agent-answer-target">Selected text</span>}
              <AgentAnswerActions onRefine={() => prepareAnswerFollowUp(item.id, reply, "refine")} onShorten={() => prepareAnswerFollowUp(item.id, reply, "shorten")} onCopy={() => void copyAnswer(item.id, reply)} onCorrectMemory={item.id.startsWith("local-") ? undefined : () => correctAnswerMemory(item.id)} />
            </div>}
          </MessageFooter>
        </MessageContent>
      </ChatMessage>
    );
  }), [actionReviewMessages, applySuggestion, copyAnswer, correctAnswerMemory, displayReferenceTime, effectiveSelectedAnswer, lastAssistantId, localMessages, prepareAnswerFollowUp, sending, state.user.name]);

  const empty = localMessages.length === 0;
  const chatTitle = currentConversation?.title && currentConversation.title !== "New chat" ? currentConversation.title : "Oron";
  const visibleConversations = state.conversations.filter(chat => `${chat.title} ${chat.preview}`.toLowerCase().includes(historyQuery.trim().toLowerCase()));
  return (
    <div className={`chat-window${historyOpen ? " is-history-open" : ""}`} data-agent-transport={agentRuntime.ready ? "copilotkit" : "native"}>
      <aside className="chat-inbox" id="chat-inbox" ref={historyInboxRef} role={compactChat && historyOpen ? "dialog" : undefined} aria-modal={compactChat && historyOpen ? true : undefined} aria-label="Messages">
        <div className="chat-inbox-header">
          {historySearchOpen ? (
            <Input ref={historySearchRef} value={historyQuery} onChange={event => { const query = event.target.value; setHistoryQuery(query); setHistoryMatches([]); setHistorySearchError(""); setHistorySearchBusy(Boolean(query.trim())); }} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setHistorySearchOpen(false); setHistoryQuery(""); setHistoryMatches([]); setHistorySearchBusy(false); setHistorySearchError(""); historyCloseRef.current?.focus(); } }} aria-label="Search conversations" placeholder="Search messages…" />
          ) : <h2>Messages</h2>}
          <ButtonGroup className="chat-inbox-header__actions" aria-label="Conversation controls">
            <Button variant="ghost" size="icon-sm" className="chat-inbox-search" aria-label={historySearchOpen ? "Close conversation search" : "Search conversations"} aria-expanded={historySearchOpen} onClick={() => { setHistorySearchOpen(!historySearchOpen); setHistoryQuery(""); setHistoryMatches([]); setHistorySearchBusy(false); setHistorySearchError(""); }}>{historySearchOpen ? <X aria-hidden="true" /> : <Search aria-hidden="true" />}</Button>
            <Button variant="ghost" size="icon-sm" ref={historyCloseRef} className="chat-inbox-close" aria-label="Close conversation list" onClick={dismissHistory}><X aria-hidden="true" /></Button>
          </ButtonGroup>
        </div>
        <div className="chat-inbox-list" aria-label="Your conversations">
          {historySearchOpen && historyQuery.trim() ? <>
            {historySearchBusy && <p className="chat-search-status" role="status">Searching full message history…</p>}
            {historySearchError && <p className="chat-search-status chat-search-error" role="alert">{historySearchError}</p>}
            {!historySearchBusy && !historySearchError && historyMatches.map((match) => (
              <Button key={`${match.conversation.id}-${match.message.id}`} variant="ghost" className="chat-search-result" disabled={conversationBusy || turnsOutstanding || olderBusy} onClick={() => void selectConversation(match.conversation.id)}>
                <strong>{match.conversation.title}</strong>
                <span>{match.snippet}</span>
                <small>{match.message.role === "assistant" ? "Oron" : "You"} · {formatClock(match.message.createdAt)}</small>
              </Button>
            ))}
            {!historySearchBusy && !historySearchError && !historyMatches.length && <div className="chat-inbox-empty"><MessageCircle aria-hidden="true" /><span>No matching messages.</span></div>}
          </> : <>
          {visibleConversations.map((chat, index) => (
            <div className="chat-inbox-row" key={chat.id}>
              <Button
                variant="ghost"
                className="chat-conversation-select"
                aria-current={chat.id === state.activeConversationId ? "page" : undefined}
                title={chat.title}
                disabled={conversationBusy || turnsOutstanding || olderBusy}
                onClick={() => void selectConversation(chat.id)}
              >
                <span className="chat-list-avatar" data-tone={index % 6} aria-hidden="true">{chat.title.trim().slice(0, 1).toUpperCase() || "O"}</span>
                <span className="chat-row-copy">
                  <span className="chat-row-title"><strong>{chat.title}</strong><time title={formatStamp(chat.updatedAt).full}>{formatClock(chat.updatedAt)}</time></span>
                  <small>{chat.preview || (chat.messageCount ? `${chat.messageCount} messages` : "No messages yet")}</small>
                </span>
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="chat-row-delete"
                aria-label={`Delete chat ${chat.title}`}
                title={`Delete ${chat.title}`}
                disabled={conversationBusy || turnsOutstanding || olderBusy}
                onClick={() => void deleteConversation(chat)}
              ><Trash2 aria-hidden="true" /></Button>
            </div>
          ))}
          {!visibleConversations.length && <div className="chat-inbox-empty"><MessageCircle aria-hidden="true" /><span>{historyQuery ? "No matching conversations." : "Your conversations will appear here."}</span></div>}
          {state.conversationCursor && !historyQuery && <Button variant="ghost" size="sm" className="chat-load-older" disabled={conversationBusy} onClick={() => void loadChats()}>{conversationBusy ? "Loading…" : "Load older messages"}</Button>}
          </>}
        </div>
        <div className="chat-inbox-footer">
          <Button variant="outline" className="chat-new-button" onClick={() => void newConversation()} disabled={turnsOutstanding || conversationBusy || olderBusy}><Plus aria-hidden="true" /><span>New chat</span></Button>
        </div>
      </aside>
      {historyOpen && <button className="chat-history-scrim" aria-label="Close conversation list" tabIndex={-1} onClick={dismissHistory} />}
      <section className="chat-page" inert={compactChat && historyOpen ? true : undefined}>
      <header className="chat-head">
        <div className="chat-heading">
          <Button variant="ghost" size="icon-sm" ref={historyToggleRef} className="chat-history-toggle" aria-label={historyOpen ? "Close conversation list" : "Show conversation list"} aria-expanded={historyOpen} aria-controls="chat-inbox" onClick={() => setHistoryOpen(true)}><PanelLeft aria-hidden="true" /></Button>
          <span className="chat-head-avatar"><OronAvatar /></span>
          <span className="chat-heading-copy"><Popover><h1><PopoverTrigger render={<button type="button" className="chat-title-button" />} aria-label={`View full chat title: ${chatTitle}`}>{chatTitle}</PopoverTrigger></h1><PopoverPopup className="chat-title-details"><p>{chatTitle}</p></PopoverPopup></Popover></span>
        </div>
        <div className="chat-head-actions">
          <Button variant="ghost" size="icon-sm" className={web && !strictSources ? "chat-icon-button chat-web-button is-selected" : "chat-icon-button chat-web-button"} title="Toggle web search" aria-label="Web search" aria-pressed={web && !strictSources} disabled={strictSources} onClick={() => setWeb(value => !value)}><Globe2 aria-hidden="true" /><span>Web</span></Button>
          <Button variant="ghost" size="icon-sm" className="chat-icon-button chat-source-button" title="Browse sources" aria-label="Browse sources" onClick={() => onNavigate("sources")}><Archive aria-hidden="true" /></Button>
          <Popover>
            <PopoverTrigger render={<Button variant="ghost" size="icon-sm" className="chat-icon-button" aria-label="Chat actions" title="Chat actions" />}><MoreHorizontal aria-hidden="true" /></PopoverTrigger>
            <PopoverPopup align="end" className="chat-workspace-menu">
              <span className="chat-menu-label">Conversation</span>
              <Button variant="ghost" disabled={turnsOutstanding || conversationBusy || olderBusy} onClick={() => void newConversation()}><Plus aria-hidden="true" /><span>New chat</span></Button>
              {currentConversation && <Button variant="ghost" className="chat-menu-delete" disabled={turnsOutstanding || conversationBusy || olderBusy} onClick={() => void deleteConversation(currentConversation)}><Trash2 aria-hidden="true" /><span>Delete chat</span></Button>}
            </PopoverPopup>
          </Popover>
        </div>
      </header>

      <div className="chat-scroller">
        <div
          className="conversation"
          role="log"
          aria-label="Conversation"
          aria-live="polite"
          tabIndex={0}
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            const near = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
            followBottom.current = near;
            setAtBottom(near);
          }}
        >
          <div className={`conversation-inner chat-thread ${empty ? "is-empty" : ""}`}>
            {conversationBusy && <div className="chat-load-status" role="status"><Spinner /> Loading chats…</div>}
            {state.olderCursor && <Button variant="outline" size="sm" className="chat-load-earlier" onClick={() => void loadMessages()} disabled={olderBusy || turnsOutstanding}>{olderBusy ? "Loading…" : "Load earlier messages"}</Button>}
            {empty && !conversationBusy && (
              <div className="empty-chat">
                <div className="empty-chat-heading"><OronAvatar /><h2>What’s the move{state.user.name ? `, ${state.user.name.split(" ")[0]}` : ""}?</h2></div>
                <AgentPromptCards items={starterPrompts.slice(0, 4).map(({ label, preview, prompt, icon: Icon }) => ({
                  label,
                  description: preview,
                  icon: (props) => <Icon size={16} {...props} />,
                  onSelect: () => applySuggestion(prompt),
                }))} />
                <div className="chat-context">
                  <Popover open={promptSearchOpen} onOpenChange={setPromptSearchOpen}><PopoverTrigger render={<Button variant="ghost" size="sm" />}><Search aria-hidden="true" />Find a prompt</PopoverTrigger><PopoverPopup className="w-80 p-0"><Command items={starterPrompts.map(item => item.label)}><CommandInput aria-label="Search starting prompts" placeholder="Find a starting point…" /><CommandEmpty>No matching prompts.</CommandEmpty><CommandList>{(label: string) => <CommandItem key={label} value={label} onClick={() => { const item = starterPrompts.find(item => item.label === label); if (item) applySuggestion(item.prompt); setPromptSearchOpen(false); }}>{label}</CommandItem>}</CommandList></Command></PopoverPopup></Popover>
                  <Button variant="ghost" size="default" onClick={() => onNavigate("sources")}><Archive size={15} aria-hidden="true" />{state.sources.length ? `${state.sources.length} connected ${state.sources.length === 1 ? "source" : "sources"}` : "Add your first source"}</Button>
                  <Button variant="ghost" size="default" onClick={() => onNavigate("memory")}><BookOpen size={15} aria-hidden="true" />{state.memories.length ? `${state.memories.length} saved ${state.memories.length === 1 ? "memory" : "memories"}` : "Tell Oron about you"}</Button>
                </div>
              </div>
            )}
            {renderedMessages}
            {(() => {
              // Messages of other chats (or of a not-yet-created landing chat) stay there; never shown here.
              const elsewhere = outgoing.filter(item => item.conversationId !== state.activeConversationId);
              if (!elsewhere.length) return null;
              const target = elsewhere[0].conversationId;
              // An unbound entry (its chat was never durably created) lives on the landing
              // composer; opening a NEW chat would never show it.
              return <div className="chat-load-status" role="status">{elsewhere.length} unsent {elsewhere.length === 1 ? "message belongs" : "messages belong"} to {target ? "another chat" : "the new-chat screen"}. <Button variant="ghost" size="sm" onClick={() => { if (target) void selectConversation(target); else openLandingComposer(); }}>{target ? "Open that chat" : "Open new-chat screen"}</Button></div>;
            })()}
            {outgoing.filter(item => item.conversationId === state.activeConversationId).map(item => {
              // Restored content stays undisclosed until the server privacy check permits it.
              const hidden = contentHidden(item);
              return (
              <ChatMessage align="end" key={item.localId}>
                <MessageAvatar><Avatar><AvatarFallback>{state.user.name.slice(0, 1).toUpperCase()}</AvatarFallback></Avatar></MessageAvatar>
                <MessageContent>
                  <Bubble variant="default" align="end">
                    <BubbleContent>
                      {!hidden && !!item.files.length && <div className="chat-upload-list">{item.files.map(file => <Attachment className="chat-upload-card" key={file.id}>
                        <AttachmentMedia variant={isChatImage(file.mimeType) ? "image" : "icon"}>{isChatImage(file.mimeType) ? <img src={file.url} alt="" /> : <FileText aria-hidden="true" />}</AttachmentMedia>
                        <AttachmentContent><AttachmentTitle title={file.name}>{file.name}</AttachmentTitle><AttachmentDescription>{fileSize(file.size)}</AttachmentDescription></AttachmentContent>
                      </Attachment>)}</div>}
                      {hidden ? <p className="chat-turn-placeholder">{item.status === "cancelling" ? "An unchecked unsent message is being discarded; its content stays hidden." : "An unsent message is being checked with Oron before it is shown."}</p> : item.text && <p>{item.text}</p>}
                      <span className="chat-turn-status" data-status={item.status} role="status">{outgoingLabel[item.status]}{(item.status === "failed" || item.status === "recovered" || item.status === "cancelling") && item.error ? `: ${item.error}` : ""}</span>
                      {item.status === "recovered" && <div className="chat-turn-actions">
                        {!item.unconfirmed && !item.unverified && <Button variant="ghost" size="sm" onClick={() => void resumeRecovered(item.conversationId)}><RefreshCw size={14} aria-hidden="true" />Resume</Button>}
                        {item.unverified && <Button variant="ghost" size="sm" onClick={() => void reconcileRecovered([item.localId])}><RefreshCw size={14} aria-hidden="true" />Check again</Button>}
                        <Button variant="ghost" size="sm" onClick={() => discardOutgoing(item.localId)}><X size={14} aria-hidden="true" />Discard</Button>
                      </div>}
                      {item.status === "cancelling" && item.error && <div className="chat-turn-actions">
                        <Button variant="ghost" size="sm" onClick={() => discardOutgoing(item.localId)}><X size={14} aria-hidden="true" />Retry discard</Button>
                      </div>}
                      {item.status === "failed" && !item.discarded && <div className="chat-turn-actions">
                        <Button variant="ghost" size="sm" onClick={() => void retryOutgoing(item.localId)}><RefreshCw size={14} aria-hidden="true" />Retry</Button>
                        {!outgoing.some(entry => entry.status === "held") && <Button variant="ghost" size="sm" onClick={() => discardOutgoing(item.localId, true)}><FilePenLine size={14} aria-hidden="true" />Edit</Button>}
                        <Button variant="ghost" size="sm" onClick={() => discardOutgoing(item.localId)}><X size={14} aria-hidden="true" />Discard</Button>
                      </div>}
                    </BubbleContent>
                  </Bubble>
                </MessageContent>
              </ChatMessage>
              );
            })}
            {outgoing.some(item => item.status === "running" || item.status === "queued") && (
              <ChatMessage><MessageAvatar><OronAvatar /></MessageAvatar><MessageContent><ExactThinking busy label={outgoing.some(item => item.status === "queued") ? outgoingLabel.queued : usingAgentRuntime ? agentRuntime.activity.at(-1)?.label || "Starting your request" : "Preparing your answer"} steps={usingAgentRuntime ? agentRuntime.activity : [{ id: "request", label: outgoing.some(item => item.status === "queued") ? outgoingLabel.queued : "Waiting for the answer", status: "pending" }]} /></MessageContent></ChatMessage>
            )}
            <div ref={bottomRef} />
          </div>
        </div>
        {!atBottom && !empty && (
          <Button variant="ghost" size="icon"
            className="scroll-bottom"
            onClick={jumpToBottom}
            aria-label="Jump to the newest message"
          >
            <ArrowDown size={16} aria-hidden="true" />
          </Button>
        )}
      </div>

      <div className="composer-wrap">
        <input ref={imagePickerRef} type="file" multiple hidden accept={CHAT_ATTACHMENT_MIME_TYPES.filter(isChatImage).join(",")} disabled={conversationBusy} onChange={event => { const files = Array.from(event.currentTarget.files || []); event.currentTarget.value = ""; addAttachments(files); }} />
        <input ref={filePickerRef} type="file" multiple hidden accept={CHAT_ATTACHMENT_ACCEPT} disabled={conversationBusy} onChange={event => { const files = Array.from(event.currentTarget.files || []); event.currentTarget.value = ""; addAttachments(files); }} />
        <AgentComposerFrame
          attachments={pendingAttachments.length > 0 ? <>
            <div className="composer-attachment-list" aria-label="Files ready to send">
            {pendingAttachments.map(item => <Attachment key={item.id} className="composer-attachment" state="idle">
              <AttachmentMedia variant={isChatImage(item.mimeType) ? "image" : "icon"}>{isChatImage(item.mimeType) ? <img src={item.url} alt="" /> : <FileText aria-hidden="true" />}</AttachmentMedia>
              <AttachmentContent><AttachmentTitle title={item.name}>{item.name}</AttachmentTitle><AttachmentDescription>{fileSize(item.size)}</AttachmentDescription></AttachmentContent>
              <Button variant="ghost" size="icon" type="button" className="composer-remove-attachment" aria-label={`Remove ${item.name}`} onClick={() => removeAttachment(item.id)}><X aria-hidden="true" /></Button>
            </Attachment>)}
            </div>
            <span className="visually-hidden" role="status">{pendingAttachments.length} {pendingAttachments.length === 1 ? "attachment" : "attachments"} ready to send.</span>
          </> : undefined}
          controls={<p className="composer-caption">{strictSources ? <span className="composer-scope-status">Selected sources only · {sourceIds.length} {sourceIds.length === 1 ? "source" : "sources"}</span> : pendingAttachments.length > 0 ? <span className="composer-scope-status">{pendingAttachments.length} {pendingAttachments.length === 1 ? "attachment" : "attachments"} ready to send</span> : null}<span className="composer-keyboard-help"><kbd>Enter</kbd> send · <kbd>Shift</kbd> + <kbd>Enter</kbd> newline</span></p>}
        >
        <OronCopilotComposer value={message} onChange={setMessage} onSend={send}
          onPaste={pasteAttachments} textareaRef={composerRef}
          busy={conversationBusy || olderBusy || outgoing.length >= MAX_OUTGOING_TURNS} hasAttachments={pendingAttachments.length > 0}
          footerControl={<div className="composer-skill-controls">
            <Popover open={skillPickerOpen} onOpenChange={setSkillPickerOpen}><PopoverTrigger render={<Button variant="ghost" size="sm" />} className="composer-skills-control" aria-label="Choose a skill" disabled={sending || conversationBusy}>Skills <ChevronDown size={12} aria-hidden="true" /></PopoverTrigger><PopoverPopup side="top" align="start" className="composer-skills-popover"><Command items={ORON_SKILLS.map(skill => skill.title)}><CommandInput aria-label="Search skills" placeholder="Choose a skill…" /><CommandEmpty>No matching skills.</CommandEmpty><CommandList>{(title: string) => { const skill = ORON_SKILLS.find(item => item.title === title)!; const available = (!skill.requiresSources || state.sources.some(isSourceEligible)) && (!skill.requiresGmail || (state.settings.googleConnected && state.settings.googleLiveStatus !== "needs_attention" && state.sources.some(source => source.provider === "gmail" && isSourceEligible(source)))) && (state.status.openai || !!skill.page); return <CommandItem key={title} value={title} disabled={!available} onClick={() => { if (skill.page) onNavigate(skill.page); else applySuggestion(skill.prompt || ""); setSkillPickerOpen(false); }}><skill.icon size={16} aria-hidden="true" /><span><strong>{title}</strong><small>{available ? skill.detail : skill.requiresGmail ? "Connect Gmail to use this skill." : skill.requiresSources ? "Add an available source first." : "Finish model setup first."}</small></span></CommandItem>; }}</CommandList></Command><Button variant="ghost" onClick={() => { setSkillPickerOpen(false); onNavigate("agents"); }}>All skills and activity <ArrowUpRight size={14} /></Button></PopoverPopup></Popover>
          </div>}
          addControl={
          <Popover open={attachmentMenuOpen} onOpenChange={setAttachmentMenuOpen}>
            <PopoverTrigger render={<Button variant="ghost" size="icon" />} className="composer-source-control" title="Add files or choose context" aria-label={`Add files or choose context${strictSources ? "; strict source mode on" : ""}`} disabled={conversationBusy || olderBusy}><Plus size={20} aria-hidden="true" /></PopoverTrigger>
            <PopoverPopup side="top" align="start" className="composer-add-menu source-popover">
              <div className="composer-add-actions">
                <Button variant="ghost" type="button" disabled={pendingAttachments.length >= MAX_CHAT_ATTACHMENTS} onClick={() => { setAttachmentMenuOpen(false); imagePickerRef.current?.click(); }}><ImagePlus aria-hidden="true" />Add images</Button>
                <Button variant="ghost" type="button" disabled={pendingAttachments.length >= MAX_CHAT_ATTACHMENTS} onClick={() => { setAttachmentMenuOpen(false); filePickerRef.current?.click(); }}><FileText aria-hidden="true" />Add files</Button>
              </div>
              <p className="composer-file-help">Up to {MAX_CHAT_ATTACHMENTS} files · {MAX_CHAT_ATTACHMENT_BYTES / (1024 * 1024)} MB each · {MAX_CHAT_ATTACHMENT_TOTAL_BYTES / (1024 * 1024)} MB total</p>
              <label className="strict-source-toggle"><Checkbox checked={strictSources} onCheckedChange={(checked) => { const enabled = checked === true; setStrictSources(enabled); if (enabled) setWeb(false); }} /><span><strong>Use only selected sources</strong><small>Selected sources and files attached now are the only private context. Earlier uploads and other saved context are excluded, as is web search.</small></span></label>
              {state.sources.length > 0 ? <>
                <AgentContextCards
                  items={state.sources.map((source) => ({
                    id: source.id,
                    title: source.title,
                    meta: source.provider,
                    status: source.accessStatus === "revoked" ? "Access revoked" : source.status,
                    selected: sourceIds.includes(source.id),
                    disabled: !isSourceEligible(source),
                  }))}
                  onToggle={(id) => setSourceIds((ids) => ids.includes(id) ? ids.filter((sourceId) => sourceId !== id) : [...new Set([...ids, id])])}
                  onSelectAvailable={() => setSourceIds(state.sources.filter((source) => isSourceEligible(source)).map((source) => source.id))}
                  onClear={() => setSourceIds([])}
                />
              </> : <div className="source-selection-empty"><p>No saved sources are connected. Files attached now remain available as task input.</p></div>}
              <Button variant="ghost" type="button" className="composer-manage-sources" onClick={() => { setAttachmentMenuOpen(false); onNavigate("sources"); }}><Archive aria-hidden="true" />{state.sources.length ? "Manage sources" : "Connect a source"}</Button>
            </PopoverPopup>
          </Popover>}
        />
        </AgentComposerFrame>
        <span className="visually-hidden" id="composer-help">Enter to send. Paste images or files here, or use the plus button to add them.</span>
      </div>
      </section>
    </div>
  );
}
