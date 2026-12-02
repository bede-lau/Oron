import { handOff } from "../host/cutover/runtime";
import type { ChatGPTUser } from "@/app/chatgpt-auth";
import { conversationStore, PRIVACY_REVISION_KIND, privacyRevisionId } from "./conversations";
import { db, get, list, listSourceMetadata, runtime, settings } from "./store";
import { HttpError } from "./auth";
import { drainChatAttachmentCleanups } from "./attachments";
import { waitUntil } from "cloudflare:workers";
import { getBriefStatus } from "./scheduling";
import { listFollowups } from "./followups";
import { learningStore } from "./learning";
import { webhookRelayAvailable } from "./telegram";
import { turnFingerprint } from "./turns";
import { filterEligibleAutoMemories } from "./auto-memory";
import { googleConnectionView } from "./google-connection";
import { googleTasksScope } from "./google";

function scheduleAttachmentCleanup(owner: string) {
  const cleanup = handOff(() => drainChatAttachmentCleanups(owner)).catch(() => console.error("Attachment cleanup retry failed"));
  try { waitUntil(cleanup); } catch { void cleanup; }
}

/** The request-safe, owner-scoped payload shared by SSR and GET /api/state. */
export async function loadWorkspaceState(user: ChatGPTUser, owner: string) {
  if (owner !== user.userId) throw new HttpError(403, "This assistant belongs to another account.");
  scheduleAttachmentCleanup(owner);
  const started = performance.now();
  const chats = conversationStore(db());
  const [history, rawMemories, sources, drafts, savedSettings, brief, followups, learning] = await Promise.all([
    chats.list(owner),
    list(owner, "memory"),
    listSourceMetadata(owner),
    list(owner, "draft"),
    settings(owner),
    getBriefStatus(owner),
    listFollowups(owner),
    learningStore(db()).state(owner),
  ]);
  const memories = await filterEligibleAutoMemories(owner, rawMemories);
  const active = history.conversations[0];
  const thread = active ? await chats.messages(owner, active.id) : null;
  // This is set only after Telegram's getWebhookInfo confirms the configured relay.
  // Do not infer closed-app support from the Site's privacy setting alone.
  const webhookActive = savedSettings.telegramTransport === "webhook" &&
    typeof savedSettings.telegramWebhookUrl === "string" &&
    savedSettings.telegramWebhookUrl === runtime().TELEGRAM_WEBHOOK_URL?.trim();
  const googleLive = googleConnectionView(!!savedSettings.googleAccessToken, savedSettings.googleLive);
  return {
    state: {
      // An opaque owner scope for browser recovery storage; it never reveals the owner ID.
      user: { name: user.fullName || user.email.split("@")[0], outboxScope: await turnFingerprint({ purpose: "oron-outbox", owner }), privacyRevision: Number((await get(owner, PRIVACY_REVISION_KIND, privacyRevisionId(owner)))?.revision) || 0 },
      conversations: history.conversations,
      conversationCursor: history.nextCursor,
      activeConversationId: active?.id || null,
      messages: thread?.messages || [],
      olderCursor: thread?.olderCursor || null,
      memories,
      sources,
      drafts,
      brief,
      followups,
      learning,
      settings: {
        telegramLinked: !!savedSettings.telegramChatId,
        telegramUsername: savedSettings.telegramUsername || "Oron_bot",
        hasTelegramToken: !!savedSettings.telegramToken || !!runtime().TELEGRAM_BOT_TOKEN,
        skillImprovementEnabled: savedSettings.skillImprovementEnabled === true,
        generationFailover: savedSettings.generationFailover && typeof savedSettings.generationFailover === 'object' ? savedSettings.generationFailover : { enabled: false, fallbackDataRoutes: ['public'] },
        telegramRelayConfigured: webhookRelayAvailable(),
        hasGithubToken: !!savedSettings.githubToken,
        hasNotionToken: !!savedSettings.notionToken,
        googleConnected: !!savedSettings.googleAccessToken,
        googleTasksEnabled: !!savedSettings.googleAccessToken && Array.isArray(savedSettings.googleScopes)
          && savedSettings.googleScopes.includes(googleTasksScope),
        googleLiveStatus: googleLive.status,
        googleLiveDetail: googleLive.detail,
        googleClientId: runtime().GOOGLE_CLIENT_ID || savedSettings.googleClientId || "",
        googleRedirectUri: runtime().SITE_ORIGIN ? new URL("/api/google/callback", runtime().SITE_ORIGIN).href : null,
        googleConfigured: !!(runtime().GOOGLE_CLIENT_ID || savedSettings.googleClientId) && !!(runtime().GOOGLE_CLIENT_SECRET || savedSettings.googleClientSecret),
        models: { fast: runtime().OPENAI_MODEL_FAST || "gpt-6-luna", default: runtime().OPENAI_MODEL_DEFAULT || "gpt-6-sol" },
        briefTime: savedSettings.briefTime || "08:00",
        timeZone: savedSettings.timeZone || "Europe/London",
        quietHours: savedSettings.quietHours || { start: "22:00", end: "07:00" },
        telegramMode: webhookActive ? "webhook" : "private-polling",
      },
      status: { openai: !!runtime().OPENAI_API_KEY },
    },
    durationMs: performance.now() - started,
  };
}
