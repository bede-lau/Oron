"use client";
import { Form } from "@/components/ui/form";
import { Collapsible, CollapsibleTrigger, CollapsiblePanel } from "@/components/ui/collapsible";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";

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
  LoaderCircle,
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
  updatedAt?: string | number;
  syncedAt?: string | number;
  syncError?: string;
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
    hasGithubToken?: boolean;
    hasNotionToken?: boolean;
    telegramLinked: boolean;
    telegramUsername?: string;
    hasTelegramToken: boolean;
    models: { fast: string; default: string };
    briefTime: string;
  };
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
  if (
    content &&
    typeof content === "object" &&
    "summary" in content &&
    typeof content.summary === "string"
  )
    return content as Reply;
  if (typeof content !== "string") return null;
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed.summary === "string") return parsed as Reply;
  } catch {
    /* Plain user content. */
  }
  return null;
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
  const [theme, setTheme] = useTheme();
  const [accent, setAccent] = useAccent();
  const mainRef = useRef<HTMLElement>(null);
  usePageMotion(mainRef, page, Boolean(state));
  const pendingSection = useRef<string | undefined>(undefined);
  const updateState = useCallback<StateUpdater>((update) => {
    setState((current) => current ? (typeof update === "function" ? update(current) : update) : current);
  }, []);

  const navigate = useCallback<Navigate>((next, section) => {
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
    void refresh();
  }, []);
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
    (d) => d.status !== "ready_to_use",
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
            state={state}
            onState={updateState}
            onError={setError}
            onNotice={setNotice}
            onNavigate={navigate}
          />
        </div>
        {visited.includes("brief") && <div className="workspace-view" hidden={page !== "brief"}><Brief state={state} onError={setError} onNavigate={navigate} /></div>}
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
          />
        </div>}
      </main>
    </SidebarProvider>
  );
}

