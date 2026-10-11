"use client";
import { Form } from "@/components/ui/form";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import OronModelMetrics from "./oron-model-metrics";
import { normalizeAssistantReply } from "@/lib/oron/format";
import { isSourceEligible } from "@/lib/oron/knowledge";

import {
  Archive,
  ArrowDown,
  ArrowDownToLine,
  Bell,
  BookOpen,
  CalendarDays,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  Cpu,
  FilePenLine,
  FileText,
  GitBranch,
  Globe2,
  KeyRound,
  Link2,
  Lightbulb,
  ImagePlus,
  MessageCircle,
  MoreHorizontal,
  Monitor,
  Moon,
  Palette,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  ShoppingBag,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import {
  FormEvent,
  ClipboardEvent,
  lazy,
  Suspense,
  KeyboardEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Wiki from "./oron-wiki";
import { GoogleConnection, GoogleSources, DraftGenerator } from "./oron-connections";
import { PromptHint, usePageMotion } from "./oron-motion";
import { PageIllustration, EmptyState, ConfirmProvider, useConfirm } from "./oron-ui";
import { OronMark, OronAvatar } from "@/components/oron/marks";
import { SourceStatus } from "@/components/oron/source-status";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Message as ChatMessage, MessageAvatar, MessageContent, MessageHeader } from "@/components/ui/message";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Attachment, AttachmentMedia, AttachmentContent, AttachmentTitle, AttachmentDescription } from "@/components/ui/attachment";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, Radio } from "@/components/ui/radio-group";
import { Popover, PopoverTrigger, PopoverPopup } from "@/components/ui/popover";
import { Command, CommandInput, CommandList, CommandEmpty, CommandItem } from "@/components/ui/command";
import { InputGroup } from "@/components/ui/input-group";
import { SidebarProvider, Sidebar, SidebarContent, SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuItem, SidebarMenuButton } from "@/components/ui/sidebar";
import { Alert, AlertDescription, AlertAction } from "@/components/ui/alert";
import { Spinner as CossSpinner } from "@/components/ui/spinner";
import StatusMark from "@/components/react-bits/StatusMark";
const RubberSegment = lazy(() => import("@/components/react-bits/RubberSegment"));
const SourceBrowser = lazy(() => import("./oron-source-browser"));
import { IconStack } from "@/components/reui/icon-stack";

import type { Conversation } from "@/lib/oron/conversations";
import { CHAT_ATTACHMENT_ACCEPT, CHAT_ATTACHMENT_MIME_TYPES, MAX_CHAT_ATTACHMENTS, MAX_CHAT_ATTACHMENT_BYTES, MAX_CHAT_ATTACHMENT_TOTAL_BYTES, chatAttachmentMimeType, isChatImage, validateChatAttachments, type ChatAttachment } from "@/lib/oron/attachment-types";

type Page = "chat" | "brief" | "drafts" | "memory" | "sources" | "settings";
type Theme = "system" | "light" | "dark";
type AccentSet = "aurora" | "tide" | "citrus" | "slate";
type StateUpdater = (update: State | ((current: State) => State)) => void;
type Navigate = (page: Page, section?: string) => void;
type Source = {
  id: string;
  provider: string;
  title: string;
  url?: string;
  status: string;
  expiresAt?: number | string | null;
  updatedAt?: string | number;
  syncedAt?: string | number;
  syncError?: string;
  coverage?: string;
  documentCount?: number;
  partial?: boolean;
  accessStatus?: string;
};
type FollowUp = {
  id: string;
  title: string;
  detail?: string;
  dueAt?: string | number;
  kind: "followup" | "watch";
  status: "active" | "snoozed" | "dismissed" | "stopped" | "completed";
  snoozedUntil?: string | number;
  sourceUrl?: string;
};
type LearningVersion = { version: number; definition: { title?: string } };
type LearningSnapshot = {
  outcomes: { id: string; objective: string; result: string; observableResult: string }[];
  proposals: { id: string; definition: { title: string; template: string }; outcomeIds: string[]; sourceIds: string[]; status: string; evaluation?: { passed: boolean; pass5: number; runs: { fixtureId: string; run: number; passed: boolean }[] } | null }[];
  skills: { id: string; version: number; status: string; definition: { title: string; capabilities?: string[] }; privileges?: string[]; versions?: LearningVersion[] }[];
  versions?: { skillId: string; version: number; definition: { title?: string } }[];
  engine?: string;
};
type ConversationSearchMatch = {
  message: Message;
  conversation: Conversation;
  snippet: string;
};
type IntegrationCheck = { provider: string; status: "connected" | "not_connected" | "needs_attention"; detail: string };
type Memory = { id: string; title: string; content: string };
type DraftField = { label: string; value: string };
type Draft = {
  id: string;
  title: string;
  url: string;
  fields: DraftField[];
  status: string;
  capability?: string;
  manualFallback?: string | null;
  approval?: { id: string; expiresAt: number; state: "pending" | "consumed" | "expired" } | null;
  receiptId?: string;
  receipt?: { id?: string; receivedAt?: number; status?: string; scope?: string };
};
type Message = {
  id: string;
  role: string;
  content: string | Reply;
  createdAt?: string | number;
  conversationId?: string;
  attachments?: ChatAttachment[];
};
type PendingAttachment = ChatAttachment & { file: File };
type ComposerDraft = { message: string; attachments: PendingAttachment[] };
const fileSize = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
function createOptimisticMessage(content: string, conversationId: string): Message {
  const createdAt = Date.now();
  return { id: `local-${createdAt}`, role: "user", content, conversationId, createdAt };
}
type Reply = {
  summary: string;
  sections: { title: string; items: string[] }[];
  sources: { title: string; url: string }[];
  followUp: string | null;
};
type State = {
  user: { name: string };
  messages: Message[];
  conversations: Conversation[];
  activeConversationId: string | null;
  conversationCursor: string | null;
  olderCursor: string | null;
  memories: Memory[];
  sources: Source[];
  drafts: Draft[];
  settings: {
    googleConnected?: boolean;
    googleConfigured?: boolean;
    googleClientId?: string;
    googleRedirectUri?: string;
    hasGithubToken?: boolean;
    hasNotionToken?: boolean;
    telegramLinked: boolean;
    telegramUsername?: string;
    hasTelegramToken: boolean;
    telegramMode?: "private-polling" | "webhook";
    models: { fast: string; default: string };
    briefTime: string;
    timeZone?: string;
    quietHours?: { start: string; end: string };
  };
  brief?: { enabled?: boolean; briefTime?: string; timeZone?: string; quietHours?: { start: string; end: string }; delivery?: string; triggerReady?: boolean; deliveryReady?: boolean; nextDue?: number; lastRun?: { status: string; localDate: string; startedAt: number; updatedAt: number; sentAt?: number; error?: string } | null };
  followups?: FollowUp[];
  learning?: LearningSnapshot;
  status: { openai: boolean };
};

const nav: { id: Page; label: string; short: string; icon: typeof MessageCircle }[] = [
  { id: "chat", label: "Chat", short: "Chat", icon: MessageCircle },
  { id: "brief", label: "Morning brief", short: "Brief", icon: Sun },
  { id: "drafts", label: "Drafts", short: "Drafts", icon: FilePenLine },
  { id: "memory", label: "Memory", short: "Memory", icon: BookOpen },
  { id: "sources", label: "Sources", short: "Sources", icon: Archive },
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!(init?.body instanceof FormData) && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(path, {
    ...init,
    headers,
  });
  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
  };
  if (!response.ok)
    throw new Error(
      body?.error || body?.message || "That request could not be completed.",
    );
  return body as T;
}

function readReply(content: unknown): Reply | null {
  let parsed = content;
  if (typeof content === "string") {
    try { parsed = JSON.parse(content); } catch { return null; }
  }
  if (!parsed || typeof parsed !== "object" || !("summary" in parsed) || typeof parsed.summary !== "string") return null;
  const legacy = parsed as Partial<Reply> & { summary: string };
  try {
    return normalizeAssistantReply({ summary: legacy.summary, sections: legacy.sections ?? [], sources: legacy.sources ?? [], followUp: legacy.followUp ?? null });
  } catch {
    // Retain readable legacy text while excluding malformed sections or unsafe links.
    try { return normalizeAssistantReply({ summary: legacy.summary, sections: [], sources: [], followUp: null }); } catch { return null; }
  }
}

function plainText(content: unknown) {
  return typeof content === "string" ? content : "";
}

function toDate(value?: string | number) {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatTime(value?: string | number) {
  const date = toDate(value);
  return date
    ? date.toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "";
}

/* Today's messages show a clock only; older ones add the date. The full
   stamp stays available as a title so nothing is lost. */
function formatStamp(value?: string | number) {
  const date = toDate(value);
  if (!date) return { short: "", full: "" };
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return {
    short: sameDay
      ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : date.toLocaleString([], {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        }),
    full: date.toLocaleString(),
  };
}

function formatClock(value?: string | number) {
  const date = toDate(value);
  return date ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) : "";
}

/* Raw capture URLs are long and hash-suffixed; show the part a reader can
   actually recognise and keep the full address in the title. */
function shortUrl(raw: string) {
  try {
    const url = new URL(raw);
    const path = url.pathname.replace(/\/$/, "");
    const label = `${url.host}${path}`;
    return label.length > 58 ? `${label.slice(0, 57)}…` : label;
  } catch {
    return raw;
  }
}

function sourceIcon(provider: string) {
  if (provider === "github") return GitBranch;
  if (provider === "notion") return BookOpen;
  if (provider === "gmail" || provider === "drive") return Archive;
  return FilePenLine;
}

function StatusDot({ active, label }: { active: boolean; label: string }) {
  return <SourceStatus status={active ? "ready" : "idle"} label={label} />;
}

function Spinner({ size = 16 }: { size?: number }) {
  return <CossSpinner style={{ width: size, height: size }} aria-hidden="true" />;
}

function ReplyCard({ reply, showSources = true }: { reply: Reply; showSources?: boolean }) {
  return (
    <div className="reply-card">
      <p className="reply-summary">{reply.summary}</p>
      {reply.sections?.map((section, index) => (
        <section className={`reply-section${/source status|missing sources/i.test(section.title) ? " reply-source-status" : ""}`} key={`${section.title}-${index}`}>
          <h4>{/source status|missing sources/i.test(section.title) && <Archive size={14} aria-hidden="true" />}{section.title}</h4>
          <ul>
            {section.items.map((item, itemIndex) => (
              <li key={itemIndex}>{/source status|missing sources/i.test(section.title) && <CircleAlert size={14} aria-hidden="true" />}<span>{item}</span></li>
            ))}
          </ul>
        </section>
      ))}
      {showSources && reply.sources?.length > 0 && (
        <div className="reply-sources">
          <span>Sources</span>
          {reply.sources.map((source, index) => (
            <a
              href={source.url}
              target="_blank"
              rel="noreferrer"
              title={source.url}
              key={`${source.url}-${index}`}
            >
              <span>{source.title}</span>
              <ChevronRight size={14} aria-hidden="true" />
            </a>
          ))}
        </div>
      )}
      {reply.followUp && <p className="follow-up">{reply.followUp}</p>}
    </div>
  );
}

