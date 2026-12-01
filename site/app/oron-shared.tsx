"use client";
import { normalizeAssistantReply, sameReplyText } from "@/lib/oron/format";
import { parseReplySummaryBlocks } from "@/lib/oron/reply-summary-blocks";
import { Archive, BookOpen, ChevronRight, CircleAlert, FilePenLine, GitBranch } from "lucide-react";
import { EmptyState } from "./oron-ui";
import { SourceStatus } from "@/components/oron/source-status";
import { Spinner as CossSpinner } from "@/components/ui/spinner";
import type { Conversation } from "@/lib/oron/conversations";
import { type ChatAttachment } from "@/lib/oron/attachment-types";



export type Page = "chat" | "agents" | "projects" | "brief" | "drafts" | "memory" | "sources" | "shopping" | "settings";
export type Theme = "system" | "light" | "dark";
export type AccentSet = "aurora" | "tide" | "citrus" | "slate";
export type StateUpdater = (update: State | ((current: State) => State)) => void;
export type Navigate = (page: Page, section?: string) => void;
export type Source = {
  id: string;
  provider: string;
  title: string;
  reference?: string;
  url?: string;
  status: string;
  expiresAt?: number | string | null;
  updatedAt?: string | number;
  syncedAt?: string | number;
  syncError?: string;
  coverage?: string;
  documentCount?: number;
  indexedCount?: number;
  indexTruncated?: boolean;
  partial?: boolean;
  accessStatus?: string;
};
export type FollowUp = {
  id: string;
  title: string;
  detail?: string;
  dueAt?: string | number;
  kind: "followup" | "watch";
  status: "active" | "snoozed" | "dismissed" | "stopped" | "completed";
  snoozedUntil?: string | number;
  sourceUrl?: string;
};
export type LearningVersion = { version: number; definition: { title?: string } };
export type LearningSnapshot = {
  outcomes: { id: string; objective: string; result: string; observableResult: string }[];
  proposals: { id: string; definition: { title: string; template: string }; outcomeIds: string[]; sourceIds: string[]; status: string; evaluation?: { passed: boolean; pass5: number; runs: { fixtureId: string; run: number; passed: boolean }[] } | null }[];
  skills: { id: string; version: number; status: string; definition: { title: string; capabilities?: string[] }; privileges?: string[]; versions?: LearningVersion[] }[];
  versions?: { skillId: string; version: number; definition: { title?: string } }[];
  engine?: string;
};
export type ConversationSearchMatch = {
  message: Message;
  conversation: Conversation;
  snippet: string;
};
export type IntegrationCheck = { provider: string; status: "connected" | "not_connected" | "needs_attention"; detail: string };
export type MemoryEvidence = {
  kind: "gmail" | "notion" | "drive" | "chat";
  quote: string;
  url: string;
  sourceId?: string;
  documentId?: string;
  sourceRevision?: number;
  messageId?: string;
  conversationId?: string;
  contentHash: string;
  observedAt: number;
};
export type LearnedMemory = {
  factKey: string;
  category: "preference" | "profile" | "work" | "relationship" | "routine" | "other";
  status: "active" | "conflict";
  confidence: number;
  version: number;
  observedAt: number;
  evidence: MemoryEvidence[];
};
export type Memory = { id: string; title: string; content: string; origin?: string; sourceIds?: string[]; reviewed?: boolean; learned?: LearnedMemory };
export type MemoryConflict = {
  id: string;
  memoryId: string;
  title: string;
  current: string;
  candidate: string;
  candidateEvidence: MemoryEvidence[];
  createdAt: number;
};
export type MemoryLearningStatus = {
  enabled: boolean;
  updatedAt: number | null;
  model: string;
  queue: { queued: number; running: number; done: number; skipped: number; failed: number };
  backfill: { complete: boolean; remaining: number };
  lastRunAt: number | null;
  counts: { active: number; conflicts: number };
  conflicts: MemoryConflict[];
};
export type MemoryLearnRun = {
  enqueued: number;
  processed: number;
  saved: number;
  updated: number;
  conflicts: number;
  rejected: number;
  remaining: number;
  hasMore: boolean;
  status: MemoryLearningStatus;
};
export type DraftField = { label: string; value: string };
export type Draft = {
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
export type Message = {
  id: string;
  role: string;
  content: string | Reply;
  createdAt?: string | number;
  conversationId?: string;
  questionDismissedAt?: number;
  actionIds?: string[];
  compositionParentId?: string;
  venueResearch?: import('../lib/oron/venue-receipt').VenueResearchReceipt;
  attachments?: ChatAttachment[];
};
export type PendingAttachment = ChatAttachment & { file: File };
export type ComposerDraft = { message: string; attachments: PendingAttachment[] };
export const fileSize = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
export type Reply = {
  callHandoff?: {number:string;expires:number};
  computerJobId?: string;
  lumaSignupUrl?: string;
  summary: string;
  sections: { title: string; items: string[] }[];
  sources: { title: string; url: string }[];
  followUp: string | null;
};
export type State = {
  user: { name: string; outboxScope?: string; privacyRevision?: number };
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
    googleTasksEnabled?: boolean;
    googleLiveStatus?: "connected" | "needs_attention" | "unverified" | "not_connected";
    googleLiveDetail?: string;
    googleConfigured?: boolean;
    googleClientId?: string;
    googleRedirectUri?: string;
    hasGithubToken?: boolean;
    hasNotionToken?: boolean;
    telegramLinked: boolean;
    telegramUsername?: string;
    hasTelegramToken: boolean;
    telegramRelayConfigured?: boolean;
    telegramMode?: "private-polling" | "webhook";
    models: { fast: string; default: string };
    briefTime: string;
    skillImprovementEnabled?: boolean;
    generationFailover?: { enabled: boolean; fallbackDataRoutes: Array<"public" | "private"> };
    timeZone?: string;
    quietHours?: { start: string; end: string };
  };
  brief?: { enabled?: boolean; briefTime?: string; timeZone?: string; quietHours?: { start: string; end: string }; delivery?: string; triggerReady?: boolean; deliveryReady?: boolean; nextDue?: number; lastRun?: { status: string; localDate: string; startedAt: number; updatedAt: number; sentAt?: number; error?: string } | null };
  followups?: FollowUp[];
  learning?: LearningSnapshot;
  status: { openai: boolean };
};

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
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

