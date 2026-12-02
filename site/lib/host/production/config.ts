/**
 * Settings of the production host, read from a plain record. Every problem closes the host; a problem names a
 * setting, never a value. Nothing here opens a connection.
 */
import { readHostedConfig, type HostedConfig } from "../persistence/hosted";
import { oidcSettings, type OidcSettings } from "../oidc/config";
import { linkSettings, type LinkSettings } from "../oidc/link-settings";

export const PRODUCTION = {
  mode: "ORON_HOST_MODE", modeValue: "production", stage: "ORON_PRODUCTION_STAGE", host: "ORON_PRODUCTION_HOST", owner: "ORON_PRODUCTION_OWNER",
  platformEnv: "VERCEL_ENV", platformHost: "VERCEL_PROJECT_PRODUCTION_URL", receiverSecret: "ORON_VERCEL_SCHEDULER_RECEIVER_SECRET",
  senderSecret: "SCHEDULER_SECRET", senderTarget: "ORON_VERCEL_SCHEDULER_TARGET",
} as const;
export type ProductionStage = "staged" | "active";
export type ProductionConfig = { stage: ProductionStage; host: string; origin: string; owner: string; stores: HostedConfig; oidc: OidcSettings; receiverSecret: string | null };
export type ProductionConfigResult = { ok: true; config: ProductionConfig } | { ok: false; problems: string[] };
type Source = Record<string, string | undefined>;

const HOST_NAME = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;

export function readProductionConfig(source: Source): ProductionConfigResult {
  const problems: string[] = [], value = (name: string) => (source[name] ?? "").trim();
  if (value(PRODUCTION.platformEnv) !== "production") problems.push(`${PRODUCTION.platformEnv} is not production`);
  if (value(PRODUCTION.mode) !== PRODUCTION.modeValue) problems.push(`${PRODUCTION.mode} does not name the production host`);
  const stage = value(PRODUCTION.stage);
  if (stage !== "staged" && stage !== "active") problems.push(`${PRODUCTION.stage} must be staged or active`);
  const host = value(PRODUCTION.host);
  if (!HOST_NAME.test(host) || host.length > 253) problems.push(`${PRODUCTION.host} must be the production host name`);
  // The platform names the project's production host. A deployment of another project, or a preview, does not match.
  else if (value(PRODUCTION.platformHost) !== host) problems.push(`${PRODUCTION.host} does not match ${PRODUCTION.platformHost}`);
  const owner = source[PRODUCTION.owner] ?? "";
  if (!owner || owner !== owner.trim() || owner.length > 200) problems.push(`${PRODUCTION.owner} is not set`);
  const stores = readHostedConfig(source);
  if (!stores.ok) problems.push(...stores.problems);
  const origin = `https://${host}`;
  const oidc = oidcSettings(source);
  if (!oidc) problems.push("the provider sign-in settings are absent or invalid");
  else if (oidc.config.origin !== origin) problems.push("the provider sign-in origin is not the production host");
  // The scheduler receiver key is this host's own. A signature covers the path and not the origin, so a key shared
  // with another host would let that host's requests be replayed here.
  const receiver = source[PRODUCTION.receiverSecret] ?? "", sender = source[PRODUCTION.senderSecret] ?? "", target = value(PRODUCTION.senderTarget);
  let receiverSecret: string | null = null;
  if (receiver) {
    if (receiver.length < 32) problems.push(`${PRODUCTION.receiverSecret} must be at least 32 characters`);
    else if (sender && receiver === sender && target !== origin) problems.push(`${PRODUCTION.receiverSecret} must not be the key used to sign for another host`);
    else receiverSecret = receiver;
  }
  if (problems.length || !stores.ok || !oidc) return { ok: false, problems };
  return { ok: true, config: { stage: stage as ProductionStage, host, origin, owner, stores: stores.config, oidc, receiverSecret } };
}

/** The account-link settings, only when they name exactly this host's provider, client and origin. Null closes the host. */
export async function readProductionLink(source: Source, config: ProductionConfig): Promise<LinkSettings | null> {
  const link = await linkSettings(source);
  if (!link) return null;
  if (!link.config.providers.some(provider => provider.issuer === config.oidc.config.issuer && provider.audience === config.oidc.config.clientId)) return null;
  return link.config.targets.find(target => target.id === link.targetId)?.origin === config.origin ? link : null;
}

/**
 * Existing application settings the active production host passes through by name. Not here, and therefore
 * never readable on this host: SITE_OWNER_PRIVATE, SERVICE_TICKS_ENABLED and AUTOMATION_SECRET (the Sites
 * service boundary), SCHEDULER_SECRET (mapped from this host's own receiver key), the persistence tokens, the
 * sign-in client secret, and anything not listed.
 */
export const PRODUCTION_ENV_CONTRACTS = [
  "OPENAI_API_KEY", "TOKEN_ENCRYPTION_KEY", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "TELEGRAM_BOT_TOKEN", "TELEGRAM_RICH_REPLIES", "TELEGRAM_WEBHOOK_URL", "TELEGRAM_WEBHOOK_SECRET",
  "MODEL_FIRST_ROUTER", "ORON_WORKFLOWS_ENABLED", "STUDENT_TOPIC_WATCHES_ENABLED", "YOUTUBE_DATA_API_KEY", "SEC_CONTACT_EMAIL",
] as const;
/** Enrollment lists: needed by the student grant check in both stages. They hold account IDs, not credentials. */
export const PRODUCTION_ENROLLMENT_CONTRACTS = [
  "STUDENT_JOURNAL_PARTICIPANTS", "STUDENT_LEDGER_PARTICIPANTS", "STUDENT_DINING_PARTICIPANTS", "STUDENT_APPOINTMENT_PARTICIPANTS", "STUDENT_CONTACTS_PARTICIPANTS", "STUDENT_SEC_FILINGS_PARTICIPANTS", "STUDENT_TUBE_TIMETABLE_PARTICIPANTS",
] as const;