function Empty({
  icon: Icon,
  title,
  text,
  action,
}: {
  icon: typeof Archive;
  title: string;
  text: string;
  action?: React.ReactNode;
}) {
  return (
    <EmptyState page={Icon === Archive ? "sources" : Icon === BookOpen ? "memory" : "drafts"} title={title} text={text} action={action} />
  );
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

export default function OronApp() {
  return <ConfirmProvider><OronWorkspace /></ConfirmProvider>;
}

function OronWorkspace() {
  const [page, setPage] = useState<Page>("chat");
  const [visited, setVisited] = useState<Page[]>(["chat"]);
  const [state, setState] = useState<State | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [chatHistoryOpen, setChatHistoryOpen] = useState(false);
  const [chatSearchOpen, setChatSearchOpen] = useState(false);
  const [chatHistoryQuery, setChatHistoryQuery] = useState("");
  const [chatAttachmentMenuOpen, setChatAttachmentMenuOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const [accent, setAccent] = useAccent();
  const mainRef = useRef<HTMLElement>(null);
  usePageMotion(mainRef, page, Boolean(state));
  const pendingSection = useRef<string | undefined>(undefined);
  const updateState = useCallback<StateUpdater>((update) => {
    setState((current) => current ? (typeof update === "function" ? update(current) : update) : current);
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
    if (heading) {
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
      setState(await request<State>("/api/state"));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load Oron.");
    } finally {
      if (!quiet) setLoading(false);
    }
  };
  useEffect(() => {
    let current = true;
    request<State>("/api/state")
      .then((nextState) => {
        if (!current) return;
        setState(nextState);
        setError(null);
      })
      .catch((e: unknown) => {
        if (current) setError(e instanceof Error ? e.message : "Unable to load Oron.");
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => { current = false; };
  }, []);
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
      try {
        const result = await request<{ processed?: number }>("/api/telegram/poll", { method: "POST", body: "{}" });
        nextDelay = 5_000;
        if (result.processed && result.processed > 0) {
          const refreshed = await request<State>("/api/state");
          if (!disposed) setState(current => current ? {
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
    <SidebarProvider className={`oron-shell isolate relative${page === "chat" ? " chat-active" : ""}`} style={{ "--sidebar-width": "220px" } as React.CSSProperties}>
      <a className="skip-link" href="#main" onClick={(event) => { event.preventDefault(); mainRef.current?.focus(); }}>
        Skip to content
      </a>
      <Sidebar collapsible="none" className="oron-sidebar" aria-label="Oron navigation">
        <div className="brand">
          <span className="brand-mark">
            <OronMark />
          </span>
          <div><span>Oron</span><small>Personal workspace</small></div>
        </div>
        <SidebarContent><SidebarGroup><SidebarGroupLabel>Workspace</SidebarGroupLabel>
        <nav aria-label="Main navigation"><SidebarMenu>
          {nav.map(({ id, label, short, icon: Icon }) => (
            <SidebarMenuItem key={id}><SidebarMenuButton isActive={page === id}
              aria-current={page === id ? "page" : undefined}
              onClick={() => navigate(id)}
            >
              <Icon size={18} aria-hidden="true" />
              <span className="nav-label-desktop" aria-hidden="true">{label}</span>
              <span className="nav-label-mobile" aria-hidden="true">{short}</span>
              <span className="visually-hidden">{label}</span>
              {id === "drafts" && pendingDrafts > 0 && (
                <span className="nav-count">
                  {pendingDrafts}
                  <span className="visually-hidden"> drafts awaiting review</span>
                </span>
              )}
            </SidebarMenuButton></SidebarMenuItem>
          ))}
        </SidebarMenu></nav></SidebarGroup></SidebarContent>
        <div className="sidebar-bottom">
          <div className="workspace-context">
            <ShieldCheck size={17} aria-hidden="true" />
            <div><strong>Your space, connected</strong><p>{state.sources.length} source{state.sources.length === 1 ? "" : "s"} · {state.memories.length} saved memor{state.memories.length === 1 ? "y" : "ies"}</p></div>
          </div>
          <StatusDot
            active={state.status.openai}
            label={state.status.openai ? "Oron is ready" : "Model needs setup"}
          />
          <div className="account">
            <Avatar aria-hidden="true"><AvatarFallback>
              {state.user.name.slice(0, 1).toUpperCase()}
            </AvatarFallback></Avatar>
            <div>
              <strong>{state.user.name}</strong>
              <small>Owner workspace</small>
            </div>
          </div>
        </div>
      </Sidebar>
      <main id="main" className={`main-panel${page === "chat" ? " chat-main-panel" : ""}`} tabIndex={-1} ref={mainRef}>
        <div className="notification-stack">
        {error && (
          <Alert variant="error">
            <CircleAlert size={17} aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
            <AlertAction>
            <Button variant="ghost" size="default" aria-label="Dismiss error" onClick={() => setError(null)}>
              <X size={16} aria-hidden="true" />
            </Button></AlertAction>
          </Alert>
        )}
        {notice && (
          <Alert variant="success" role="status">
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
            historyOpen={chatHistoryOpen}
            setHistoryOpen={setChatHistoryOpen}
            historySearchOpen={chatSearchOpen}
            setHistorySearchOpen={setChatSearchOpen}
            historyQuery={chatHistoryQuery}
            setHistoryQuery={setChatHistoryQuery}
            attachmentMenuOpen={chatAttachmentMenuOpen}
            setAttachmentMenuOpen={setChatAttachmentMenuOpen}
            state={state}
            onState={updateState}
            onError={setError}
            onNotice={setNotice}
            onNavigate={navigate}
          />
        </div>
        {visited.includes("brief") && <div className="workspace-view" hidden={page !== "brief"}><Brief state={state} onState={updateState} onError={setError} onNavigate={navigate} /></div>}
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
            state={state}
            onState={updateState}
            onError={setError}
            onNotice={setNotice}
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
        {visited.includes("settings") && <div className="workspace-view" hidden={page !== "settings"}>
          <Settings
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
      </main>
    </SidebarProvider>
  );
}

function Chat({
  active,
  historyOpen,
  setHistoryOpen,
  historySearchOpen,
  setHistorySearchOpen,
  historyQuery,
  setHistoryQuery,
  attachmentMenuOpen,
  setAttachmentMenuOpen,
  state,
  onState,
  onError,
  onNotice,
  onNavigate,
}: {
  active: boolean;
  historyOpen: boolean;
  setHistoryOpen: (open: boolean) => void;
  historySearchOpen: boolean;
  setHistorySearchOpen: (open: boolean) => void;
  historyQuery: string;
  setHistoryQuery: (query: string) => void;
  attachmentMenuOpen: boolean;
  setAttachmentMenuOpen: (open: boolean) => void;
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
  onNavigate: Navigate;
}) {
  const confirm = useConfirm();
  const [message, setMessage] = useState("");
  const [web, setWeb] = useState(false);
  const [strictSources, setStrictSources] = useState(false);
  const [sending, setSending] = useState(false);
  const [historyMatches, setHistoryMatches] = useState<ConversationSearchMatch[]>([]);
  const [historySearchBusy, setHistorySearchBusy] = useState(false);
  const [historySearchError, setHistorySearchError] = useState("");
  const [compactChat, setCompactChat] = useState(false);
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
  const [composerFocused, setComposerFocused] = useState(false);
  const [promptSearchOpen, setPromptSearchOpen] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [sourceIds, setSourceIds] = useState<string[]>(
    state.sources.filter((source) => isSourceEligible(source)).map((s) => s.id),
  );
  const previousReadySources = useRef(sourceIds);
  const [localMessages, setLocalMessages] = useState<Message[]>(state.messages);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLInputElement>(null);
  const historySearchRef = useRef<HTMLInputElement>(null);
  const historyInboxRef = useRef<HTMLElement>(null);
  const historyToggleRef = useRef<HTMLButtonElement>(null);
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
  const addAttachments = (files: File[]) => {
    if (sending || conversationBusy || olderBusy) return;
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
    if (sending) return;
    const current = pendingAttachmentsRef.current;
    releaseAttachments(current.filter(item => item.id === id));
    updateAttachments(current.filter(item => item.id !== id));
    requestAnimationFrame(() => composerRef.current?.focus());
  };
  const pasteAttachments = (event: ClipboardEvent<HTMLInputElement>) => {
    const files = Array.from(event.clipboardData.files);
    if (!files.length) for (const item of Array.from(event.clipboardData.items)) {
      if (item.kind === "file") { const file = item.getAsFile(); if (file) files.push(file); }
    }
    if (!files.length) return;
    event.preventDefault();
    if (sending || conversationBusy || olderBusy) return;
    addAttachments(files);
    const pastedText = event.clipboardData.getData("text/plain").replace(/[\r\n]+/g, " ");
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
    requestAnimationFrame(() => historyToggleRef.current?.focus());
  }, [setHistoryOpen, setHistoryQuery, setHistorySearchOpen]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 760px)");
    const sync = () => {
      setCompactChat(query.matches);
      if (!query.matches) setHistoryOpen(false);
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, [setHistoryOpen]);

  useEffect(() => {
    if (!historyOpen || !compactChat || !active) return;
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
    const timer = window.setTimeout(() => {
      setHistorySearchBusy(true);
      setHistorySearchError("");
      void request<{ matches: ConversationSearchMatch[] }>(`/api/conversations/search?q=${encodeURIComponent(query)}`)
        .then((data) => { if (requestCurrent) setHistoryMatches(data.matches || []); })
        .catch((error) => { if (requestCurrent) setHistorySearchError(error instanceof Error ? error.message : "Message search failed."); })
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
    if (sending || conversationBusy || olderBusy) return;
    rememberDraft();
    setConversationBusy(true);
    try {
      const thread = await request<{ conversation: Conversation; messages: Message[]; olderCursor: string | null }>(`/api/conversations/${encodeURIComponent(id)}`);
      followBottom.current = true;
      setAtBottom(true);
      setLocalMessages(thread.messages);
      restoreDraft(id);
      onState(current => ({ ...current, activeConversationId: id, messages: thread.messages, olderCursor: thread.olderCursor }));
      setHistoryOpen(false);
      setHistorySearchOpen(false);
      setHistoryQuery("");
      requestAnimationFrame(() => composerRef.current?.focus());
    } catch (e) { onError(e instanceof Error ? e.message : "This chat could not be opened."); }
    finally { setConversationBusy(false); }
  };
  const newConversation = async () => {
    if (sending || conversationBusy || olderBusy) return;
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
    if (sending || conversationBusy || olderBusy || !(await confirm(`Delete “${chat.title}” and its messages? Saved memory and sources are kept.`))) return;
    setConversationBusy(true);
    try {
      await request(`/api/conversations/${encodeURIComponent(chat.id)}`, { method: "DELETE" });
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
            const thread = await request<{ messages: Message[]; olderCursor: string | null }>(`/api/conversations/${encodeURIComponent(next.id)}`);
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
    setConversationBusy(true);
    try {
      const page = await request<{ conversations: Conversation[]; nextCursor: string | null }>(`/api/conversations?cursor=${encodeURIComponent(state.conversationCursor)}`);
      onState(current => ({ ...current, conversations: [...current.conversations, ...page.conversations.filter(chat => !current.conversations.some(item => item.id === chat.id))], conversationCursor: page.nextCursor }));
    } catch (e) { onError(e instanceof Error ? e.message : "Older chats could not be loaded."); }
    finally { setConversationBusy(false); }
  };
  const loadMessages = async () => {
    if (!state.activeConversationId || !state.olderCursor || olderBusy || sending || conversationBusy) return;
    setOlderBusy(true);
    try {
      const thread = await request<{ messages: Message[]; olderCursor: string | null }>(`/api/conversations/${encodeURIComponent(state.activeConversationId)}?before=${encodeURIComponent(state.olderCursor)}`);
      const el = scrollRef.current;
      if (el) scrollBefore.current = { height: el.scrollHeight, top: el.scrollTop };
      followBottom.current = false;
      const merged = [...thread.messages, ...localMessages];
      setLocalMessages(merged);
      onState(current => ({ ...current, messages: merged, olderCursor: thread.olderCursor }));
    } catch (e) { onError(e instanceof Error ? e.message : "Earlier messages could not be loaded."); }
    finally { setOlderBusy(false); }
  };
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const value = message.trim();
    const files = pendingAttachmentsRef.current;
    const draftKey = state.activeConversationId || "landing";
    if ((!value && !files.length) || sending || conversationBusy || olderBusy) return;
    followBottom.current = true;
    setAtBottom(true);
    setMessage("");
    updateAttachments([]);
    setAttachmentMenuOpen(false);
    setSending(true);
    let optimistic: Message | null = null;
    let conversationId = state.activeConversationId;
    try {
      if (!conversationId) {
        const chat = await request<Conversation>("/api/conversations", { method: "POST", body: "{}" });
        conversationId = chat.id;
        drafts.current.delete("landing");
        onState(current => ({ ...current, conversations: [chat, ...current.conversations], activeConversationId: chat.id }));
      }
      optimistic = { ...createOptimisticMessage(value, conversationId), attachments: files.map(({ file, ...attachment }) => { void file; return attachment; }) };
      setLocalMessages(items => [...items, optimistic!]);
      const scopedRequest = strictSources ? { sourceIds } : {};
      let body: FormData | string = JSON.stringify({ message: value, web: strictSources ? false : web, ...scopedRequest, conversationId });
      if (files.length) {
        body = new FormData();
        body.set("message", value);
        body.set("conversationId", conversationId);
        body.set("web", String(strictSources ? false : web));
        if (strictSources) body.set("sourceIds", JSON.stringify(sourceIds));
        for (const item of files) body.append("files", item.file, item.name);
      }
      const result = await request<{ reply: Reply; id: string; userId: string; conversation: Conversation; createdAt: number; attachments?: ChatAttachment[] }>("/api/chat", {
        method: "POST", body,
      });
      const user = { ...optimistic, attachments: result.attachments || [], id: result.userId, createdAt: result.createdAt - 1 };
      const assistant: Message = { id: result.id, role: "assistant", content: result.reply, conversationId, createdAt: result.createdAt };
      setLocalMessages(items => [...items.filter(item => item.id !== optimistic!.id), user, assistant]);
      onState(current => ({ ...current, messages: [...current.messages, user, assistant], conversations: [result.conversation, ...current.conversations.filter(chat => chat.id !== result.conversation.id)] }));
      drafts.current.delete(draftKey);
      drafts.current.delete(conversationId);
      releaseAttachments(files);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Your message was not sent.");
      if (optimistic) setLocalMessages(items => items.filter(item => item.id !== optimistic!.id));
      setMessage(draft => draft || value);
      updateAttachments(files);
    } finally { setSending(false); }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const applySuggestion = (text: string) => {
    setMessage(text);
    composerRef.current?.focus();
  };

  const empty = localMessages.length === 0;
  const visibleConversations = state.conversations.filter(chat => `${chat.title} ${chat.preview}`.toLowerCase().includes(historyQuery.trim().toLowerCase()));
  return (
    <div className={`chat-window${historyOpen ? " is-history-open" : ""}`}>
      <aside className="chat-inbox" id="chat-inbox" ref={historyInboxRef} role={compactChat && historyOpen ? "dialog" : undefined} aria-modal={compactChat && historyOpen ? true : undefined} aria-label="Messages">
        <div className="chat-inbox-header">
          {historySearchOpen ? (
            <Input ref={historySearchRef} value={historyQuery} onChange={event => { const query = event.target.value; setHistoryQuery(query); setHistoryMatches([]); setHistorySearchError(""); setHistorySearchBusy(Boolean(query.trim())); }} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setHistorySearchOpen(false); setHistoryQuery(""); setHistoryMatches([]); setHistorySearchBusy(false); setHistorySearchError(""); historyCloseRef.current?.focus(); } }} aria-label="Search conversations" placeholder="Search messages…" />
          ) : <h2>Messages</h2>}
          <Button variant="ghost" size="icon-sm" className="chat-inbox-search" aria-label={historySearchOpen ? "Close conversation search" : "Search conversations"} aria-expanded={historySearchOpen} onClick={() => { setHistorySearchOpen(!historySearchOpen); setHistoryQuery(""); setHistoryMatches([]); setHistorySearchBusy(false); setHistorySearchError(""); }}>{historySearchOpen ? <X aria-hidden="true" /> : <Search aria-hidden="true" />}</Button>
          <Button variant="ghost" size="icon-sm" ref={historyCloseRef} className="chat-inbox-close" aria-label="Close conversation list" onClick={dismissHistory}><X aria-hidden="true" /></Button>
        </div>
        <div className="chat-inbox-list" aria-label="Your conversations">
          {historySearchOpen && historyQuery.trim() ? <>
            {historySearchBusy && <p className="chat-search-status" role="status">Searching full message history…</p>}
            {historySearchError && <p className="chat-search-status chat-search-error" role="alert">{historySearchError}</p>}
            {!historySearchBusy && !historySearchError && historyMatches.map((match) => (
              <Button key={`${match.conversation.id}-${match.message.id}`} variant="ghost" className="chat-search-result" disabled={conversationBusy || sending || olderBusy} onClick={() => void selectConversation(match.conversation.id)}>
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
                disabled={conversationBusy || sending || olderBusy}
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
                disabled={conversationBusy || sending || olderBusy}
                onClick={() => void deleteConversation(chat)}
              ><Trash2 aria-hidden="true" /></Button>
            </div>
          ))}
          {!visibleConversations.length && <div className="chat-inbox-empty"><MessageCircle aria-hidden="true" /><span>{historyQuery ? "No matching conversations." : "Your conversations will appear here."}</span></div>}
          {state.conversationCursor && !historyQuery && <Button variant="ghost" size="sm" className="chat-load-older" disabled={conversationBusy} onClick={() => void loadChats()}>{conversationBusy ? "Loading…" : "Load older messages"}</Button>}
          </>}
        </div>
        <div className="chat-inbox-footer">
          <Button variant="ghost" className="chat-new-button" onClick={() => void newConversation()} disabled={sending || conversationBusy || olderBusy}><Plus aria-hidden="true" /><span>New chat</span></Button>
          <span className="chat-inbox-presence"><i aria-hidden="true" /> Oron is ready</span>
        </div>
      </aside>
      {historyOpen && <button className="chat-history-scrim" aria-label="Close conversation list" tabIndex={-1} onClick={dismissHistory} />}
      <section className="chat-page" inert={compactChat && historyOpen ? true : undefined}>
      <header className="chat-head">
        <div className="chat-heading">
          <Button variant="ghost" size="icon-sm" ref={historyToggleRef} className="chat-history-toggle" aria-label={historyOpen ? "Close conversation list" : "Show conversation list"} aria-expanded={historyOpen} aria-controls="chat-inbox" onClick={() => setHistoryOpen(true)}><PanelLeft aria-hidden="true" /></Button>
          <span className="chat-head-avatar"><OronAvatar /></span>
          <span className="chat-heading-copy"><h1>{currentConversation?.title && currentConversation.title !== "New chat" ? currentConversation.title : "Oron"}</h1><span data-ready={state.status.openai}><i aria-hidden="true" />{state.status.openai ? "Oron is ready" : "Model needs setup"}</span></span>
        </div>
        <div className="chat-head-actions">
          <Button variant="ghost" size="icon-sm" className={web && !strictSources ? "chat-icon-button chat-web-button is-selected" : "chat-icon-button chat-web-button"} title="Toggle web search" aria-label="Web search" aria-pressed={web && !strictSources} disabled={strictSources} onClick={() => setWeb(value => !value)}><Globe2 aria-hidden="true" /><span>Web</span></Button>
          <Button variant="ghost" size="icon-sm" className="chat-icon-button chat-source-button" title="Browse sources" aria-label="Browse sources" onClick={() => onNavigate("sources")}><Archive aria-hidden="true" /></Button>
          <Popover>
            <PopoverTrigger render={<Button variant="ghost" size="icon-sm" className="chat-icon-button" aria-label="Chat actions" title="Chat actions" />}><MoreHorizontal aria-hidden="true" /></PopoverTrigger>
            <PopoverPopup align="end" className="chat-workspace-menu">
              <span className="chat-menu-label">Conversation</span>
              <Button variant="ghost" disabled={sending || conversationBusy || olderBusy} onClick={() => void newConversation()}><Plus aria-hidden="true" /><span>New chat</span></Button>
              {currentConversation && <Button variant="ghost" className="chat-menu-delete" disabled={sending || conversationBusy || olderBusy} onClick={() => void deleteConversation(currentConversation)}><Trash2 aria-hidden="true" /><span>Delete chat</span></Button>}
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
            {state.olderCursor && <Button variant="outline" size="sm" className="chat-load-earlier" onClick={() => void loadMessages()} disabled={olderBusy || sending}>{olderBusy ? "Loading…" : "Load earlier messages"}</Button>}
            {empty && !conversationBusy && (
              <div className="empty-chat">
                <div className="empty-chat-heading"><div><h2>What’s on your mind{state.user.name ? `, ${state.user.name.split(" ")[0]}` : ""}?</h2>
                <p>Find clarity, make a plan, or bring a few ideas together.</p></div><PageIllustration page="chat" /></div>
                <div className="suggestions">
                  {starterPrompts.map(({ label, preview, prompt, icon: Icon }) => (
                    <Button variant="outline" size="default" key={label} type="button" onClick={() => applySuggestion(prompt)} aria-label={`${label}: ${preview}`}>
                      <Icon size={16} aria-hidden="true" />
                      <span className="prompt-copy"><strong>{label}</strong><small>{preview}</small></span>

                    </Button>
                  ))}
                </div>
                <div className="chat-context">
                  <Popover open={promptSearchOpen} onOpenChange={setPromptSearchOpen}><PopoverTrigger render={<Button variant="ghost" size="sm" />}><Search aria-hidden="true" />Find a prompt</PopoverTrigger><PopoverPopup className="w-80 p-0"><Command items={starterPrompts.map(item => item.label)}><CommandInput aria-label="Search starting prompts" placeholder="Find a starting point…" /><CommandEmpty>No matching prompts.</CommandEmpty><CommandList>{(label: string) => <CommandItem key={label} value={label} onClick={() => { const item = starterPrompts.find(item => item.label === label); if (item) applySuggestion(item.prompt); setPromptSearchOpen(false); }}>{label}</CommandItem>}</CommandList></Command></PopoverPopup></Popover>
                  <span>Make it personal</span>
                  <Button variant="ghost" size="default" onClick={() => onNavigate("sources")}><Archive size={15} aria-hidden="true" />{state.sources.length ? `${state.sources.length} connected sources` : "Add your first source"}</Button>
                  <Button variant="ghost" size="default" onClick={() => onNavigate("memory")}><BookOpen size={15} aria-hidden="true" />{state.memories.length ? `${state.memories.length} saved memories` : "Tell Oron about you"}</Button>
                </div>
              </div>
            )}
            {localMessages.map((item) => {
              const stamp = formatStamp(item.createdAt);
              return (
                <ChatMessage align={item.role === "user" ? "end" : "start"} key={item.id}>
                  <MessageAvatar>{item.role === "user" ? <Avatar><AvatarFallback>{state.user.name.slice(0,1).toUpperCase()}</AvatarFallback></Avatar> : <OronAvatar />}</MessageAvatar>
                  <MessageContent>
                    <MessageHeader className="visually-hidden"><strong>{item.role === "user" ? state.user.name : "Oron"}</strong><time dateTime={toDate(item.createdAt)?.toISOString()} title={stamp.full}>{stamp.short}</time></MessageHeader>
                    <Bubble variant={item.role === "user" ? "default" : "muted"} align={item.role === "user" ? "end" : "start"}><BubbleContent>
                      {!!item.attachments?.length && <div className="chat-upload-list">{item.attachments.map(file => <Attachment className="chat-upload-card" key={file.id}>
                        <a href={file.url} download={isChatImage(file.mimeType) ? undefined : file.name} target={isChatImage(file.mimeType) ? "_blank" : undefined} rel="noreferrer" aria-label={`${isChatImage(file.mimeType) ? "Open" : "Download"} ${file.name}`}>
                          <AttachmentMedia variant={isChatImage(file.mimeType) ? "image" : "icon"}>{isChatImage(file.mimeType) ? <img src={file.url} alt="" loading="lazy" /> : <FileText aria-hidden="true" />}</AttachmentMedia>
                          <AttachmentContent><AttachmentTitle title={file.name}>{file.name}</AttachmentTitle><AttachmentDescription>{fileSize(file.size)}</AttachmentDescription></AttachmentContent>
                        </a>
                      </Attachment>)}</div>}
                      {readReply(item.content) ? <ReplyCard reply={readReply(item.content)!} showSources={false} /> : plainText(item.content) ? <p>{plainText(item.content)}</p> : null}
                      <time className="chat-message-time" dateTime={toDate(item.createdAt)?.toISOString()} title={stamp.full}>{stamp.short}</time>
                    </BubbleContent></Bubble>
                    {readReply(item.content)?.sources?.map((source,index) => <Attachment key={source.url + index}><AttachmentMedia><Link2 aria-hidden="true" /></AttachmentMedia><AttachmentContent><AttachmentTitle><a href={source.url} target="_blank" rel="noreferrer">{source.title}</a></AttachmentTitle><AttachmentDescription>{shortUrl(source.url)}</AttachmentDescription></AttachmentContent></Attachment>)}
                  </MessageContent>
                </ChatMessage>
              );
            })}
            {sending && (
              <ChatMessage><MessageAvatar><OronAvatar /></MessageAvatar><MessageContent><div role="status" aria-live="polite"><StatusMark status="running" label="Oron is preparing an answer" size={18} drawDuration={180} strike={false} color="var(--muted-foreground)" /></div></MessageContent></ChatMessage>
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
        <input ref={imagePickerRef} type="file" multiple hidden accept={CHAT_ATTACHMENT_MIME_TYPES.filter(isChatImage).join(",")} disabled={sending || conversationBusy} onChange={event => { const files = Array.from(event.currentTarget.files || []); event.currentTarget.value = ""; addAttachments(files); }} />
        <input ref={filePickerRef} type="file" multiple hidden accept={CHAT_ATTACHMENT_ACCEPT} disabled={sending || conversationBusy} onChange={event => { const files = Array.from(event.currentTarget.files || []); event.currentTarget.value = ""; addAttachments(files); }} />
        {pendingAttachments.length > 0 && <>
          <div className="composer-attachment-list" aria-label="Files ready to send">
            {pendingAttachments.map(item => <Attachment key={item.id} className="composer-attachment" state="idle">
              <AttachmentMedia variant={isChatImage(item.mimeType) ? "image" : "icon"}>{isChatImage(item.mimeType) ? <img src={item.url} alt="" /> : <FileText aria-hidden="true" />}</AttachmentMedia>
              <AttachmentContent><AttachmentTitle title={item.name}>{item.name}</AttachmentTitle><AttachmentDescription>{fileSize(item.size)}</AttachmentDescription></AttachmentContent>
              <Button variant="ghost" size="icon" type="button" className="composer-remove-attachment" aria-label={`Remove ${item.name}`} disabled={sending} onClick={() => removeAttachment(item.id)}><X aria-hidden="true" /></Button>
            </Attachment>)}
          </div>
          <span className="visually-hidden" role="status">{pendingAttachments.length} {pendingAttachments.length === 1 ? "attachment" : "attachments"} ready to send.</span>
        </>}
        <Form onSubmit={send} aria-busy={sending}><InputGroup className="composer">
          <Popover open={attachmentMenuOpen} onOpenChange={setAttachmentMenuOpen}>
            <PopoverTrigger render={<Button variant="ghost" size="icon" />} className="composer-source-control" title="Add files or choose context" aria-label={`Add files or choose context${strictSources ? "; strict source mode on" : ""}`} disabled={sending || conversationBusy || olderBusy}><Plus size={20} aria-hidden="true" /></PopoverTrigger>
            <PopoverPopup side="top" align="start" className="composer-add-menu source-popover">
              <div className="composer-add-actions">
                <Button variant="ghost" type="button" disabled={pendingAttachments.length >= MAX_CHAT_ATTACHMENTS} onClick={() => { setAttachmentMenuOpen(false); imagePickerRef.current?.click(); }}><ImagePlus aria-hidden="true" />Add images</Button>
                <Button variant="ghost" type="button" disabled={pendingAttachments.length >= MAX_CHAT_ATTACHMENTS} onClick={() => { setAttachmentMenuOpen(false); filePickerRef.current?.click(); }}><FileText aria-hidden="true" />Add files</Button>
              </div>
              <p className="composer-file-help">Up to {MAX_CHAT_ATTACHMENTS} files · {MAX_CHAT_ATTACHMENT_BYTES / (1024 * 1024)} MB each · {MAX_CHAT_ATTACHMENT_TOTAL_BYTES / (1024 * 1024)} MB total</p>
              <label className="strict-source-toggle"><Checkbox checked={strictSources} onCheckedChange={(checked) => { const enabled = checked === true; setStrictSources(enabled); if (enabled) setWeb(false); }} /><span><strong>Use only selected sources</strong><small>Selected sources and files attached now are the only private context. Earlier uploads and other saved context are excluded, as is web search.</small></span></label>
              {state.sources.length > 0 ? <>
                <div className="composer-context-heading">Connected sources <span>{sourceIds.length} selected · {state.sources.filter((source) => isSourceEligible(source)).length} available</span></div>
                <div className="composer-context-actions">
                  <Button variant="ghost" size="sm" type="button" onClick={() => setSourceIds(state.sources.filter((source) => isSourceEligible(source)).map(source => source.id))}>Select available</Button>
                  <Button variant="ghost" size="sm" type="button" onClick={() => setSourceIds([])} disabled={!sourceIds.length}>Clear selection</Button>
                </div>
                <div className="source-selection">{state.sources.map(source => <label key={source.id}><Checkbox checked={sourceIds.includes(source.id)} disabled={!isSourceEligible(source)} onCheckedChange={checked => setSourceIds(ids => checked ? [...new Set([...ids, source.id])] : ids.filter(id => id !== source.id))} aria-label={source.title} /><span className="source-selection-copy"><strong>{source.title}</strong><small>{source.provider}</small><SourceStatus status={source.accessStatus === "revoked" ? "needs_auth" : source.status} label={source.accessStatus === "revoked" ? "Access revoked" : undefined} /></span></label>)}</div>
              </> : <div className="source-selection-empty"><p>No saved sources are connected. Files attached now remain available as task input.</p></div>}
              <Button variant="ghost" type="button" className="composer-manage-sources" onClick={() => { setAttachmentMenuOpen(false); onNavigate("sources"); }}><Archive aria-hidden="true" />{state.sources.length ? "Manage sources" : "Connect a source"}</Button>
            </PopoverPopup>
          </Popover>
          <div className="composer-field">
          <Input unstyled
            ref={composerRef}
            aria-label="Message Oron"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={pasteAttachments}
            placeholder={pendingAttachments.length ? "Ask about these files…" : undefined}
            onFocus={() => setComposerFocused(true)}
            onBlur={() => setComposerFocused(false)}
            readOnly={sending || conversationBusy}
            aria-describedby="composer-help"
          />
          {!message && !pendingAttachments.length && <PromptHint active={active && empty && !composerFocused && !sending && !conversationBusy} />}
          </div>
          <div className="composer-actions">
            <Button variant="default" size="default"
              className="send-button"
              type="submit"
              disabled={(!message.trim() && !pendingAttachments.length) || sending || conversationBusy || olderBusy}
              aria-label={sending ? "Sending message" : "Send message"}
              title={sending ? "Sending message" : "Send message"}
            >
              {sending ? <Spinner /> : <Send size={20} aria-hidden="true" />}
            </Button>
          </div>
        </InputGroup></Form>
        <span className="visually-hidden" id="composer-help">Enter to send. Paste images or files here, or use the plus button to add them.</span>
        <p className="composer-caption"><span>{pendingAttachments.length ? `${pendingAttachments.length} ${pendingAttachments.length === 1 ? "attachment" : "attachments"} ready to send` : message ? "Your thought, in your own words." : "Choose a starting point, or ask your own question."}</span><span><kbd>Enter</kbd> send</span></p>
      </div>
      </section>
    </div>
  );
}

function Brief({
  state,
  onState,
  onError,
  onNavigate,
}: {
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNavigate: Navigate;
}) {
  const [brief, setBrief] = useState<Reply | null>(null);
  const [loading, setLoading] = useState(false);
  const [scheduleEnabled, setScheduleEnabled] = useState(state.brief?.enabled ?? false);
  const [briefTime, setBriefTime] = useState(state.brief?.briefTime || state.settings.briefTime || "08:00");
  const [timeZone, setTimeZone] = useState(state.brief?.timeZone || state.settings.timeZone || "Europe/London");
  const [quietStart, setQuietStart] = useState(state.brief?.quietHours?.start || state.settings.quietHours?.start || "22:00");
  const [quietEnd, setQuietEnd] = useState(state.brief?.quietHours?.end || state.settings.quietHours?.end || "07:00");
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [followups, setFollowups] = useState<FollowUp[]>(state.followups || []);
  const [busyFollowUp, setBusyFollowUp] = useState<string | null>(null);
  const [followUpNotice, setFollowUpNotice] = useState("");
  const saveSchedule = async (event: FormEvent) => {
    event.preventDefault();
    setSavingSchedule(true);
    try {
      await request("/api/brief/settings", {
        method: "POST",
        body: JSON.stringify({
          briefEnabled: scheduleEnabled,
          briefTime,
          timeZone: timeZone.trim(),
          quietHours: { start: quietStart, end: quietEnd },
        }),
      });
      const refreshed = await request<State>("/api/state");
      onState((current) => ({ ...current, settings: refreshed.settings, brief: refreshed.brief, followups: refreshed.followups }));
      setFollowUpNotice(scheduleEnabled ? "Morning brief schedule saved." : "Morning brief schedule turned off.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Brief schedule could not be saved.");
    } finally {
      setSavingSchedule(false);
    }
  };
  const changeFollowUp = async (item: FollowUp, action: "snooze" | "dismiss" | "stop") => {
    if (busyFollowUp) return;
    setBusyFollowUp(item.id);
    try {
      await request(`/api/followups/${encodeURIComponent(item.id)}/${action}`, { method: "POST", body: "{}" });
      const refreshed = await request<{ followups: FollowUp[] }>("/api/followups");
      setFollowups(refreshed.followups || []);
      onState((current) => ({ ...current, followups: refreshed.followups || [] }));
      setFollowUpNotice(action === "snooze" ? "Follow-up snoozed until tomorrow." : action === "stop" ? "Watch stopped." : "Follow-up dismissed.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Follow-up could not be updated.");
    } finally {
      setBusyFollowUp(null);
    }
  };
  const readyCount = state.sources.filter((source) => source.status === "ready" || source.status === "stale").length;
  const deliveryReady = state.brief?.enabled === true && state.brief.triggerReady === true && state.brief.deliveryReady === true;
  const createBrief = async () => {
    setLoading(true);
    try {
      const data = await request<{ reply: Reply; id: string }>("/api/brief", {
        method: "POST",
      });
      setBrief(data.reply);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Unable to prepare your brief.");
    } finally {
      setLoading(false);
    }
  };
  /* One call to action at a time: while there is nothing to read it belongs
     in the empty state; once a brief exists it moves to the header. */
  const action = (label: string) => (
    <Button variant="default" size="default"
      className={`primary-button${loading ? " is-busy" : ""}`}
      onClick={() => void createBrief()}
      disabled={loading}
    >
      {loading ? <Spinner /> : <Sun size={16} aria-hidden="true" />}
      {loading ? "Preparing…" : label}
    </Button>
  );
  return (
    <section className="page brief-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Daily overview</p>
          <h1>Morning brief</h1>
          <p>A focused overview of what matters, whenever you need it.</p>
        </div>
        {brief && action("Prepare again")}
      <PageIllustration page="brief" /></header>
      <div className="brief-dateline"><span>{new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone })}</span><Badge variant="outline">{deliveryReady ? "Scheduled delivery ready" : state.brief?.enabled ? "Schedule saved · setup needed" : "On demand · schedule off"}</Badge></div>
      <Card render={<section />} className="brief-schedule-card" aria-labelledby="brief-schedule-title">
        <div className="section-head"><div><h2 id="brief-schedule-title">Delivery schedule</h2><p>Set when Oron prepares your morning brief. Schedule and delivery readiness are checked separately.</p></div><SourceStatus status={deliveryReady ? "connected" : state.brief?.enabled ? "error" : "idle"} label={deliveryReady ? "Ready" : state.brief?.enabled ? "Setup needed" : "Off"} /></div>
        <Form className="brief-schedule-form" onSubmit={saveSchedule}>
          <label className="brief-enabled-control"><Checkbox checked={scheduleEnabled} onCheckedChange={(checked) => setScheduleEnabled(checked === true)} /><span><strong>Enable scheduled brief</strong><small>{deliveryReady ? "Scheduler and delivery are ready." : state.brief?.enabled ? `Schedule saved. ${state.brief.triggerReady ? "Connect Telegram delivery." : "Connect the scheduled trigger."}` : "The brief runs only when you prepare it manually until enabled."}</small></span></label>
          <div className="brief-schedule-fields">
            <Field><FieldLabel htmlFor="brief-time">Preferred time</FieldLabel><Input id="brief-time" type="time" value={briefTime} onChange={(event) => setBriefTime(event.target.value)} /></Field>
            <Field><FieldLabel htmlFor="brief-time-zone">Time zone</FieldLabel><Input id="brief-time-zone" value={timeZone} onChange={(event) => setTimeZone(event.target.value)} placeholder="Europe/London" autoComplete="off" /></Field>
            <Field><FieldLabel htmlFor="brief-quiet-start">Quiet hours start</FieldLabel><Input id="brief-quiet-start" type="time" value={quietStart} onChange={(event) => setQuietStart(event.target.value)} /></Field>
            <Field><FieldLabel htmlFor="brief-quiet-end">Quiet hours end</FieldLabel><Input id="brief-quiet-end" type="time" value={quietEnd} onChange={(event) => setQuietEnd(event.target.value)} /></Field>
          </div>
          <Button variant="outline" size="default" type="submit" className="secondary-button" disabled={savingSchedule}>{savingSchedule ? <Spinner /> : <Check size={15} aria-hidden="true" />}{savingSchedule ? "Saving schedule…" : "Save delivery settings"}</Button>
        </Form>
        <div className="brief-delivery-facts" aria-live="polite">
          {state.brief?.enabled && state.brief.nextDue && <p><Clock3 size={14} aria-hidden="true" /> Next scheduled run: {formatStamp(state.brief.nextDue).full}</p>}
          {state.brief?.lastRun && <p><Check size={14} aria-hidden="true" /> Last run: {state.brief.lastRun.status.replaceAll("_", " ")} · {state.brief.lastRun.localDate}{state.brief.lastRun.sentAt ? ` · sent ${formatStamp(state.brief.lastRun.sentAt).full}` : ""}</p>}
          {state.brief?.lastRun?.error && <p className="brief-delivery-error"><CircleAlert size={14} aria-hidden="true" /> {state.brief.lastRun.error}</p>}
        </div>
      </Card>
      <div className="brief-overview">
          <div className={brief ? "brief-reading" : "brief-intro"}>
            {brief ? <ReplyCard reply={brief} /> : <>
              <h2>Your day, in perspective.</h2>
              <p>One concise brief from the context you’ve connected.</p>
              <ul className="brief-agenda">
                <li><span>Priorities</span><small>What deserves your attention</small></li>
                <li><span>Context</span><small>The notes and details behind it</small></li>
                <li><span>Next steps</span><small>A useful place to begin</small></li>
              </ul>
              {action("Prepare my brief")}
              <small>Missing context is flagged in your brief.</small>
            </>}
          </div>
          <aside className="brief-context" aria-label="Brief context">
            <h3>Built from your context</h3>
            <div><Archive size={18} aria-hidden="true" /><span><strong>{readyCount} ready source{readyCount === 1 ? "" : "s"}</strong><small>Notes and connected accounts</small></span></div>
            <div><BookOpen size={18} aria-hidden="true" /><span><strong>{state.memories.length} saved memor{state.memories.length === 1 ? "y" : "ies"}</strong><small>Your preferences and priorities</small></span></div>
            <Button variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("sources")}>{state.sources.length ? "Manage sources" : "Add a source"}</Button>
            <p><Clock3 size={15} aria-hidden="true" />{deliveryReady ? `Scheduled for ${state.brief?.briefTime || state.settings.briefTime || "your preferred time"} (${state.brief?.timeZone || timeZone}).` : state.brief?.enabled ? "Schedule is saved, but delivery setup is incomplete." : `Automatic delivery is off. Preferred time: ${state.brief?.briefTime || state.settings.briefTime || "not set"} (${timeZone}).`}</p>
          </aside>
        </div>
      <section className="brief-followups" aria-labelledby="followups-title">
        <div className="section-head"><div><p className="eyebrow">Reminders and watches</p><h2 id="followups-title">Follow-ups</h2><p>Snooze a reminder for one day, dismiss it, or stop an active watch.</p></div><Badge variant="outline">{followups.filter((item) => item.status === "active" || item.status === "snoozed").length} active</Badge></div>
        {followUpNotice && <p className="brief-followup-status" role="status">{followUpNotice}</p>}
        <div className="brief-followup-list">
          {followups.filter((item) => item.status === "active" || item.status === "snoozed").map((item) => <Card render={<article />} className="brief-followup-item" key={item.id}>
            <div><p className="eyebrow">{item.kind === "watch" ? "Watch" : "Follow-up"} · {item.status}</p><h3>{item.title}</h3>{item.detail && <p>{item.detail}</p>}{item.dueAt && <small>Due {formatStamp(item.dueAt).full}</small>}{item.sourceUrl && <a href={item.sourceUrl} target="_blank" rel="noreferrer">Open source</a>}</div>
            <div className="row-actions">
              {item.status === "active" && <Button variant="outline" size="default" className="secondary-button" onClick={() => void changeFollowUp(item, "snooze")} disabled={busyFollowUp === item.id}>{busyFollowUp === item.id ? <Spinner /> : <Clock3 size={15} aria-hidden="true" />} Snooze 1 day</Button>}
              {item.kind === "watch" && <Button variant="outline" size="default" className="secondary-button" onClick={() => void changeFollowUp(item, "stop")} disabled={busyFollowUp === item.id}>Stop watch</Button>}
              <Button variant="ghost" size="default" onClick={() => void changeFollowUp(item, "dismiss")} disabled={busyFollowUp === item.id}>Dismiss</Button>
            </div>
          </Card>)}
          {!followups.some((item) => item.status === "active" || item.status === "snoozed") && <p className="brief-followups-empty">No active follow-ups.</p>}
        </div>
      </section>
    </section>
  );
}

function Memory({
  state,
  onState,
  onError,
  onNotice,
}: {
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
}) {
  const confirm = useConfirm();
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>();
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [saving, setSaving] = useState(false);
  const [view, setView] = useState<"profile" | "wiki">("profile");

  const openNew = () => {
    setEditingId(undefined);
    setTitle("");
    setContent("");
    setAdding(true);
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    try {
      const memory = await request<Memory>("/api/memory", {
        method: "POST",
        body: JSON.stringify({ id: editingId, title, content }),
      });
      onState((current) => ({
        ...current,
        memories: [memory, ...current.memories.filter((m) => m.id !== memory.id)],
      }));
      setTitle("");
      setContent("");
      setAdding(false);
      setEditingId(undefined);
      onNotice("Memory saved.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Memory could not be saved.");
    } finally {
      setSaving(false);
    }
  };
  const remove = async (id: string, label: string) => {
    if (!(await confirm(`Remove “${label}” from Oron's memory?`))) return;
    try {
      await request(`/api/memory/${id}`, { method: "DELETE" });
      onState((current) => ({
        ...current,
        memories: current.memories.filter((memory) => memory.id !== id),
      }));
      onNotice("Memory removed.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Memory could not be removed.");
    }
  };
  return (
    <section className="page memory-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Reviewed context</p>
          <h1>Memory</h1>
          <p>Your preferences and knowledge, ready for the next conversation.</p>
        </div>
        {view === "profile" && state.memories.length > 0 && !adding && <Button variant="default" size="default" className="primary-button" onClick={openNew}>
          <Plus size={16} aria-hidden="true" /> Add memory
        </Button>}
      <PageIllustration page="memory" /></header>
      <Suspense fallback={<div className="h-9" aria-hidden="true" />}><RubberSegment aria-label="Memory view" className="memory-rubber" items={[{value:"profile",label:"Profile memory",icon:<BookOpen size={15} aria-hidden="true" />},{value:"wiki",label:"Knowledge wiki",icon:<Archive size={15} aria-hidden="true" />}]} value={view} onChange={value => setView(value as "profile" | "wiki")} trackColor="var(--muted)" thumbColor="var(--card)" textColor="var(--muted-foreground)" activeTextColor="var(--foreground)" size="md" radius={10} inset={3} equalSlots stretch={35} squash={2} speed={2} glide={25} draggable /></Suspense>
      <div className="memory-profile" hidden={view !== "profile"}>
      <aside className="memory-guide"><BookOpen size={21} aria-hidden="true" /><h2>Keep the useful details.</h2><p>Preferences, priorities, and the things you’d like Oron to remember.</p><span>{state.memories.length} saved memor{state.memories.length === 1 ? "y" : "ies"}</span></aside>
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
            disabled={saving || !title.trim() || !content.trim()}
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
            text="Your preferred writing style, travel preferences, or what you’re working on. Save it once and Oron can use it in future chats."
            action={
              <Button variant="default" size="default" className="primary-button" onClick={openNew}>
                <Plus size={16} aria-hidden="true" /> Add memory
              </Button>
            }
          />
        ) : (
          state.memories.map((memory) => (
            <Card render={<article />} className="memory-card" key={memory.id}>
              <div>
                <h2>{memory.title}</h2>
                <p>{memory.content}</p>
              </div>
              <div className="row-actions">
                <Button variant="ghost" size="icon"
                  className="icon-button"
                  aria-label={`Edit ${memory.title}`}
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
                  onClick={() => void remove(memory.id, memory.title)}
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
      <div hidden={view !== "wiki"}><Wiki sourceCount={state.sources.filter((source) => source.status === "ready" || source.status === "stale").length} /></div>
      <LearningPanel initial={state.learning} />
    </section>
  );
}

function LearningPanel({ initial }: { initial?: LearningSnapshot }) {
  const [snapshot, setSnapshot] = useState<LearningSnapshot | null>(initial || null);
  const [loading, setLoading] = useState(!initial);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [rollbackChoice, setRollbackChoice] = useState<Record<string, string>>({});

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      setSnapshot(await request<LearningSnapshot>("/api/learning"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Learning proposals could not be loaded.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    let cancelled = false;
    void request<LearningSnapshot>("/api/learning").then((data) => {
      if (!cancelled) setSnapshot(data);
    }).catch((e: unknown) => {
      if (!cancelled) setError(e instanceof Error ? e.message : "Learning proposals could not be loaded.");
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, []);

  async function proposalAction(id: string, action: "evaluate" | "review") {
    setBusy(id);
    setError("");
    try {
      await request(`/api/learning/proposals/${encodeURIComponent(id)}/${action}`, { method: "POST", body: "{}" });
      await refresh();
      setNotice(action === "evaluate" ? "Replay evaluation completed." : "Proposal reviewed and promoted.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "The learning proposal could not be updated.");
    } finally {
      setBusy(null);
    }
  }
  async function rollback(skillId: string, version: number) {
    if (!Number.isInteger(version) || version < 1 || busy) return;
    setBusy(skillId);
    setError("");
    try {
      await request(`/api/learning/skills/${encodeURIComponent(skillId)}/rollback`, { method: "POST", body: JSON.stringify({ version }) });
      await refresh();
      setNotice(`Skill restored to version ${version}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Skill could not be rolled back.");
    } finally {
      setBusy(null);
    }
  }

  const proposals = snapshot?.proposals || [];
  const skills = snapshot?.skills || [];
  return (
    <section className="learning-panel" aria-labelledby="learning-title">
      <div className="section-head"><div><p className="eyebrow">Reviewed improvement</p><h2 id="learning-title">Learning proposals</h2><p>Reply templates are tested against saved examples and stay inactive until you approve them.</p></div><Badge variant="outline">{snapshot?.engine ? "Template-based service" : "Checking service"}</Badge></div>
      <p className="learning-safety-note"><ShieldCheck size={15} aria-hidden="true" /> This service promotes reviewed reply templates; it does not train or change the underlying model. Promoted templates can only draft replies and have no connector, source, spending or submission access.</p>
      {error && <Alert variant="error" role="alert"><AlertDescription>{error}<Button variant="ghost" size="default" onClick={() => void refresh()}>Retry</Button></AlertDescription></Alert>}
      {notice && <p className="learning-status" role="status">{notice}</p>}
      {loading && <p role="status">Loading learning proposals…</p>}
      {!loading && !error && <>
        <div className="learning-proposal-list">
          {proposals.map((proposal) => <Card render={<article />} className="learning-proposal" key={proposal.id}>
            <div><p className="eyebrow">{proposal.status.replaceAll("_", " ")}</p><h3>{proposal.definition.title}</h3><p>{proposal.outcomeIds.length} linked outcome{proposal.outcomeIds.length === 1 ? "" : "s"} · {proposal.sourceIds.length} source reference{proposal.sourceIds.length === 1 ? "" : "s"}</p></div>
            {proposal.evaluation && <p className={`learning-evaluation${proposal.evaluation.passed ? " is-passed" : " is-failed"}`}><strong>{proposal.evaluation.passed ? "Replay passed" : "Replay failed"}</strong><span>{Math.round(proposal.evaluation.pass5 * 100)}% of fixtures passed all five runs · {proposal.evaluation.runs.filter((run) => !run.passed).length} failing runs</span></p>}
            <div className="row-actions">
              {proposal.status !== "promoted" && <Button variant="outline" size="default" className="secondary-button" onClick={() => void proposalAction(proposal.id, "evaluate")} disabled={busy === proposal.id}>{busy === proposal.id ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} Run replay</Button>}
              {proposal.status === "evaluated" && proposal.evaluation?.passed && <Button variant="default" size="default" className="primary-button" onClick={() => void proposalAction(proposal.id, "review")} disabled={busy === proposal.id}>{busy === proposal.id ? <Spinner /> : <Check size={15} aria-hidden="true" />} Approve skill</Button>}
            </div>
          </Card>)}
          {!proposals.length && <p className="learning-empty">No learning proposals are waiting for review.</p>}
        </div>
        <div className="learning-skills">
          <h3>Active skills</h3>
          {skills.map((skill) => {
            const versions = skill.versions || snapshot?.versions?.filter((version) => version.skillId === skill.id) || [];
            const choices = versions.filter((version) => version.version < skill.version);
            return <Card render={<article />} className="learning-skill" key={skill.id}>
              <div><h4>{skill.definition.title}</h4><p>Version {skill.version} · {skill.status} · {skill.privileges?.join(", ") || skill.definition.capabilities?.join(", ") || "draft_reply"}</p></div>
              {choices.length > 0 ? <div className="learning-rollback-control"><label htmlFor={`rollback-version-${skill.id}`}>Restore version</label><select id={`rollback-version-${skill.id}`} value={rollbackChoice[skill.id] || String(choices[0].version)} onChange={(event) => setRollbackChoice((current) => ({ ...current, [skill.id]: event.target.value }))}><option value="" disabled>Choose version</option>{choices.map((version) => <option key={version.version} value={version.version}>v{version.version}{version.definition.title ? ` · ${version.definition.title}` : ""}</option>)}</select><Button variant="outline" size="default" className="secondary-button" onClick={() => void rollback(skill.id, Number(rollbackChoice[skill.id] || choices[0].version))} disabled={busy === skill.id}>{busy === skill.id ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} Roll back</Button></div> : <small className="learning-no-rollback">No earlier reviewed version is available.</small>}
            </Card>;
          })}
          {!skills.length && <p className="learning-empty">No skills have been approved.</p>}
        </div>
      </>}
    </section>
  );
}

function Sources({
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
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<"github" | "notion" | "note" | "gmail" | "drive" | "calendar">("note");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [repo, setRepo] = useState("");
  const [token, setToken] = useState("");
  const [gmailQuery, setGmailQuery] = useState("in:inbox");
  const [gmailLabels, setGmailLabels] = useState("");
  const [gmailDays, setGmailDays] = useState("30");
  const [driveFolderId, setDriveFolderId] = useState("");
  const [calendarId, setCalendarId] = useState("primary");
  const [calendarDays, setCalendarDays] = useState("14");
  const [githubIssues, setGithubIssues] = useState(true);
  const [githubPulls, setGithubPulls] = useState(false);
  const [githubReleases, setGithubReleases] = useState(true);
  const [githubCodeQuery, setGithubCodeQuery] = useState("");
  const [githubPaths, setGithubPaths] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncProgress, setSyncProgress] = useState("");

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const selection = provider === "gmail" ? {
        query: gmailQuery.trim(),
        labelIds: gmailLabels.split(",").map((value) => value.trim()).filter(Boolean),
        lookbackDays: Math.min(3650, Math.max(1, Number(gmailDays) || 30)),
        limit: 100,
      } : provider === "drive" ? {
        folderId: driveFolderId.trim(),
        mimeTypes: ["application/vnd.google-apps.document", "text/plain", "text/markdown", "text/csv", "application/json"],
        limit: 100,
      } : provider === "calendar" ? {
        calendarId: calendarId.trim() || "primary",
        upcomingDays: Math.min(365, Math.max(1, Number(calendarDays) || 14)),
        limit: 100,
      } : provider === "github" ? {
        includeIssues: githubIssues,
        includePulls: githubPulls,
        includeReleases: githubReleases,
        codeQuery: githubCodeQuery.trim(),
        paths: githubPaths.split(",").map((value) => value.trim()).filter(Boolean),
        limit: 100,
      } : undefined;
      const source = await request<Source>("/api/sources", {
        method: "POST",
        body: JSON.stringify({ provider, title, content, repo, token, ...(selection ? { selection } : {}) }),
      });
      onState((current) => ({ ...current, sources: [source, ...current.sources.filter((item) => item.id !== source.id)] }));
      setOpen(false);
      setTitle("");
      setContent("");
      setRepo("");
      setToken("");
      onNotice("Source added.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Source could not be added.");
    } finally {
      setSaving(false);
    }
  };
  const sync = async (id: string) => {
    setBusy(id);
    try {
      const result = await request<Source>(`/api/sources/${id}/sync`, {
        method: "POST",
      });
      onState((current) => ({
        ...current,
        sources: current.sources.map((source) =>
          source.id === id ? result : source,
        ),
      }));
      onNotice("Source synced.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Source could not sync.");
      const refreshed = await request<State>("/api/state").catch(() => null);
      if (refreshed) onState((current) => ({ ...current, sources: refreshed.sources }));
    } finally {
      setBusy(null);
    }
  };
  const syncAll = async () => {
    if (syncingAll) return;
    setSyncingAll(true);
    try {
      let cursor: string | undefined;
      let total = 0;
      let attempted = 0;
      let synced = 0;
      let failed = 0;
      do {
        const result = await request<{ total: number; attempted: number; synced: number; failed: number; hasMore: boolean; nextCursor: string | null }>("/api/sources/sync-all", { method: "POST", body: JSON.stringify(cursor ? { cursor } : {}) });
        total = result.total;
        attempted += result.attempted;
        synced += result.synced;
        failed += result.failed;
        setSyncProgress(`${attempted} of ${total}`);
        cursor = result.hasMore ? result.nextCursor || undefined : undefined;
      } while (cursor);
      const refreshed = await request<State>("/api/state");
      onState((current) => ({ ...current, sources: refreshed.sources, settings: refreshed.settings }));
      const parts = [`Updated ${synced} of ${total} sources`];
      if (failed) parts.push(`${failed} need attention`);
      onNotice(parts.join(" · "));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Sources could not be refreshed.");
    } finally {
      setSyncingAll(false);
      setSyncProgress("");
    }
  };
  const remove = async (id: string) => {
    if (
      !(await confirm("Remove this source and its saved captures from Oron? Connector credentials remain in Settings."))
    )
      return;
    try {
      await request(`/api/sources/${id}`, { method: "DELETE" });
      onState((current) => ({
        ...current,
        sources: current.sources.filter((source) => source.id !== id),
      }));
      onNotice("Source removed.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Source could not be removed.");
    }
  };
  return (
    <section className="page sources-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Grounding and context</p>
          <h1>Sources</h1>
          <p>
            Only connected sources are used when you ask Oron to draw on your
            history.
          </p>
        </div>
        {state.sources.length > 0 && !open && <Button variant="default" size="default" className="primary-button" onClick={() => setOpen(true)}>
          <Plus size={16} aria-hidden="true" /> Add source
        </Button>}
      <PageIllustration page="sources" /></header>
      <div className="source-status-strip"><Badge variant="outline" className="source-stat"><Archive size={13} aria-hidden="true" />{state.sources.length} connected</Badge><Badge variant="outline" className="source-stat"><Check size={13} aria-hidden="true" />{state.sources.filter((source) => source.status === "ready" || source.status === "stale").length} available to use</Badge>{state.sources.some((source) => source.status === "stale") && <Badge variant="outline" className="source-stat">{state.sources.filter((source) => source.status === "stale").length} saved copies need refresh</Badge>}<span>One shared knowledge library for chat and briefs</span></div>
      {open && (
        <Card className="p-5 gap-4"><Form className="source-form flex flex-col gap-4" onSubmit={add}>
          <div className="form-head">
            <h2>Add a source</h2>
            <Button variant="ghost" size="icon"
              type="button"
              className="icon-button"
              onClick={() => setOpen(false)}
              aria-label="Close"
            >
              <X size={17} aria-hidden="true" />
            </Button>
          </div>
          <div className="provider-pills" role="group" aria-label="Source type">
            {(["note", "gmail", "drive", "calendar", "github", "notion"] as const).map((choice) => (
              <Button variant="ghost" size="default"
                type="button"
                key={choice}
                aria-pressed={provider === choice}
                className={provider === choice ? "selected" : ""}
                onClick={() => setProvider(choice)}
              >
                {choice === "note"
                  ? "Notebook"
                  : choice === "gmail"
                    ? "Gmail"
                    : choice === "drive"
                    ? "Drive"
                    : choice === "calendar"
                      ? "Calendar"
                  : choice === "github"
                    ? "GitHub"
                    : "Notion"}
              </Button>
            ))}
          </div>
          {provider === "note" ? (
            <>
              <Field>
<FieldLabel>Title</FieldLabel>
<Input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Notebook title"
                  required
                  autoFocus
                />
              </Field>
              <Field>
<FieldLabel>Notes</FieldLabel>
<Textarea
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  rows={5}
                  placeholder="Paste notes, links, or context…"
                  required
                />
              </Field>
            </>
          ) : provider === "gmail" ? (
            <div className="source-selection-fields">
              <Field>
                <FieldLabel htmlFor="source-gmail-query">Gmail search</FieldLabel>
                <Input id="source-gmail-query" value={gmailQuery} onChange={(event) => setGmailQuery(event.target.value)} placeholder="in:inbox" autoFocus />
                <small className="field-hint">Use Gmail search operators to narrow the messages Oron imports.</small>
              </Field>
              <Field>
                <FieldLabel htmlFor="source-gmail-labels">Label IDs <span className="optional">optional, comma-separated</span></FieldLabel>
                <Input id="source-gmail-labels" value={gmailLabels} onChange={(event) => setGmailLabels(event.target.value)} placeholder="Label_123, Label_456" />
              </Field>
              <Field>
                <FieldLabel htmlFor="source-gmail-days">Look back days</FieldLabel>
                <Input id="source-gmail-days" type="number" inputMode="numeric" min={1} max={3650} value={gmailDays} onChange={(event) => setGmailDays(event.target.value)} />
              </Field>
              {!state.settings.googleConnected && <div className="source-access-note"><p>Connect or reconnect Google before importing Gmail.</p><Button type="button" variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("settings", "settings-connections")}>Open Google settings</Button></div>}
            </div>
          ) : provider === "drive" ? (
            <div className="source-selection-fields">
              <Field>
                <FieldLabel htmlFor="source-drive-folder">Drive folder ID <span className="optional">optional, leave blank for recent files</span></FieldLabel>
                <Input id="source-drive-folder" value={driveFolderId} onChange={(event) => setDriveFolderId(event.target.value)} placeholder="Folder ID from its Drive URL" autoFocus />
                <small className="field-hint">Google Docs, text, Markdown, CSV and JSON files are included.</small>
              </Field>
              {!state.settings.googleConnected && <div className="source-access-note"><p>Connect or reconnect Google before importing Drive files.</p><Button type="button" variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("settings", "settings-connections")}>Open Google settings</Button></div>}
            </div>
          ) : provider === "calendar" ? (
            <div className="source-selection-fields">
              <Field>
                <FieldLabel htmlFor="source-calendar-id">Calendar ID</FieldLabel>
                <Input id="source-calendar-id" value={calendarId} onChange={(event) => setCalendarId(event.target.value)} placeholder="primary" autoFocus />
              </Field>
              <Field>
                <FieldLabel htmlFor="source-calendar-days">Upcoming days</FieldLabel>
                <Input id="source-calendar-days" type="number" inputMode="numeric" min={1} max={365} value={calendarDays} onChange={(event) => setCalendarDays(event.target.value)} />
              </Field>
              <p className="field-hint">Calendar access is read-only. Existing Google connections must reconnect to grant Calendar access.</p>
              {!state.settings.googleConnected && <div className="source-access-note"><p>Connect or reconnect Google before importing Calendar events.</p><Button type="button" variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("settings", "settings-connections")}>Open Google settings</Button></div>}
            </div>
          ) : (
            <>
              <Field>
<FieldLabel htmlFor="source-repo">{provider === "github" ? "Repository" : "Page link"}</FieldLabel>
<Input
                  id="source-repo"
                  value={repo}
                  required
                  onChange={(event) => setRepo(event.target.value)}
                  placeholder={
                    provider === "github"
                      ? "owner/repository"
                      : "Notion page URL or page ID"
                  }
                  autoFocus
                />
              </Field>
              {provider === "github" && <div className="source-selection-fields">
                <fieldset className="source-option-group">
                  <legend>Include from this repository</legend>
                  <label><Checkbox checked={githubIssues} onCheckedChange={(checked) => setGithubIssues(checked === true)} /> Issues</label>
                  <label><Checkbox checked={githubPulls} onCheckedChange={(checked) => setGithubPulls(checked === true)} /> Pull requests</label>
                  <label><Checkbox checked={githubReleases} onCheckedChange={(checked) => setGithubReleases(checked === true)} /> Releases</label>
                </fieldset>
                <Field>
                  <FieldLabel htmlFor="source-github-query">Code search <span className="optional">optional</span></FieldLabel>
                  <Input id="source-github-query" value={githubCodeQuery} onChange={(event) => setGithubCodeQuery(event.target.value)} placeholder="Search terms" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="source-github-paths">Files to include <span className="optional">optional, comma-separated</span></FieldLabel>
                  <Input id="source-github-paths" value={githubPaths} onChange={(event) => setGithubPaths(event.target.value)} placeholder="README.md, docs/guide.md" />
                  <small className="field-hint">Select text files in the repository. Folders and binary files are skipped.</small>
                </Field>
              </div>}
              {provider === "notion" && <p className="field-hint">Oron reads this page and its nested pages where access permits. Share the page with your Notion integration first.</p>}
              {(provider === "github" || provider === "notion") && <Field>
<FieldLabel htmlFor="source-token">Access token <span className="optional">optional</span></FieldLabel>
<Input
                  id="source-token"
                  type="password"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder="Only used to connect this source"
                  autoComplete="off"
                />
              </Field>}
            </>
          )}
          <Button variant="default" size="default"
            className={`primary-button${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || (provider === "note" ? !title.trim() || !content.trim() : provider === "github" || provider === "notion" ? !repo.trim() : provider === "gmail" ? !gmailQuery.trim() || !state.settings.googleConnected : !state.settings.googleConnected)}
          >
            {saving && <Spinner />} Add source
          </Button>
        </Form></Card>
      )}
      <div className="sources-workbench">
      <aside className="sources-connect">
{state.sources.length > 0 && <div className="source-browser"><h2>Browse your library</h2><Suspense fallback={<p className="text-xs text-muted-foreground" role="status">Loading source browser…</p>}><SourceBrowser sources={state.sources} /></Suspense></div>}
      <GoogleSources
        connected={!!state.settings.googleConnected}
        onAddSource={(nextProvider) => { setProvider(nextProvider); setOpen(true); }}
        onConnect={() => onNavigate("settings", "settings-connections")}
      />
      </aside>
      <div className="sources-registry">
      <div className="section-head">
        <div>
          <h2>Connected sources</h2>
          <p>
            {state.sources.length} source{state.sources.length === 1 ? "" : "s"}{" "}
            available to chat and briefs.
          </p>
        </div>
        {state.sources.some((source) => source.provider !== "note") && <Button variant="outline" size="default" className={`secondary-button${syncingAll ? " is-busy" : ""}`} onClick={() => void syncAll()} disabled={syncingAll || busy !== null}>
          {syncingAll ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} {syncingAll ? `Syncing ${syncProgress || "library"}…` : "Sync all"}
        </Button>}
      </div>
      <div className="source-list">
        {state.sources.length === 0 && !open ? (
          <Empty
            icon={Archive}
            title="Give your conversations more context"
            text="Start with a note, a GitHub repository, or a Notion page. You choose which sources Oron uses in each chat."
            action={
              <Button variant="default" size="default" className="primary-button" onClick={() => setOpen(true)}>
                <Plus size={16} aria-hidden="true" /> Add source
              </Button>
            }
          />
        ) : (
          state.sources.map((source) => {
            const Icon = sourceIcon(source.provider);
            return (
              <article className="source-row" key={source.id} id={`source-${source.id}`} tabIndex={-1}>
                <IconStack className="h-12 w-11 shrink-0" aria-hidden="true"><Icon className="size-3" /></IconStack>
                <div className="source-detail">
                  <div>
                    <h2>{source.title}</h2>
                    <SourceStatus status={busy === source.id ? "syncing" : source.accessStatus === "revoked" ? "needs_auth" : source.status} label={source.accessStatus === "revoked" ? "Access revoked" : undefined} />
                  </div>
                  {source.url && (
                    <a
                      href={source.url}
                      target="_blank"
                      rel="noreferrer"
                      title={source.url}
                    >
                      <Link2 size={13} aria-hidden="true" />
                      <span>{shortUrl(source.url)}</span>
                    </a>
                  )}
                  <small>
                    {source.syncedAt || source.updatedAt
                      ? `Synced ${formatTime(source.syncedAt || source.updatedAt!)}`
                      : "Not synced yet"}
                  </small>
                  {(source.coverage || source.documentCount !== undefined || source.partial) && <small className="source-coverage">{source.documentCount !== undefined ? `${source.documentCount} items${source.coverage ? " · " : ""}` : ""}{source.coverage || ""}{source.partial ? " · Partial coverage" : ""}</small>}
                  {source.syncError && <small className="source-warning">Saved copy kept. Latest refresh failed: {source.syncError}</small>}
                </div>
                <div className="row-actions">
                  <Button variant="outline" size="default"
                    className={`secondary-button${busy === source.id ? " is-busy" : ""}`}
                    onClick={() => void sync(source.id)}
                    disabled={busy === source.id || syncingAll}
                  >
                    {busy === source.id ? (
                      <Spinner size={15} />
                    ) : (
                      <RefreshCw size={15} aria-hidden="true" />
                    )}{" "}
                    Sync
                  </Button>
                  <Button variant="destructive-outline" size="icon"
                    className="icon-button destructive"
                    onClick={() => void remove(source.id)}
                    aria-label={`Remove ${source.title}`}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </Button>
                </div>
              </article>
            );
          })
        )}
      </div>
      </div>
      </div>
    </section>
  );
}

function Drafts({
  state,
  onState,
  onError,
  onNotice,
}: {
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
}) {
  const confirm = useConfirm();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<Draft | null>(null);
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [fieldsText, setFieldsText] = useState("Full name:\nEmail:");
  const [saving, setSaving] = useState(false);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const fields = fieldsText
      .split("\n")
      .map((line) => {
        const [label, ...value] = line.split(":");
        return { label: label.trim(), value: value.join(":").trim() };
      })
      .filter((field) => field.label);
    if (!title.trim() || !url.trim()) return;
    setSaving(true);
    try {
      const draft = await request<Draft>("/api/drafts", {
        method: "POST",
        body: JSON.stringify({ title, url, fields }),
      });
      onState((current) => ({ ...current, drafts: [draft, ...current.drafts.filter((item) => item.id !== draft.id)] }));
      setCreating(false);
      setTitle("");
      setUrl("");
      setFieldsText("Full name:\nEmail:");
      setSelected(draft);
      onNotice("Draft saved for review.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Draft could not be saved.");
    } finally {
      setSaving(false);
    }
  };
  const approve = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const draft = await request<Draft>(`/api/drafts/${selected.id}/approve`, {
        method: "POST",
        body: JSON.stringify({ fields: selected.fields }),
      });
      onState((current) => ({
        ...current,
        drafts: current.drafts.map((item) =>
          item.id === draft.id ? draft : item,
        ),
      }));
      setSelected(draft);
      onNotice(draft.capability === "internal-receipt-pilot"
        ? "Pilot approved. You can use the one-time test submission now."
        : "Draft approved for manual handoff. Open the destination and submit it yourself.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Draft could not be approved.");
    } finally {
      setSaving(false);
    }
  };
  const executePilot = async () => {
    if (!selected || selected.status !== "approved" || selected.capability !== "internal-receipt-pilot" || saving) return;
    setSaving(true);
    try {
      const result = await request<{ status: string; receipt?: Draft["receipt"] }>(`/api/drafts/${encodeURIComponent(selected.id)}/execute`, { method: "POST", body: "{}" });
      const updated = { ...selected, status: result.status, receipt: result.receipt, receiptId: result.receipt?.id, approval: selected.approval ? { ...selected.approval, state: "consumed" as const } : selected.approval };
      setSelected(updated);
      onState((current) => ({ ...current, drafts: current.drafts.map((item) => item.id === updated.id ? updated : item) }));
      onNotice(result.status === "received" ? "The internal test form returned a receipt." : "Submission outcome needs reconciliation before any retry.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "The approved test could not be submitted.");
    } finally {
      setSaving(false);
    }
  };
  const reconcilePilot = async () => {
    if (!selected || saving) return;
    setSaving(true);
    try {
      const result = await request<{ status: string; receipt?: Draft["receipt"] | null }>(`/api/drafts/${encodeURIComponent(selected.id)}/reconcile`, { method: "POST", body: "{}" });
      const updated = { ...selected, status: result.status, receipt: result.receipt || undefined, receiptId: result.receipt?.id, approval: selected.approval && (result.status === "received" || result.status === "unknown") ? { ...selected.approval, state: "consumed" as const } : selected.approval };
      setSelected(updated);
      onState((current) => ({ ...current, drafts: current.drafts.map((item) => item.id === updated.id ? updated : item) }));
      onNotice(result.status === "received" ? "A verified receipt was found." : "No verified receipt was found. Do not submit again.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "The test outcome could not be checked.");
    } finally {
      setSaving(false);
    }
  };
  const remove = async (id: string) => {
    if (!(await confirm("Remove this draft?"))) return;
    try {
      await request(`/api/drafts/${id}`, { method: "DELETE" });
      onState((current) => ({
        ...current,
        drafts: current.drafts.filter((draft) => draft.id !== id),
      }));
      setSelected(null);
      onNotice("Draft removed.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Draft could not be removed.");
    }
  };
  return (
    <section className="page drafts-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Review before you act</p>
          <h1>Drafts</h1>
          <p>
            External forms, including Luma, stay a manual handoff. The internal test form can return a one-use receipt after review and approval.
          </p>
        </div>
        <Button variant="outline" size="default"
          className="secondary-button"
          onClick={() => setCreating((value) => !value)}
          aria-expanded={creating}
        >
          <Plus size={16} aria-hidden="true" /> Enter fields manually
        </Button>
      <PageIllustration page="drafts" /></header>
      {creating && (
        <Card className="p-5 gap-4"><Form className=" flex flex-col gap-4" onSubmit={create}>
          <div className="form-head">
            <h2>New form draft</h2>
            <Button variant="ghost" size="icon"
              type="button"
              className="icon-button"
              onClick={() => setCreating(false)}
              aria-label="Close"
            >
              <X size={17} aria-hidden="true" />
            </Button>
          </div>
          <Field>
<FieldLabel>Draft name</FieldLabel>
<Input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Luma event RSVP"
              required
              autoFocus
            />
          </Field>
          <Field>
<FieldLabel>Form URL</FieldLabel>
<Input
              type="url"
              required
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://…"
            />
          </Field>
          <Field>
<FieldLabel>Fields <span className="optional">one per line: Label: value</span></FieldLabel>
<Textarea
              rows={5}
              value={fieldsText}
              onChange={(event) => setFieldsText(event.target.value)}
            />
          </Field>
          <Button variant="default" size="default"
            className={`primary-button${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || !title.trim() || !url.trim() || !fieldsText.trim()}
          >
            {saving && <Spinner />} Save for review
          </Button>
        </Form></Card>
      )}
      <div className="draft-workbench">
      <aside className="draft-intake">
      <DraftGenerator
        onCreated={async () => {
          const refreshed = await request<State>("/api/state");
          onState((current) => ({ ...current, drafts: refreshed.drafts }));
          onNotice("Draft prepared. Review every answer.");
        }}
        onError={onError}
      />
      </aside>
      <div className={`draft-layout${state.drafts.length ? "" : " is-single"}`}>
        <div className="draft-list">
          <div className="draft-queue-head"><h2>Review queue</h2><span>{state.drafts.length}</span></div>
          {state.drafts.length === 0 ? (
            <Empty
              icon={FilePenLine}
              title="No drafts waiting"
              text="Create a form draft to review its destination and fields before you use it."
              action={!creating ? <Button variant="outline" size="default" className="secondary-button" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />Enter fields manually</Button> : undefined}
            />
          ) : (
            state.drafts.map((draft) => (
              <Button variant="ghost" size="default"
                className={
                  selected?.id === draft.id ? "draft-row selected" : "draft-row"
                }
                key={draft.id}
                aria-pressed={selected?.id === draft.id}
                onClick={() =>
                  setSelected({ ...draft, fields: [...draft.fields] })
                }
              >
                <div>
                  <span className={`draft-status ${draft.status}`}>
                    {draft.status.replaceAll("_", " ")}
                  </span>
                  <h2>{draft.title}</h2>
                  <p>
                    {draft.fields.length} field
                    {draft.fields.length === 1 ? "" : "s"} · {shortUrl(draft.url)}
                  </p>
                </div>
                <ChevronRight size={17} aria-hidden="true" />
              </Button>
            ))
          )}
        </div>
        {!selected && state.drafts.length > 0 && <Card render={<div />} className="draft-preview-empty"><FilePenLine size={24} aria-hidden="true" /><h2>Choose a draft to review.</h2><p>Check its destination and refine every answer before you approve the handoff.</p></Card>}
        {selected && (
          <Card render={<article />} className="draft-editor">
            <div className="draft-editor-head">
              <div>
                <span className={`draft-status ${selected.status}`}>
                  {selected.status.replaceAll("_", " ")}
                </span>
                <h2>{selected.title}</h2>
                <a
                  href={selected.url}
                  target="_blank"
                  rel="noreferrer"
                  title={selected.url}
                >
                  <Globe2 size={14} aria-hidden="true" /> Open form
                </a>
              </div>
              <div className="row-actions">
                <Button variant="ghost" size="icon"
                  className="icon-button"
                  onClick={() => setSelected(null)}
                  aria-label="Close draft"
                >
                  <X size={17} aria-hidden="true" />
                </Button>
                <Button variant="destructive-outline" size="icon"
                  className="icon-button destructive"
                  onClick={() => void remove(selected.id)}
                  aria-label="Remove draft"
                >
                  <Trash2 size={16} aria-hidden="true" />
                </Button>
              </div>
            </div>
            <p className="review-note">
              <ShieldCheck size={15} aria-hidden="true" /> Review every field. {selected.capability === "internal-receipt-pilot" ? "Only the internal test form is supported for a one-use submission." : selected.manualFallback || "This draft is a manual handoff; Oron will not submit it."}
            </p>
            {selected.approval?.state === "pending" && <p className="draft-expiry-note">Approval expires {formatStamp(selected.approval.expiresAt).full}. Editing a field requires approval again.</p>}
            <div className="field-editor">
              {selected.fields.map((field, index) => (
                <Field key={`${field.label}-${index}`}>
<FieldLabel>{field.label}</FieldLabel>
<Input
                    value={field.value}
                    onChange={(event) => {
                      const next = {
                        ...selected,
                        status: "draft",
                        approval: null,
                        receipt: undefined,
                        receiptId: undefined,
                        fields: selected.fields.map((item, i) =>
                          i === index
                            ? { ...item, value: event.target.value }
                            : item,
                        ),
                      };
                      setSelected(next);
                      onState((current) => ({
                        ...current,
                        drafts: current.drafts.map((item) =>
                          item.id === next.id ? next : item,
                        ),
                      }));
                    }}
                  />
                </Field>
              ))}
            </div>
            {selected.status !== "received" && selected.status !== "unknown" && <Button variant="default" size="default"
              className={`primary-button${saving ? " is-busy" : ""}`}
              onClick={() => void approve()}
              disabled={selected.status === "ready_to_use" || selected.status === "approved" || saving}
            >
              {saving ? <Spinner /> : selected.status === "ready_to_use" || selected.status === "approved" ? <Check size={16} aria-hidden="true" /> : null}
              {selected.status === "ready_to_use" || selected.status === "approved" ? "Approved" : "Approve reviewed answers"}
            </Button>}
            {selected.status === "approved" && selected.capability === "internal-receipt-pilot" && <Button variant="outline" size="default" className="secondary-button" onClick={() => void executePilot()} disabled={saving}>{saving ? <Spinner /> : <Check size={15} aria-hidden="true" />} Submit approved test</Button>}
            {(selected.status === "unknown" || selected.status === "approved" || selected.status === "received") && selected.capability === "internal-receipt-pilot" && <Button variant="outline" size="default" className="secondary-button" onClick={() => void reconcilePilot()} disabled={saving}>{saving ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} Check receipt</Button>}
            {selected.receipt && <div className="form-receipt" role="status"><Check size={16} aria-hidden="true" /><div><strong>Test receipt verified</strong><small>Received {selected.receipt.receivedAt ? formatStamp(selected.receipt.receivedAt).full : ""} · {selected.receipt.scope || "internal test"}</small></div></div>}
            {selected.status === "unknown" && <p className="draft-expiry-note">No confirmed result yet. Check the receipt before taking any further action.</p>}
          </Card>
        )}
      </div>
      </div>
    </section>
  );
}

function ThemeChoice({
  theme,
  onTheme,
}: {
  theme: Theme;
  onTheme: (next: Theme) => void;
}) {
  const options: { id: Theme; label: string; icon: typeof Sun }[] = [
    { id: "system", label: "System", icon: Monitor },
    { id: "light", label: "Light", icon: Sun },
    { id: "dark", label: "Dark", icon: Moon },
  ];
  return (
    <div className="theme-choice" role="group" aria-label="Colour theme">
      {options.map(({ id, label, icon: Icon }) => (
        <Button variant="outline" size="default"
          type="button"
          key={id}
          aria-pressed={theme === id}
          className={theme === id ? "bg-accent" : ""}
          onClick={() => onTheme(id)}
        >
          <Icon size={14} aria-hidden="true" /> {label}
        </Button>
      ))}
    </div>
  );
}

function AccentChoice({
  accent,
  onAccent,
}: {
  accent: AccentSet;
  onAccent: (next: AccentSet) => void;
}) {
  const options: { id: AccentSet; label: string; detail: string }[] = [
    { id: "aurora", label: "Aurora", detail: "Violet · rose" },
    { id: "tide", label: "Tide", detail: "Teal · blue" },
    { id: "citrus", label: "Citrus", detail: "Amber · coral" },
    { id: "slate", label: "Slate", detail: "Mist · ink" },
  ];
  return (
    <RadioGroup className="palette-options" aria-label="Gradient colour set" value={accent} onValueChange={value => onAccent(value as AccentSet)}>{options.map(({id,label,detail}) => <label key={id} className="palette-option" data-palette={id}><Radio value={id} aria-label={label + " gradient colour set"} /><span className="accent-swatch" aria-hidden="true" /><strong>{label}</strong><small>{detail}</small></label>)}</RadioGroup>
  );
}

function Settings({
  state,
  onState,
  onError,
  onNotice,
  theme,
  onTheme,
  accent,
  onAccent,
  onNavigate,
}: {
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
  theme: Theme;
  onTheme: (next: Theme) => void;
  accent: AccentSet;
  onAccent: (next: AccentSet) => void;
  onNavigate: Navigate;
}) {
  const [telegramToken, setTelegramToken] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [notionToken, setNotionToken] = useState("");
  const [link, setLink] = useState<{
    code: string;
    username?: string;
    expiresAt: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [checkingIntegrations, setCheckingIntegrations] = useState(false);
  const [integrationHealth, setIntegrationHealth] = useState<{ checkedAt: string; integrations: IntegrationCheck[] } | null>(null);
  const briefReady = state.brief?.enabled === true && state.brief.triggerReady === true && state.brief.deliveryReady === true;
  const dirty = !!telegramToken || !!githubToken || !!notionToken;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await request<{ ok: true }>("/api/settings", {
        method: "POST",
        body: JSON.stringify({
          telegramToken: telegramToken || undefined,
          githubToken: githubToken || undefined,
          notionToken: notionToken || undefined,
        }),
      });
      const refreshed = await request<State>("/api/state");
      onState((current) => ({ ...current, settings: refreshed.settings, status: refreshed.status }));
      setTelegramToken("");
      setGithubToken("");
      setNotionToken("");
      onNotice("Settings updated.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Settings could not be saved.");
    } finally {
      setSaving(false);
    }
  };
  const linkTelegram = async () => {
    setTelegramBusy(true);
    try {
      setLink(await request("/api/telegram/link", { method: "POST" }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Telegram could not be linked.");
    } finally {
      setTelegramBusy(false);
    }
  };
  const poll = async () => {
    setTelegramBusy(true);
    try {
      const result = await request<{ processed: number }>(
        "/api/telegram/poll",
        { method: "POST" },
      );
      const refreshed = await request<State>("/api/state");
      onState((current) => ({ ...current, settings: refreshed.settings, status: refreshed.status }));
      if (refreshed.settings.telegramLinked) setLink(null);
      onNotice(
        refreshed.settings.telegramLinked
          ? "Telegram is linked."
          : result.processed
            ? "Telegram updated, but the link is still waiting."
            : "No new Telegram link found yet.",
      );
    } catch (e) {
      onError(e instanceof Error ? e.message : "Unable to check Telegram.");
    } finally {
      setTelegramBusy(false);
    }
  };
  const checkConnections = async () => {
    if (checkingIntegrations) return;
    setCheckingIntegrations(true);
    try {
      setIntegrationHealth(await request("/api/integrations/check", { method: "POST", body: "{}" }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Connections could not be checked.");
    } finally {
      setCheckingIntegrations(false);
    }
  };
  const download = async () => {
    setExporting(true);
    try {
      const response = await fetch("/api/export");
      if (!response.ok) throw new Error("Export could not be created.");
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = "oron-export.md";
      anchor.click();
      URL.revokeObjectURL(href);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Export could not be created.");
    } finally {
      setExporting(false);
    }
  };
  return (
    <section className="page settings-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Control and connections</p>
          <h1>Settings</h1>
          <p>Connections and tokens stay server-side and can be changed here.</p>
        </div>
        <Button variant="outline" size="default" className="secondary-button" onClick={() => void download()} disabled={exporting}>
          {exporting ? <Spinner /> : <ArrowDownToLine size={16} aria-hidden="true" />} {exporting ? "Exporting…" : "Export data"}
        </Button>
      <PageIllustration page="settings" /></header>
      <div className="settings-workbench">
      <div className="settings-jump" role="group" aria-label="Settings sections">
        {["Appearance", "Delivery", "Connections", "Models"].map((label) => <Button variant="ghost" size="default" key={label} type="button" onClick={() => {
          const heading = document.getElementById(`settings-${label.toLowerCase()}`);
          heading?.scrollIntoView({ block: "start", behavior: "instant" });
          heading?.focus({ preventScroll: true });
        }}>{label}</Button>)}
      </div>
      <Form onSubmit={save} className="settings-form">
        <div className="settings-group settings-appearance-group">
          <h2 id="settings-appearance" tabIndex={-1}>Appearance</h2>
          <Card render={<section />} className="settings-card">
            <div className="settings-title">
              <Palette size={19} aria-hidden="true" />
              <div>
                <h2>Theme</h2>
                <p>
                  System follows your device. Your choice is remembered on this
                  browser only.
                </p>
              </div>
            </div>
            <ThemeChoice theme={theme} onTheme={onTheme} />
          </Card>
          <Card render={<section />} className="settings-card accent-card">
            <div className="settings-title">
              <Palette size={19} aria-hidden="true" />
              <div>
                <h2>Gradient colour set</h2>
                <p>Choose a quiet gradient for the Oron mark and interface accents.</p>
              </div>
            </div>
            <AccentChoice accent={accent} onAccent={onAccent} />
          </Card>
        </div>

        <div className="settings-group settings-delivery-group">
          <h2 id="settings-delivery" tabIndex={-1}>Delivery</h2>
          <Card render={<section />} className="settings-card">
            <div className="settings-title">
              <Bell size={19} aria-hidden="true" />
              <div>
                <h2>Morning brief</h2>
                <p>
                  {briefReady ? `Delivery is ready for ${state.brief?.briefTime || state.settings.briefTime} (${state.brief?.timeZone || state.settings.timeZone || "Europe/London"}).` : state.brief?.enabled ? "Schedule is saved, but scheduler or Telegram delivery setup is incomplete." : "The brief is currently on demand. Configure its time, time zone and delivery state."}
                </p>
              </div>
            </div>
            <Button type="button" variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("brief")}>Manage brief delivery</Button>
          </Card>
          <Card render={<section />} className="settings-card">
            <div className="settings-title">
              <MessageCircle size={19} aria-hidden="true" />
              <div>
                <h2>Telegram</h2>
                <p>
                  {state.settings.telegramLinked
                    ? `Linked${state.settings.telegramUsername ? ` as ${state.settings.telegramUsername}` : ""}`
                    : "Reach Oron from your phone by linking a bot."}
                </p>
              </div>
              <StatusDot
                active={state.settings.telegramLinked}
                label={state.settings.telegramLinked ? "Linked" : "Not linked"}
              />
            </div>
            {state.settings.telegramLinked && state.settings.hasTelegramToken && state.settings.telegramMode === "private-polling" && <p className="field-hint">Checks messages while this app is open. Closed-app replies depend on hourly updates or a companion service.</p>}
            {!state.settings.telegramLinked && (
              <div className="telegram-link">
                {link ? (
                  <>
                    <p>
                      Open Telegram before the link expires{" "}
                      {formatTime(link.expiresAt)}. If the link does not open,
                      send <strong>/start {link.code}</strong> to{" "}
                      {link.username
                        ? `@${link.username.replace(/^@/, "")}`
                        : "your Oron bot"}
                      .
                    </p>
                    {link.username ? (
                      <a
                        className="secondary-button"
                        href={`https://t.me/${encodeURIComponent(link.username.replace(/^@/, ""))}?start=${encodeURIComponent(link.code)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Link2 size={15} aria-hidden="true" /> Open Telegram
                      </a>
                    ) : (
                      <code>/start {link.code}</code>
                    )}
                    <Button variant="outline" size="default"
                      type="button"
                      className="secondary-button"
                      onClick={() => void poll()}
                      disabled={telegramBusy}
                    >
                      {telegramBusy ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} Check link
                    </Button>
                  </>
                ) : (
                  <Button variant="outline" size="default"
                    type="button"
                    className="secondary-button"
                    onClick={() => void linkTelegram()}
                    disabled={telegramBusy || !state.settings.hasTelegramToken}
                  >
                    <Link2 size={15} aria-hidden="true" /> Get link code
                  </Button>
              )}
              {!state.settings.hasTelegramToken && <p>Save your bot token below to create a link code.</p>}
              </div>
            )}
            <Field>
<FieldLabel>Bot token{" "}
              <span className="optional">
                {state.settings.hasTelegramToken
                  ? "configured — leave blank to keep"
                  : "required to enable"}
              </span></FieldLabel>
<Input
                type="password"
                value={telegramToken}
                onChange={(event) => setTelegramToken(event.target.value)}
                placeholder="Telegram bot token"
                autoComplete="new-password"
              />
            </Field>
          </Card>
        </div>

        <div className="settings-group settings-connections-group">
          <h2 id="settings-connections" tabIndex={-1}>Connections</h2>
          <Card className="settings-card integration-health-card">
            <div className="settings-title">
              <ShieldCheck size={19} aria-hidden="true" />
              <div>
                <h2>Integration health</h2>
                <p>Check credentials and read access across Oron’s connected services.</p>
              </div>
              <Button variant="outline" size="default" className="secondary-button" type="button" onClick={() => void checkConnections()} disabled={checkingIntegrations}>
                {checkingIntegrations ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />}
                {checkingIntegrations ? "Checking…" : "Check all"}
              </Button>
            </div>
            {integrationHealth && <div className="integration-health-list" aria-live="polite">
              {integrationHealth.integrations.map((integration) => <div className="integration-health-row" key={integration.provider}>
                <div><strong>{integration.provider === "github" ? "GitHub" : integration.provider === "notion" ? "Notion" : integration.provider === "google" ? "Google" : "Telegram"}</strong><small>{integration.detail}</small></div>
                <SourceStatus status={integration.status === "needs_attention" ? "error" : integration.status === "not_connected" ? "idle" : "connected"} />
              </div>)}
              <small className="integration-health-time">Checked {formatTime(integrationHealth.checkedAt)}</small>
            </div>}
          </Card>
          <GoogleConnection
            settings={state.settings}
            onRefresh={async () => {
          const refreshed = await request<State>("/api/state");
          onState((current) => ({ ...current, sources: refreshed.sources, settings: refreshed.settings }));
        }}
            onError={onError}
          />
          <Card render={<section />} className="settings-card">
            <div className="settings-title">
              <KeyRound size={19} aria-hidden="true" />
              <div>
                <h2>Source access</h2>
                <p>Optional direct connections for GitHub and Notion.</p>
              </div>
            </div>
            <Field>
<FieldLabel>GitHub token</FieldLabel>
<Input
                type="password"
                value={githubToken}
                onChange={(event) => setGithubToken(event.target.value)}
                placeholder="Leave blank to keep current access"
                autoComplete="new-password"
              />
            </Field>
            <Field>
<FieldLabel>Notion token</FieldLabel>
<Input
                type="password"
                value={notionToken}
                onChange={(event) => setNotionToken(event.target.value)}
                placeholder="Leave blank to keep current access"
                autoComplete="new-password"
              />
            </Field>
          </Card>
        </div>

        <div className="settings-group settings-models-group">
          <h2 id="settings-models" tabIndex={-1}>Models</h2>
          <Card render={<section />} className="settings-card model-card">
            <div className="settings-title">
              <Cpu size={19} aria-hidden="true" />
              <div>
                <h2>Routing</h2>
                <p>Set by your workspace policy and shown here for reference.</p>
              </div>
            </div>
            <dl>
              <div>
                <dt>Fast tasks</dt>
                <dd>{state.settings.models.fast}</dd>
              </div>
              <div>
                <dt>Default</dt>
                <dd>{state.settings.models.default}</dd>
              </div>
            </dl>
          </Card>
          <OronModelMetrics />
        </div>

        {dirty && <div className="settings-actions">
          <small>You have unsaved changes.</small>
          <Button variant="default" size="default"
            className={`primary-button save-settings${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || !dirty}
          >
            {saving && <Spinner />} Save settings
          </Button>
        </div>}
      </Form>
      </div>
    </section>
  );
}
