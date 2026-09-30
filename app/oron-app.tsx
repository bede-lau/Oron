"use client";

import {
  Archive,
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  Bell,
  BookOpen,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  Cpu,
  Eraser,
  FilePenLine,
  GitBranch,
  Globe2,
  KeyRound,
  Link2,
  LoaderCircle,
  MessageCircle,
  Monitor,
  Moon,
  Palette,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  ShoppingBag,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import {
  FormEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Wiki from "./oron-wiki";
import { GoogleConnection, GoogleSources, DraftGenerator } from "./oron-connections";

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
};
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
};
type Reply = {
  summary: string;
  sections: { title: string; items: string[] }[];
  sources: { title: string; url: string }[];
  followUp: string | null;
};
type State = {
  user: { name: string };
  messages: Message[];
  memories: Memory[];
  sources: Source[];
  drafts: Draft[];
  settings: {
    googleConnected?: boolean;
    googleConfigured?: boolean;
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

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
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
  return (
    <span className={`status-dot ${active ? "is-active" : ""}`}>
      <i />
      {label}
    </span>
  );
}

function Spinner({ size = 16 }: { size?: number }) {
  return <LoaderCircle className="spin" size={size} aria-hidden="true" />;
}

function OronMark({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 40 40"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="20" cy="20" r="13.25" stroke="currentColor" strokeWidth="2.2" />
      <path d="M12.4 21.3h15.2" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

function ReplyCard({ reply }: { reply: Reply }) {
  return (
    <div className="reply-card">
      <p className="reply-summary">{reply.summary}</p>
      {reply.sections?.map((section, index) => (
        <section className="reply-section" key={`${section.title}-${index}`}>
          <h4>{section.title}</h4>
          <ul>
            {section.items.map((item, itemIndex) => (
              <li key={itemIndex}>{item}</li>
            ))}
          </ul>
        </section>
      ))}
      {reply.sources?.length > 0 && (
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
    <div className="empty-panel">
      <Icon className="empty-icon" aria-hidden="true" />
      <h2>{title}</h2>
      <p>{text}</p>
      {action}
    </div>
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
  const [page, setPage] = useState<Page>("chat");
  const [visited, setVisited] = useState<Page[]>(["chat"]);
  const [state, setState] = useState<State | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [theme, setTheme] = useTheme();
  const [accent, setAccent] = useAccent();
  const mainRef = useRef<HTMLElement>(null);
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
          <button className="primary-button" onClick={() => void refresh()}>
            <RefreshCw size={16} aria-hidden="true" /> Try again
          </button>
        </div>
      </main>
    );

  const pendingDrafts = state.drafts.filter(
    (d) => d.status !== "ready_to_use",
  ).length;

  return (
    <div className="oron-shell">
      <a className="skip-link" href="#main" onClick={(event) => { event.preventDefault(); mainRef.current?.focus(); }}>
        Skip to content
      </a>
      <aside className="sidebar" aria-label="Oron navigation">
        <div className="brand">
          <span className="brand-mark">
            <OronMark />
          </span>
          <div><span>Oron</span><small>Personal workspace</small></div>
        </div>
        <p className="nav-section-label">Workspace</p>
        <nav aria-label="Main navigation">
          {nav.map(({ id, label, short, icon: Icon }) => (
            <button
              className={page === id ? "nav-item selected" : "nav-item"}
              aria-current={page === id ? "page" : undefined}
              onClick={() => navigate(id)}
              key={id}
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
            </button>
          ))}
        </nav>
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
            <span className="avatar" aria-hidden="true">
              {state.user.name.slice(0, 1).toUpperCase()}
            </span>
            <div>
              <strong>{state.user.name}</strong>
              <small>Owner workspace</small>
            </div>
          </div>
        </div>
      </aside>
      <main id="main" className="main-panel" tabIndex={-1} ref={mainRef}>
        <div className="notification-stack">
        {error && (
          <div className="banner error-banner" role="alert">
            <CircleAlert size={17} aria-hidden="true" />
            <span>{error}</span>
            <button aria-label="Dismiss error" onClick={() => setError(null)}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        {notice && (
          <div className="banner notice-banner" role="status">
            <Check size={17} aria-hidden="true" />
            <span>{notice}</span>
            <button aria-label="Dismiss notice" onClick={() => setNotice(null)}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        )}
        </div>
        <div className="workspace-view" hidden={page !== "chat"}>
          <Chat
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
    </div>
  );
}

function Chat({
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
  const [message, setMessage] = useState("");
  const [web, setWeb] = useState(false);
  const [sending, setSending] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [sourceIds, setSourceIds] = useState<string[]>(
    state.sources.filter((s) => s.status === "ready").map((s) => s.id),
  );
  const previousReadySources = useRef(sourceIds);
  const [localMessages, setLocalMessages] = useState<Message[]>(state.messages);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const followBottom = useRef(true);

  useEffect(() => setLocalMessages(state.messages), [state.messages]);
  useEffect(() => {
    const ready = state.sources.filter((source) => source.status === "ready").map((source) => source.id);
    const added = ready.filter((id) => !previousReadySources.current.includes(id));
    setSourceIds((ids) => [...new Set([...ids.filter((id) => ready.includes(id)), ...added])]);
    previousReadySources.current = ready;
  }, [state.sources]);
  useEffect(() => {
    if (followBottom.current) bottomRef.current?.scrollIntoView({ block: "end" });
  }, [localMessages]);

  /* One row at rest; the field grows only when typed content wraps. */
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "0px";
      const height = Math.max(42, Math.min(el.scrollHeight, 168));
      el.style.height = `${height}px`;
      el.style.overflowY = el.scrollHeight > 168 ? "auto" : "hidden";
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [message]);

  const jumpToBottom = () => {
    followBottom.current = true;
    setAtBottom(true);
    bottomRef.current?.scrollIntoView({ block: "end", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  };

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const value = message.trim();
    if (!value || sending) return;
    const optimistic: Message = {
      id: `local-${Date.now()}`,
      role: "user",
      content: value,
      createdAt: new Date().toISOString(),
    };
    followBottom.current = true;
    setAtBottom(true);
    setMessage("");
    setSending(true);
    setLocalMessages((items) => [...items, optimistic]);
    try {
      const result = await request<{ reply: Reply; id: string }>("/api/chat", {
        method: "POST",
        body: JSON.stringify({ message: value, web, sourceIds }),
      });
      const assistant: Message = {
        id: result.id,
        role: "assistant",
        content: JSON.stringify(result.reply),
        createdAt: new Date().toISOString(),
      };
      setLocalMessages((items) => [...items, assistant]);
      onState((current) => ({
        ...current,
        messages: [...current.messages, optimistic, assistant],
      }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Your message was not sent.");
      setLocalMessages((items) =>
        items.filter((item) => item.id !== optimistic.id),
      );
      setMessage((draft) => draft || value);
    } finally {
      setSending(false);
    }
  };

  const clearHistory = async () => {
    if (
      !window.confirm(
        "Clear this conversation? Saved memory and sources are not affected.",
      )
    )
      return;
    setClearing(true);
    try {
      await request("/api/history", { method: "DELETE" });
      setLocalMessages([]);
      onState((current) => ({ ...current, messages: [] }));
      onNotice("Conversation cleared.");
    } catch (e) {
      onError(
        e instanceof Error ? e.message : "The conversation could not be cleared.",
      );
    } finally {
      setClearing(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const applySuggestion = (text: string) => {
    setMessage(text);
    textareaRef.current?.focus();
  };

  const empty = localMessages.length === 0;

  return (
    <section className="chat-page">
      <header className="chat-head">
        <h1>
          Chat
          {!empty && (
            <span className="chat-head-meta">
              · {localMessages.length} message
              {localMessages.length === 1 ? "" : "s"}
            </span>
          )}
        </h1>
        <div className="chat-head-actions">
          <button
            className="quiet-button"
            onClick={() =>
              onNotice(
                "Saved privately. Relevant context is sent to OpenAI to answer your questions.",
              )
            }
          >
            <ShieldCheck size={16} aria-hidden="true" />
            <span className="btn-label">Private by design</span>
          </button>
          {!empty && (
            <button
              className="quiet-button"
              onClick={() => void clearHistory()}
              disabled={clearing || sending}
            >
              {clearing ? <Spinner /> : <Eraser size={16} aria-hidden="true" />}
              <span className="btn-label">Clear</span>
            </button>
          )}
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
          <div className={`conversation-inner ${empty ? "is-empty" : ""}`}>
            {empty && (
              <div className="empty-chat">
                <h2>What’s on your mind{state.user.name ? `, ${state.user.name.split(" ")[0]}` : ""}?</h2>
                <p>Find clarity, make a plan, or bring a few ideas together.</p>
                <div className="suggestions">
                  <button
                    onClick={() =>
                      applySuggestion("What needs my attention today?")
                    }
                  >
                    <Clock3 size={20} aria-hidden="true" /><strong>Find my focus</strong><span>What needs my attention today?</span>
                  </button>
                  <button
                    onClick={() =>
                      applySuggestion("Find a few options for a useful purchase")
                    }
                  >
                    <ShoppingBag size={20} aria-hidden="true" /><strong>Compare options</strong><span>Help me research a purchase.</span>
                  </button>
                  <button
                    onClick={() => applySuggestion("Summarize my recent notes")}
                  >
                    <BookOpen size={20} aria-hidden="true" /><strong>Connect the dots</strong><span>Summarize my recent notes.</span>
                  </button>
                </div>
                <div className="chat-context">
                  <span>Make it personal</span>
                  <button onClick={() => onNavigate("sources")}><Archive size={15} aria-hidden="true" />{state.sources.length ? `${state.sources.length} connected sources` : "Add your first source"}</button>
                  <button onClick={() => onNavigate("memory")}><BookOpen size={15} aria-hidden="true" />{state.memories.length ? `${state.memories.length} saved memories` : "Tell Oron about you"}</button>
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
                <article
                  className={`message ${item.role === "user" ? "from-user" : "from-oron"}${
                    continuation ? " is-continuation" : ""
                  }`}
                  key={item.id}
                >
                  <div className="message-avatar" aria-hidden="true">
                    {item.role === "user" ? (
                      state.user.name.slice(0, 1).toUpperCase()
                    ) : (
                      <OronMark />
                    )}
                  </div>
                  <div className="message-content">
                    <div className="message-meta">
                      <strong>
                        {item.role === "user" ? state.user.name : "Oron"}
                      </strong>
                      <time
                        dateTime={toDate(item.createdAt)?.toISOString()}
                        title={stamp.full}
                      >
                        {stamp.short}
                      </time>
                    </div>
                    {readReply(item.content) ? (
                      <ReplyCard reply={readReply(item.content)!} />
                    ) : (
                      <p>{plainText(item.content)}</p>
                    )}
                  </div>
                </article>
              );
            })}
            {sending && (
              <article className="message from-oron">
                <div className="message-avatar" aria-hidden="true">
                  <OronMark />
                </div>
                <div
                  className="thinking"
                  role="status"
                  aria-label="Oron is preparing an answer"
                >
                  <i />
                  <i />
                  <i />
                </div>
              </article>
            )}
            <div ref={bottomRef} />
          </div>
        </div>
        {!atBottom && !empty && (
          <button
            className="scroll-bottom"
            onClick={jumpToBottom}
            aria-label="Jump to the newest message"
          >
            <ArrowDown size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="composer-wrap">
        <form className="composer" onSubmit={send} aria-busy={sending}>
          {state.sources.length ? (
            <details className="source-picker">
              <summary aria-label={`${sourceIds.length} of ${state.sources.length} sources in use`}>
                <ChevronRight size={13} aria-hidden="true" />
                <span>Sources</span>
                <strong>{sourceIds.length}/{state.sources.length}</strong>
              </summary>
              <div>
                {state.sources.map((source) => (
                  <label key={source.id} title={source.title}>
                    <input
                      type="checkbox"
                      checked={sourceIds.includes(source.id)}
                      disabled={source.status !== "ready"}
                      onChange={(e) =>
                        setSourceIds((ids) =>
                          e.target.checked
                            ? [...ids, source.id]
                            : ids.filter((id) => id !== source.id),
                        )
                      }
                    />
                    <span>{source.title}{source.status !== "ready" ? " · not ready" : ""}</span>
                  </label>
                ))}
              </div>
            </details>
          ) : (
            <button type="button" className="composer-source-link" onClick={() => onNavigate("sources")} aria-label="Add a source">
              <Plus size={17} aria-hidden="true" /><span>Source</span>
            </button>
          )}
          <textarea
            ref={textareaRef}
            aria-label="Message Oron"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask Oron…"
            rows={1}
            readOnly={sending}
            aria-describedby="composer-help"
          />
          <span className="visually-hidden" id="composer-help">Enter to send. Shift Enter for a new line.</span>
          <div className="composer-actions">
            <button
              type="button"
              className={web ? "web-toggle on" : "web-toggle"}
              aria-label="Web search"
              aria-pressed={web}
              onClick={() => setWeb((value) => !value)}
            >
              <Globe2 size={16} aria-hidden="true" /><span>Web</span>
            </button>
            <button
              className="send-button"
              type="submit"
              disabled={!message.trim() || sending}
              aria-label={sending ? "Sending message" : "Send message"}
            >
              {sending ? <Spinner /> : <ArrowUp size={18} aria-hidden="true" />}
            </button>
          </div>
        </form>
      </div>
    </section>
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
  const readyCount = state.sources.filter((source) => source.status === "ready").length;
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
    <button
      className={`primary-button${loading ? " is-busy" : ""}`}
      onClick={() => void createBrief()}
      disabled={loading}
    >
      {loading ? <Spinner /> : <Sun size={16} aria-hidden="true" />}
      {loading ? "Preparing…" : label}
    </button>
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
      </header>
      {brief ? (
        <ReplyCard reply={brief} />
      ) : (
        <div className="brief-overview">
          <div className="brief-intro">
            <span className="brief-sun"><Sun size={30} aria-hidden="true" /></span>
            <span className="badge">On demand</span>
            <h2>A clearer view of your day.</h2>
            <p>Bring your connected sources into one concise brief, with priorities, useful context, and links to read more.</p>
            {action("Prepare my brief")}
            <small>Oron flags missing context instead of inventing updates.</small>
          </div>
          <aside className="brief-context" aria-label="Brief context">
            <h3>Built from your context</h3>
            <div><Archive size={18} aria-hidden="true" /><span><strong>{readyCount} ready source{readyCount === 1 ? "" : "s"}</strong><small>Notes and connected accounts</small></span></div>
            <div><BookOpen size={18} aria-hidden="true" /><span><strong>{state.memories.length} saved memor{state.memories.length === 1 ? "y" : "ies"}</strong><small>Your preferences and priorities</small></span></div>
            <button className="secondary-button" onClick={() => onNavigate("sources")}>{state.sources.length ? "Manage sources" : "Add a source"}</button>
            <p><Clock3 size={15} aria-hidden="true" />Automatic delivery is off. Your preferred time is {state.settings.briefTime || "not set"}.</p>
          </aside>
        </div>
      )}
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
    if (!window.confirm(`Remove “${label}” from Oron's memory?`)) return;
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
    <section className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Reviewed context</p>
          <h1>Memory</h1>
          <p>Your preferences and knowledge, ready for the next conversation.</p>
        </div>
        {view === "profile" && state.memories.length > 0 && !adding && <button className="primary-button" onClick={openNew}>
          <Plus size={16} aria-hidden="true" /> Add memory
        </button>}
      </header>
      <div className="view-switcher" role="group" aria-label="Memory view">
        <button aria-pressed={view === "profile"} onClick={() => setView("profile")}><BookOpen size={16} aria-hidden="true" />Profile memory <span>{state.memories.length}</span></button>
        <button aria-pressed={view === "wiki"} onClick={() => setView("wiki")}><Archive size={16} aria-hidden="true" />Knowledge wiki</button>
      </div>
      <div className="memory-profile" hidden={view !== "profile"}>
      <p className="section-description">The details you want Oron to remember. You can edit or remove them anytime.</p>
      {adding && (
        <form className="inset-form" onSubmit={save}>
          <div className="form-head">
            <h2>{editingId ? "Edit memory" : "New memory"}</h2>
            <button
              type="button"
              className="icon-button"
              onClick={() => setAdding(false)}
              aria-label="Close"
            >
              <X size={17} aria-hidden="true" />
            </button>
          </div>
          <label>
            Title
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="For example, travel preferences"
              required
              autoFocus
            />
          </label>
          <label>
            Details
            <textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="What should Oron remember?"
              rows={4}
              required
            />
          </label>
          <button
            className={`primary-button${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || !title.trim() || !content.trim()}
          >
            {saving && <Spinner />} Save memory
          </button>
        </form>
      )}
      <div className="memory-list">
        {state.memories.length === 0 && !adding ? (
          <Empty
            icon={BookOpen}
            title="A little context goes a long way"
            text="Your preferred writing style, travel preferences, or what you’re working on. Save it once and Oron can use it in future chats."
            action={
              <button className="primary-button" onClick={openNew}>
                <Plus size={16} aria-hidden="true" /> Add memory
              </button>
            }
          />
        ) : (
          state.memories.map((memory) => (
            <article className="memory-card" key={memory.id}>
              <div>
                <h2>{memory.title}</h2>
                <p>{memory.content}</p>
              </div>
              <div className="row-actions">
                <button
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
                </button>
                <button
                  className="icon-button destructive"
                  onClick={() => void remove(memory.id, memory.title)}
                  aria-label={`Remove ${memory.title}`}
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
            </article>
          ))
        )}
      </div>
      </div>
      <div hidden={view !== "wiki"}><Wiki sourceCount={state.sources.filter((source) => source.status === "ready").length} /></div>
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
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<"github" | "notion" | "note">("note");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [repo, setRepo] = useState("");
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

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
    } finally {
      setBusy(null);
    }
  };
  const remove = async (id: string) => {
    if (
      !window.confirm(
        "Remove this source and its saved captures from Oron? Connector credentials remain in Settings.",
      )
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
    <section className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Grounding and context</p>
          <h1>Sources</h1>
          <p>
            Only connected sources are used when you ask Oron to draw on your
            history.
          </p>
        </div>
        {state.sources.length > 0 && !open && <button className="primary-button" onClick={() => setOpen(true)}>
          <Plus size={16} aria-hidden="true" /> Add source
        </button>}
      </header>
      {open && (
        <form className="inset-form source-form" onSubmit={add}>
          <div className="form-head">
            <h2>Add a source</h2>
            <button
              type="button"
              className="icon-button"
              onClick={() => setOpen(false)}
              aria-label="Close"
            >
              <X size={17} aria-hidden="true" />
            </button>
          </div>
          <div className="provider-pills" role="group" aria-label="Source type">
            {(["note", "github", "notion"] as const).map((choice) => (
              <button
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
              </button>
            ))}
          </div>
          {provider === "note" ? (
            <>
              <label>
                Title
                <input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Notebook title"
                  required
                  autoFocus
                />
              </label>
              <label>
                Notes
                <textarea
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  rows={5}
                  placeholder="Paste notes, links, or context…"
                  required
                />
              </label>
            </>
          ) : (
            <>
              <label>
                {provider === "github" ? "Repository" : "Page link"}
                <input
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
              </label>
              <label>
                Access token <span className="optional">optional</span>
                <input
                  type="password"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder="Only used to connect this source"
                  autoComplete="off"
                />
              </label>
            </>
          )}
          <button
            className={`primary-button${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || (provider === "note" ? !title.trim() || !content.trim() : !repo.trim())}
          >
            {saving && <Spinner />} Add source
          </button>
        </form>
      )}
      <GoogleSources
        connected={!!state.settings.googleConnected}
        onConnect={() => onNavigate("settings", "settings-connections")}
        onRefresh={async () => {
          const refreshed = await request<State>("/api/state");
          onState((current) => ({ ...current, sources: refreshed.sources, settings: refreshed.settings }));
        }}
        onError={onError}
      />
      <div className="section-head">
        <div>
          <h2>Connected sources</h2>
          <p>
            {state.sources.length} source{state.sources.length === 1 ? "" : "s"}{" "}
            available to chat and briefs.
          </p>
        </div>
      </div>
      <div className="source-list">
        {state.sources.length === 0 && !open ? (
          <Empty
            icon={Archive}
            title="Give your conversations more context"
            text="Start with a note, a GitHub repository, or a Notion page. You choose which sources Oron uses in each chat."
            action={
              <button className="primary-button" onClick={() => setOpen(true)}>
                <Plus size={16} aria-hidden="true" /> Add source
              </button>
            }
          />
        ) : (
          state.sources.map((source) => {
            const Icon = sourceIcon(source.provider);
            return (
              <article className="source-row" key={source.id}>
                <div className="source-icon" aria-hidden="true">
                  <Icon size={17} />
                </div>
                <div className="source-detail">
                  <div>
                    <h2>{source.title}</h2>
                    <span className={`source-status ${source.status}`}>
                      {source.status.replaceAll("_", " ")}
                    </span>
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
                    {source.updatedAt
                      ? `Updated ${formatTime(source.updatedAt)}`
                      : "Not synced yet"}
                  </small>
                </div>
                <div className="row-actions">
                  <button
                    className={`secondary-button${busy === source.id ? " is-busy" : ""}`}
                    onClick={() => void sync(source.id)}
                    disabled={busy === source.id}
                  >
                    {busy === source.id ? (
                      <Spinner size={15} />
                    ) : (
                      <RefreshCw size={15} aria-hidden="true" />
                    )}{" "}
                    Sync
                  </button>
                  <button
                    className="icon-button destructive"
                    onClick={() => void remove(source.id)}
                    aria-label={`Remove ${source.title}`}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </div>
              </article>
            );
          })
        )}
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
    if (!window.confirm("Remove this draft?")) return;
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
    <section className="page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Review before you act</p>
          <h1>Drafts</h1>
          <p>
            Prepare form answers here. Oron never submits or purchases on your
            behalf.
          </p>
        </div>
        <button
          className="secondary-button"
          onClick={() => setCreating((value) => !value)}
          aria-expanded={creating}
        >
          <Plus size={16} aria-hidden="true" /> Enter fields manually
        </button>
      </header>
      {creating && (
        <form className="inset-form" onSubmit={create}>
          <div className="form-head">
            <h2>New form draft</h2>
            <button
              type="button"
              className="icon-button"
              onClick={() => setCreating(false)}
              aria-label="Close"
            >
              <X size={17} aria-hidden="true" />
            </button>
          </div>
          <label>
            Draft name
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Luma event RSVP"
              required
              autoFocus
            />
          </label>
          <label>
            Form URL
            <input
              type="url"
              required
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://…"
            />
          </label>
          <label>
            Fields <span className="optional">one per line: Label: value</span>
            <textarea
              rows={5}
              value={fieldsText}
              onChange={(event) => setFieldsText(event.target.value)}
            />
          </label>
          <button
            className={`primary-button${saving ? " is-busy" : ""}`}
            disabled={saving || !title.trim() || !url.trim() || !fieldsText.trim()}
          >
            {saving && <Spinner />} Save for review
          </button>
        </form>
      )}
      <DraftGenerator
        onCreated={async () => {
          const refreshed = await request<State>("/api/state");
          onState((current) => ({ ...current, drafts: refreshed.drafts }));
          onNotice("Draft prepared. Review every answer.");
        }}
        onError={onError}
      />
      <div className={`draft-layout${selected ? "" : " is-single"}`}>
        <div className="draft-list">
          {state.drafts.length === 0 ? (
            <Empty
              icon={FilePenLine}
              title="No drafts waiting"
              text="Create a form draft to review its destination and fields before you use it."
              action={!creating ? <button className="secondary-button" onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />Enter fields manually</button> : undefined}
            />
          ) : (
            state.drafts.map((draft) => (
              <button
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
                    {draft.fields.length === 1 ? "" : "s"}
                  </p>
                </div>
                <ChevronRight size={17} aria-hidden="true" />
              </button>
            ))
          )}
        </div>
        {selected && (
          <article className="draft-editor">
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
                <button
                  className="icon-button"
                  onClick={() => setSelected(null)}
                  aria-label="Close draft"
                >
                  <X size={17} aria-hidden="true" />
                </button>
                <button
                  className="icon-button destructive"
                  onClick={() => void remove(selected.id)}
                  aria-label="Remove draft"
                >
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
            <p className="review-note">
              <ShieldCheck size={15} aria-hidden="true" /> Review every field.
              Approval only makes this a handoff; it does not submit the form.
            </p>
            <div className="field-editor">
              {selected.fields.map((field, index) => (
                <label key={`${field.label}-${index}`}>
                  {field.label}
                  <input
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
                </label>
              ))}
            </div>
            <button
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
            </button>
          </article>
        )}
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
    <div className="provider-pills" role="group" aria-label="Colour theme">
      {options.map(({ id, label, icon: Icon }) => (
        <button
          type="button"
          key={id}
          aria-pressed={theme === id}
          className={theme === id ? "selected" : ""}
          onClick={() => onTheme(id)}
        >
          <Icon size={14} aria-hidden="true" /> {label}
        </button>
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
    <div className="accent-choices" role="group" aria-label="Gradient colour set">
      {options.map(({ id, label, detail }) => (
        <button
          type="button"
          key={id}
          data-palette={id}
          aria-label={`${label} gradient colour set`}
          aria-pressed={accent === id}
          className={accent === id ? "selected" : ""}
          onClick={() => onAccent(id)}
        >
          <span className="accent-swatch" aria-hidden="true" />
          <span className="accent-choice-copy">
            <strong>{label}</strong>
            <small>{detail}</small>
          </span>
          {accent === id && <Check className="accent-choice-check" size={15} aria-hidden="true" />}
        </button>
      ))}
    </div>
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
        <button className="secondary-button" onClick={() => void download()} disabled={exporting}>
          {exporting ? <Spinner /> : <ArrowDownToLine size={16} aria-hidden="true" />} {exporting ? "Exporting…" : "Export data"}
        </button>
      </header>
      <div className="settings-jump" role="group" aria-label="Settings sections">
        {["Appearance", "Delivery", "Connections", "Models"].map((label) => <button key={label} type="button" onClick={() => {
          const heading = document.getElementById(`settings-${label.toLowerCase()}`);
          heading?.scrollIntoView({ block: "start", behavior: "instant" });
          heading?.focus({ preventScroll: true });
        }}>{label}</button>)}
      </div>
      <form onSubmit={save} className="settings-form">
        <div className="settings-group">
          <h2 id="settings-appearance" tabIndex={-1}>Appearance</h2>
          <section className="settings-card">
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
          </section>
          <section className="settings-card accent-card">
            <div className="settings-title">
              <Palette size={19} aria-hidden="true" />
              <div>
                <h2>Gradient colour set</h2>
                <p>Choose a quiet gradient for the Oron mark and interface accents.</p>
              </div>
            </div>
            <AccentChoice accent={accent} onAccent={onAccent} />
          </section>
        </div>

        <div className="settings-group">
          <h2 id="settings-delivery" tabIndex={-1}>Delivery</h2>
          <section className="settings-card">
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
            <label>
              Time
              <input
                type="time"
                value={briefTime}
                onChange={(event) => setBriefTime(event.target.value)}
              />
            </label>
          </section>
          <section className="settings-card">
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
                    <button
                      type="button"
                      className="secondary-button"
                      onClick={() => void poll()}
                      disabled={telegramBusy}
                    >
                      {telegramBusy ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} Check link
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => void linkTelegram()}
                    disabled={telegramBusy || !state.settings.hasTelegramToken}
                  >
                    <Link2 size={15} aria-hidden="true" /> Get link code
                  </button>
              )}
              {!state.settings.hasTelegramToken && <p>Save your bot token below to create a link code.</p>}
              </div>
            )}
            <label>
              Bot token{" "}
              <span className="optional">
                {state.settings.hasTelegramToken
                  ? "configured — leave blank to keep"
                  : "required to enable"}
              </span>
              <input
                type="password"
                value={telegramToken}
                onChange={(event) => setTelegramToken(event.target.value)}
                placeholder="Telegram bot token"
                autoComplete="new-password"
              />
            </label>
          </section>
        </div>

        <div className="settings-group">
          <h2 id="settings-connections" tabIndex={-1}>Connections</h2>
          <GoogleConnection
            settings={state.settings}
            onRefresh={async () => {
          const refreshed = await request<State>("/api/state");
          onState((current) => ({ ...current, sources: refreshed.sources, settings: refreshed.settings }));
        }}
            onError={onError}
          />
          <section className="settings-card">
            <div className="settings-title">
              <KeyRound size={19} aria-hidden="true" />
              <div>
                <h2>Source access</h2>
                <p>Optional direct connections for GitHub and Notion.</p>
              </div>
            </div>
            <label>
              GitHub token
              <input
                type="password"
                value={githubToken}
                onChange={(event) => setGithubToken(event.target.value)}
                placeholder="Leave blank to keep current access"
                autoComplete="new-password"
              />
            </label>
            <label>
              Notion token
              <input
                type="password"
                value={notionToken}
                onChange={(event) => setNotionToken(event.target.value)}
                placeholder="Leave blank to keep current access"
                autoComplete="new-password"
              />
            </label>
          </section>
        </div>

        <div className="settings-group">
          <h2 id="settings-models" tabIndex={-1}>Models</h2>
          <section className="settings-card model-card">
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
          </section>
        </div>

        <div className="settings-actions">
          <small>{dirty ? "You have unsaved changes." : "Settings are up to date. Theme saves instantly."}</small>
          <button
            className={`primary-button save-settings${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || !dirty}
          >
            {saving && <Spinner />} Save settings
          </button>
        </div>
      </form>
    </section>
  );
}
