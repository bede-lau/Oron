import type { ChatGPTUser } from "@/app/chatgpt-auth";
import { conversationStore, PRIVACY_REVISION_KIND, privacyRevisionId } from "./conversations";
import { db, list, listSourceMetadata, runtime, settings } from "./store";
import { HttpError, ownerWorkspaceAccess } from "./auth";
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
import { workspaceProjectionRevisionSql } from "./workspace-privacy";

function scheduleAttachmentCleanup(owner: string) {
  const cleanup = drainChatAttachmentCleanups(owner).catch(() => console.error("Attachment cleanup retry failed"));
  try { waitUntil(cleanup); } catch { void cleanup; }
}

function privacyCleanupInProgress(owner: string): never {
  const resume = import('./forget').then(({ resumeWorkspaceForget }) => resumeWorkspaceForget(owner))
    .catch(() => console.error('Workspace privacy cleanup retry failed'));
  try { waitUntil(resume); } catch { void resume; }
  throw new HttpError(409, 'Private context is being removed. Try again.');
}

async function readWorkspaceState(user: ChatGPTUser, owner: string, privacyRevision: number) {
  const chats = conversationStore(db());
  const activeThread = async () => {
    const history = await chats.list(owner);
    const active = history.conversations[0];
    const thread = active ? await chats.messages(owner, active.id) : null;
    return { history, active, thread };
  };
  const [{ history, active, thread }, memories, sources, drafts, savedSettings, brief, followups, learning, outboxScope] = await Promise.all([
    activeThread(),
    list(owner, "memory").then(records => filterEligibleAutoMemories(owner, records)),
    listSourceMetadata(owner),
    list(owner, "draft"),
    settings(owner),
    getBriefStatus(owner),
    listFollowups(owner),
    learningStore(db()).state(owner),
    turnFingerprint({ purpose: "oron-outbox", owner }),
  ]);
  // This is set only after Telegram's getWebhookInfo confirms the configured relay.
  // Do not infer closed-app support from the Site's privacy setting alone.
  const webhookActive = savedSettings.telegramTransport === "webhook" &&
    typeof savedSettings.telegramWebhookUrl === "string" &&
    savedSettings.telegramWebhookUrl === runtime().TELEGRAM_WEBHOOK_URL?.trim();
  const googleLive = googleConnectionView(!!savedSettings.googleAccessToken, savedSettings.googleLive);
  return {
    // An opaque owner scope for browser recovery storage; it never reveals the owner ID.
    user: { name: user.fullName || user.email.split("@")[0], outboxScope, privacyRevision },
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
  };
}


/** Bracket a read-only owner projection before it can disclose a mixed privacy snapshot. */
export async function readOwnerPrivateProjection<T>(
  access: Awaited<ReturnType<typeof ownerWorkspaceAccess>>,
  read: (privacyRevision: number) => Promise<T>,
) {
  const { owner } = access;
  if (access.privacyRevision === null) privacyCleanupInProgress(owner);
  const readPrivacyRevision = async () => {
    const revision = "(SELECT json_extract(data,'$.revision') FROM records WHERE owner=? AND kind=? AND id=?)";
    const current = await db().prepare(`WITH scope AS (SELECT ? AS owner,${revision} AS revision)
      SELECT ${workspaceProjectionRevisionSql('scope.owner','scope.revision')} AS revision FROM scope`)
      .bind(owner,owner,PRIVACY_REVISION_KIND,privacyRevisionId(owner)).first<{revision:number|null}>();
    if (current?.revision === null) privacyCleanupInProgress(owner);
    return Number(current?.revision) || 0;
  };
  let privacyRevision = Number(access.privacyRevision) || 0;
  for (let attempt = 0; attempt < 2; attempt++) {
    const state = await read(privacyRevision);
    const current = await readPrivacyRevision();
    if (current === privacyRevision) return state;
    privacyRevision = current;
  }
  throw new HttpError(409, "Private context changed while loading Oron. Try again.");
}

/** The request-safe, owner-scoped payload shared by SSR and GET /api/state. */
export async function loadWorkspaceState(user: ChatGPTUser) {
  const access = await ownerWorkspaceAccess(user);
  let started: number | undefined;
  const state = await readOwnerPrivateProjection(access, privacyRevision => {
    if (started === undefined) {
      scheduleAttachmentCleanup(access.owner);
      started = performance.now();
    }
    return readWorkspaceState(user, access.owner, privacyRevision);
  });
  return { state, durationMs: performance.now() - started!, loadedAt: Date.now() };
}