function Chat({
  active,
  state,
  onState,
  onError,
  onNotice,
  onNavigate,
}: {
  active: boolean;
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
  onNavigate: Navigate;
}) {
  const confirm = useConfirm();
  const [message, setMessage] = useState("");
  const [web, setWeb] = useState(false);
  const [sending, setSending] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyQuery, setHistoryQuery] = useState("");
  const [historySearchOpen, setHistorySearchOpen] = useState(false);
  const [compactChat, setCompactChat] = useState(false);
  const [conversationBusy, setConversationBusy] = useState(false);
  const [olderBusy, setOlderBusy] = useState(false);
  const drafts = useRef(new Map<string, ComposerDraft>());
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const pendingAttachmentsRef = useRef<PendingAttachment[]>([]);
  const attachmentUrls = useRef(new Set<string>());
  const [attachmentMenuOpen, setAttachmentMenuOpen] = useState(false);
  const imagePickerRef = useRef<HTMLInputElement>(null);
  const filePickerRef = useRef<HTMLInputElement>(null);
  const scrollBefore = useRef<{ height: number; top: number } | null>(null);
  const currentConversation = state.conversations.find(chat => chat.id === state.activeConversationId);
  const [composerFocused, setComposerFocused] = useState(false);
  const [promptSearchOpen, setPromptSearchOpen] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [sourceIds, setSourceIds] = useState<string[]>(
    state.sources.filter((s) => s.status === "ready" || s.status === "stale").map((s) => s.id),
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
  }, []);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 760px)");
    const sync = () => {
      setCompactChat(query.matches);
      if (!query.matches) setHistoryOpen(false);
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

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

  useEffect(() => setLocalMessages(state.messages), [state.messages]);
  useEffect(() => {
    const available = state.sources.filter((source) => source.status === "ready" || source.status === "stale").map((source) => source.id);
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

  useEffect(() => {
    if (!active) {
      setHistoryOpen(false);
      setHistorySearchOpen(false);
      setHistoryQuery("");
      setAttachmentMenuOpen(false);
    }
  }, [active]);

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
      optimistic = { id: `local-${Date.now()}`, role: "user", content: value, attachments: files.map(({ file, ...attachment }) => attachment), conversationId, createdAt: Date.now() };
      setLocalMessages(items => [...items, optimistic!]);
      let body: FormData | string = JSON.stringify({ message: value, web, sourceIds, conversationId });
      if (files.length) {
        body = new FormData();
        body.set("message", value);
        body.set("conversationId", conversationId);
        body.set("web", String(web));
        body.set("sourceIds", JSON.stringify(sourceIds));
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
            <Input ref={historySearchRef} value={historyQuery} onChange={event => setHistoryQuery(event.target.value)} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); setHistorySearchOpen(false); setHistoryQuery(""); historyCloseRef.current?.focus(); } }} aria-label="Search conversations" placeholder="Search messages…" />
          ) : <h2>Messages</h2>}
          <Button variant="ghost" size="icon-sm" className="chat-inbox-search" aria-label={historySearchOpen ? "Close conversation search" : "Search conversations"} aria-expanded={historySearchOpen} onClick={() => { setHistorySearchOpen(value => !value); setHistoryQuery(""); }}>{historySearchOpen ? <X aria-hidden="true" /> : <Search aria-hidden="true" />}</Button>
          <Button variant="ghost" size="icon-sm" ref={historyCloseRef} className="chat-inbox-close" aria-label="Close conversation list" onClick={dismissHistory}><X aria-hidden="true" /></Button>
        </div>
        <div className="chat-inbox-list" aria-label="Your conversations">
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
          {state.conversationCursor && <Button variant="ghost" size="sm" className="chat-load-older" disabled={conversationBusy} onClick={() => void loadChats()}>{conversationBusy ? "Loading…" : "Load older messages"}</Button>}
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
          <Button variant="ghost" size="icon-sm" className={web ? "chat-icon-button chat-web-button is-selected" : "chat-icon-button chat-web-button"} title="Toggle web search" aria-label="Web search" aria-pressed={web} onClick={() => setWeb(value => !value)}><Globe2 aria-hidden="true" /><span>Web</span></Button>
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
            {localMessages.map((item, index) => {
              const previous = localMessages[index - 1];
              const stamp = formatStamp(item.createdAt);
              const previousAt = toDate(previous?.createdAt)?.getTime();
              const currentAt = toDate(item.createdAt)?.getTime();
              const continuation =
                !!previous &&
                previous.role === item.role &&
                previousAt !== undefined &&
                currentAt !== undefined &&
                currentAt - previousAt < 5 * 60 * 1000;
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
            <PopoverTrigger render={<Button variant="ghost" size="icon" />} className="composer-source-control" title="Add images or files" aria-label="Add images, files, or sources" disabled={sending || conversationBusy || olderBusy}><Plus size={20} aria-hidden="true" /></PopoverTrigger>
            <PopoverPopup side="top" align="start" className="composer-add-menu source-popover">
              <div className="composer-add-actions">
                <Button variant="ghost" type="button" disabled={pendingAttachments.length >= MAX_CHAT_ATTACHMENTS} onClick={() => { setAttachmentMenuOpen(false); imagePickerRef.current?.click(); }}><ImagePlus aria-hidden="true" />Add images</Button>
                <Button variant="ghost" type="button" disabled={pendingAttachments.length >= MAX_CHAT_ATTACHMENTS} onClick={() => { setAttachmentMenuOpen(false); filePickerRef.current?.click(); }}><FileText aria-hidden="true" />Add files</Button>
              </div>
              <p className="composer-file-help">Up to {MAX_CHAT_ATTACHMENTS} files · {MAX_CHAT_ATTACHMENT_BYTES / (1024 * 1024)} MB each · {MAX_CHAT_ATTACHMENT_TOTAL_BYTES / (1024 * 1024)} MB total</p>
              {state.sources.length > 0 && <>
                <div className="composer-context-heading">Connected sources <span>{sourceIds.length}/{state.sources.length} selected</span></div>
                <div className="source-selection">{state.sources.map(source => <label key={source.id}><Checkbox checked={sourceIds.includes(source.id)} disabled={source.status !== "ready" && source.status !== "stale"} onCheckedChange={checked => setSourceIds(ids => checked ? [...ids, source.id] : ids.filter(id => id !== source.id))} aria-label={source.title} /><span className="source-selection-copy"><strong>{source.title}</strong><small>{source.provider}</small><SourceStatus status={source.status} /></span></label>)}</div>
              </>}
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
  onError,
  onNavigate,
}: {
  state: State;
  onError: (e: string) => void;
  onNavigate: Navigate;
}) {
  const [brief, setBrief] = useState<Reply | null>(null);
  const [loading, setLoading] = useState(false);
  const readyCount = state.sources.filter((source) => source.status === "ready" || source.status === "stale").length;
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
      <div className="brief-dateline"><span>{new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "Europe/London" })}</span><Badge variant="outline">On demand</Badge></div>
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
            <p><Clock3 size={15} aria-hidden="true" />Automatic delivery is off. Your preferred time is {state.settings.briefTime || "not set"}.</p>
          </aside>
        </div>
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
  const [provider, setProvider] = useState<"github" | "notion" | "note">("note");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [repo, setRepo] = useState("");
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncProgress, setSyncProgress] = useState("");

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const source = await request<Source>("/api/sources", {
        method: "POST",
        body: JSON.stringify({ provider, title, content, repo, token }),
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
            {(["note", "github", "notion"] as const).map((choice) => (
              <Button variant="ghost" size="default"
                type="button"
                key={choice}
                aria-pressed={provider === choice}
                className={provider === choice ? "selected" : ""}
                onClick={() => setProvider(choice)}
              >
                {choice === "note"
                  ? "Notebook"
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
          ) : (
            <>
              <Field>
<FieldLabel>{provider === "github" ? "Repository" : "Page link"}</FieldLabel>
<Input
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
              <Field>
<FieldLabel>Access token <span className="optional">optional</span></FieldLabel>
<Input
                  type="password"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder="Only used to connect this source"
                  autoComplete="off"
                />
              </Field>
            </>
          )}
          <Button variant="default" size="default"
            className={`primary-button${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || (provider === "note" ? !title.trim() || !content.trim() : !repo.trim())}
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
        onConnect={() => onNavigate("settings", "settings-connections")}
        onRefresh={async () => {
          const refreshed = await request<State>("/api/state");
          onState((current) => ({ ...current, sources: refreshed.sources, settings: refreshed.settings }));
        }}
        onError={onError}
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
                    <SourceStatus status={busy === source.id ? "syncing" : source.status} />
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
      onNotice(
        "Draft marked ready to use. Complete the form yourself when ready.",
      );
    } catch (e) {
      onError(e instanceof Error ? e.message : "Draft could not be approved.");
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
            Prepare form answers here. Oron never submits or purchases on your
            behalf.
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
              <ShieldCheck size={15} aria-hidden="true" /> Review every field.
              Approval only makes this a handoff; it does not submit the form.
            </p>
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
            <Button variant="default" size="default"
              className={`primary-button${saving ? " is-busy" : ""}`}
              onClick={() => void approve()}
              disabled={selected.status === "ready_to_use" || saving}
            >
              {saving ? (
                <Spinner />
              ) : selected.status === "ready_to_use" ? (
                <Check size={16} aria-hidden="true" />
              ) : null}
              {selected.status === "ready_to_use"
                ? "Ready to use"
                : "Approve handoff"}
            </Button>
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
}: {
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
  theme: Theme;
  onTheme: (next: Theme) => void;
  accent: AccentSet;
  onAccent: (next: AccentSet) => void;
}) {
  const [briefTime, setBriefTime] = useState(
    state.settings.briefTime || "08:00",
  );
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
  const dirty = briefTime !== (state.settings.briefTime || "08:00") || !!telegramToken || !!githubToken || !!notionToken;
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
          briefTime,
        }),
      });
      const refreshed = await request<State>("/api/state");
      onState((current) => ({ ...current, settings: refreshed.settings, status: refreshed.status }));
      setBriefTime(refreshed.settings.briefTime || "08:00");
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
                  Set your preferred brief time. Automatic delivery is not
                  enabled yet.
                </p>
              </div>
            </div>
            <Field>
<FieldLabel>Time</FieldLabel>
<Input
                type="time"
                value={briefTime}
                onChange={(event) => setBriefTime(event.target.value)}
              />
            </Field>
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