export function readReply(content: unknown): Reply | null {
  let parsed = content;
  if (typeof content === "string") {
    try { parsed = JSON.parse(content); } catch { return null; }
  }
  if (!parsed || typeof parsed !== "object" || !("summary" in parsed) || typeof parsed.summary !== "string") return null;
  const legacy = parsed as Partial<Reply> & { summary: string };
  try {
    return normalizeAssistantReply({ summary: legacy.summary, sections: legacy.sections ?? [], sources: legacy.sources ?? [], followUp: legacy.followUp ?? null, ...(legacy.callHandoff?{callHandoff:legacy.callHandoff}:{}), ...(legacy.computerJobId?{computerJobId:legacy.computerJobId}:{}), ...(legacy.lumaSignupUrl?{lumaSignupUrl:legacy.lumaSignupUrl}:{}) });
  } catch {
    // Retain readable legacy text while excluding malformed sections or unsafe links.
    try { return normalizeAssistantReply({ summary: legacy.summary, sections: [], sources: [], followUp: null }); } catch { return null; }
  }
}

export function plainText(content: unknown) {
  return typeof content === "string" ? content : "";
}

export function toDate(value?: string | number) {
  if (value === undefined || value === null || value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const displayLocale = "en-GB";
const displayTimezone = "Europe/London";
const dateTimeFormatter = new Intl.DateTimeFormat(displayLocale, { timeZone: displayTimezone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const timeFormatter = new Intl.DateTimeFormat(displayLocale, { timeZone: displayTimezone, hour: "numeric", minute: "2-digit" });
const fullStampFormatter = new Intl.DateTimeFormat(displayLocale, { timeZone: displayTimezone, dateStyle: "short", timeStyle: "medium" });
const dayFormatter = new Intl.DateTimeFormat(displayLocale, { timeZone: displayTimezone, year: "numeric", month: "numeric", day: "numeric" });
const clockFormatter = new Intl.DateTimeFormat(displayLocale, { timeZone: displayTimezone, hour: "2-digit", minute: "2-digit", hour12: false });

export function formatTime(value?: string | number) {
  const date = toDate(value);
  return date ? dateTimeFormatter.format(date) : "";
}

/* Shared formatters avoid repeated Intl construction while keeping server and
   browser timestamps consistent in the workspace's timezone. */
export function formatStamp(value?: string | number) {
  const date = toDate(value);
  if (!date) return { short: "", full: "" };
  const sameDay = dayFormatter.format(date) === dayFormatter.format(new Date());
  return { short: (sameDay ? timeFormatter : dateTimeFormatter).format(date), full: fullStampFormatter.format(date) };
}

export function formatClock(value?: string | number) {
  const date = toDate(value);
  return date ? clockFormatter.format(date) : "";
}

/* Raw capture URLs are long and hash-suffixed; show the part a reader can
   actually recognise and keep the full address in the title. */
export function shortUrl(raw: string) {
  try {
    const url = new URL(raw);
    const path = url.pathname.replace(/\/$/, "");
    const label = `${url.host}${path}`;
    return label.length > 58 ? `${label.slice(0, 57)}…` : label;
  } catch {
    return raw;
  }
}

export function sourceIcon(provider: string) {
  if (provider === "github") return GitBranch;
  if (provider === "notion") return BookOpen;
  if (provider === "gmail" || provider === "drive") return Archive;
  return FilePenLine;
}

export function StatusDot({ active, label }: { active: boolean; label: string }) {
  return <SourceStatus status={active ? "ready" : "idle"} label={label} />;
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <CossSpinner style={{ width: size, height: size }} aria-hidden="true" />;
}

export function ReplyCard({ reply, showSources = true, showFollowUp = true }: { reply: Reply; showSources?: boolean; showFollowUp?: boolean }) {
  const duplicateQuestion = sameReplyText(reply.summary, reply.followUp);
  const summaryBlocks = parseReplySummaryBlocks(reply.summary);
  return (
    <div className="reply-card">
      {(showFollowUp || !duplicateQuestion) && <div className="reply-summary">{summaryBlocks.map((block, index) => {
        if (block.type === "paragraph") return <p key={index}>{block.text}</p>;
        if (block.type === "ordered-list") return <ol className="reply-summary-list reply-summary-list--ordered" start={block.start} key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}><span>{item}</span></li>)}</ol>;
        return <ul className="reply-summary-list" key={index}>{block.items.map((item, itemIndex) => <li key={itemIndex}><span>{item}</span></li>)}</ul>;
      })}</div>}
      {reply.sections?.map((section, index) => (
        <section className={`reply-section${/source status|missing sources/i.test(section.title) ? " reply-source-status" : ""}`} key={`${section.title}-${index}`}>
          <h4>{/source status|missing sources/i.test(section.title) && <Archive size={14} aria-hidden="true" />}{section.title}</h4>
          <ul>
            {section.items.map((item, itemIndex) => (
              <li key={itemIndex}>{/source status|missing sources/i.test(section.title) && <CircleAlert size={14} aria-hidden="true" />}<span className="reply-item-text">{item}</span></li>
            ))}
          </ul>
        </section>
      ))}
      {reply.lumaSignupUrl && <div className="reply-sources">
        <a href={reply.lumaSignupUrl} target="_blank" rel="noreferrer">Open Luma signup</a>
      </div>}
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
      {showFollowUp && reply.followUp && !duplicateQuestion && <p className="follow-up">{reply.followUp}</p>}
    </div>
  );
}

export function Empty({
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
