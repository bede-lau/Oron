import { GitHubApiError, GitHubClient } from "./github";
import { googleToken } from "./google";
import { ProviderApiError, GoogleClient, NotionClient } from "./providers";
import { settings, list, unseal, runtime, db, type Data } from "./store";
import { HttpError } from "./auth";
import { checkBotConnection } from "./telegram";
import { invalidateProviderSources } from "./sources";
import { sourceFailureKind } from "./source-selection";
import { sourceConnectionGeneration } from "./source-sync";

export type { GoogleLiveStatus } from "./google-connection";
export { googleConnectionView } from "./google-connection";

export type IntegrationStatus = "connected" | "not_connected" | "needs_attention";
export type IntegrationCheck = {
  provider: "github" | "notion" | "google" | "telegram";
  status: IntegrationStatus;
  detail: string;
};
type CheckOutcome = { status: IntegrationStatus; detail: string };

function sameGoogleConnection(left: Data, right: Data): boolean {
  if ((left.googleConnectionId || "") !== (right.googleConnectionId || "") ||
      (left.googleRefreshToken || "") !== (right.googleRefreshToken || "")) return false;
  return !!(left.googleConnectionId || left.googleRefreshToken) ||
    (left.googleAccessToken || "") === (right.googleAccessToken || "");
}

async function invalidateCheckedGoogleSources(owner: string, checked: Data, providers: string[], reason: string) {
  if (sameGoogleConnection(checked, await settings(owner))) {
    await invalidateProviderSources(owner, providers, reason, Object.fromEntries(providers.map(provider => [provider, sourceConnectionGeneration(checked,provider)])));
  }
}

function safeFailure(error: unknown, fallback: string): string {
  if (error instanceof ProviderApiError || error instanceof GitHubApiError) return error.message;
  if (error instanceof HttpError && error.status < 500) return error.message;
  return fallback;
}

async function check(
  provider: IntegrationCheck["provider"],
  task: () => Promise<string | void | CheckOutcome>,
  fallback: string,
  onFailure?: (error: unknown) => Promise<void>,
): Promise<IntegrationCheck> {
  try {
    const detail = await task();
    if (detail && typeof detail === "object") return { provider, ...detail };
    return { provider, status: "connected", detail: detail || "Connection verified." };
  } catch (error) {
    await onFailure?.(error);
    return { provider, status: "needs_attention", detail: safeFailure(error, fallback) };
  }
}

/** Verifies saved credentials with provider identity/scope endpoints only. */
export async function checkIntegrations(owner: string, options: { verifyGoogleRefresh?: boolean } = {}): Promise<{ checkedAt: string; integrations: IntegrationCheck[] }> {
  const [config, sources] = await Promise.all([settings(owner), list(owner, "source", 100)]);
  const jobs: Promise<IntegrationCheck>[] = [];

  if (config.githubToken) {
    jobs.push(check("github", async () => {
      await new GitHubClient({ token: await unseal(config.githubToken, owner) }).checkConnection();
      return "GitHub token works. Repository access is checked when each source syncs.";
    }, "Could not verify the GitHub token.", async error => {if(sourceFailureKind(error)==="revoked")await invalidateProviderSources(owner,["github"],safeFailure(error,"GitHub access was revoked."),{github:sourceConnectionGeneration(config,'github')});}));
  } else {
    jobs.push(Promise.resolve({
      provider: "github",
      status: "not_connected",
      detail: sources.some((source) => source.provider === "github" && ["ready", "stale"].includes(source.status))
        ? "Saved repository copies remain available. Add a token to verify access and refresh private repositories."
        : "Public repositories work without a token; add one to verify private repository access.",
    }));
  }

  if (config.notionToken) {
    jobs.push(check("notion", async () => {
      await new NotionClient(await unseal(config.notionToken, owner)).checkConnection();
      return "Notion integration token works. Share each page with the integration to read it.";
    }, "Could not verify the Notion integration.", async error => {if(sourceFailureKind(error)==="revoked")await invalidateProviderSources(owner,["notion"],safeFailure(error,"Notion access was revoked."),{notion:sourceConnectionGeneration(config,'notion')});}));
  } else {
    jobs.push(Promise.resolve({ provider: "notion", status: "not_connected", detail: sources.some((source) => source.provider === "notion") ? "Reconnect Notion to verify access before importing page evidence." : "Add an integration token to connect Notion pages." }));
  }

  if (config.googleAccessToken) {
    jobs.push(check("google", async () => {
      const accessToken = await googleToken(owner, undefined, { forceRefresh: options.verifyGoogleRefresh === true });
      const client = new GoogleClient(accessToken);
      const names = ["gmail", "drive", "calendar"] as const;
      const outcomes = await Promise.allSettled(names.map(name => client.verifyAccess(name)));
      const working: string[] = [];
      for (let index=0; index<outcomes.length; index++) {
        const outcome = outcomes[index];
        if (outcome.status === "fulfilled") working.push(names[index]);
        else if (sourceFailureKind(outcome.reason) === "revoked") await invalidateCheckedGoogleSources(owner,config,[names[index]],safeFailure(outcome.reason,"Google access was revoked."));
      }
      if (working.length === names.length) return options.verifyGoogleRefresh
        ? "Google access refreshed successfully. Gmail, Drive and Calendar read access are working."
        : "Gmail, Drive and Calendar read access are working.";
      return {status:"needs_attention",detail:working.length ? `Partial access: ${working.join(", ")} works. Reconnect Google to restore missing permissions.` : "Google read access could not be verified. Reconnect or try again after a temporary outage."};
    }, "Could not verify Google access.",async error=>{if(sourceFailureKind(error)==="revoked")await invalidateCheckedGoogleSources(owner,config,["gmail","drive","calendar"],safeFailure(error,"Google access was revoked."));}));
  } else {
    const hasClientId = !!(runtime().GOOGLE_CLIENT_ID || config.googleClientId);
    const hasClientSecret = !!(runtime().GOOGLE_CLIENT_SECRET || config.googleClientSecret);
    const missingCredentials = [!hasClientId && "client ID", !hasClientSecret && "client secret"].filter(Boolean).join(" and ");
    const reconnect = sources.some((source) => ["gmail", "drive", "calendar"].includes(source.provider));
    jobs.push(Promise.resolve({
      provider: "google",
      status: "not_connected",
      detail: missingCredentials
        ? `Add your Google OAuth ${missingCredentials} in Settings before connecting.`
        : `OAuth credentials are saved. ${reconnect ? "Reconnect" : "Connect"} Google and grant read-only Gmail, Drive and Calendar access.`,
    }));
  }

  if (config.telegramToken || runtime().TELEGRAM_BOT_TOKEN) {
    jobs.push(check("telegram", async () => {
      const result = await checkBotConnection(owner);
      return {
        status: result.linked ? "connected" : "needs_attention",
        detail: result.linked ? `Bot token works${result.username ? ` (@${result.username})` : ""}; your Telegram account is linked.` : `Bot token works${result.username ? ` (@${result.username})` : ""}; link your Telegram account to use it.`,
      };
    }, "Could not verify the Telegram bot token."));
  } else {
    jobs.push(Promise.resolve({ provider: "telegram", status: "not_connected", detail: "Add a bot token to connect Telegram." }));
  }

  const checkedAt = new Date().toISOString();
  const integrations = await Promise.all(jobs);
  const google = integrations.find(item => item.provider === "google");
  if (google) {
    const current = await settings(owner);
    const changed = () => {
      google.status = current.googleAccessToken ? "needs_attention" : "not_connected";
      google.detail = "The Google connection changed during this check. Check again.";
    };
    if (!sameGoogleConnection(config, current)) changed();
    else {
      const stable = !!(config.googleConnectionId || config.googleRefreshToken);
      const guard = "COALESCE(json_extract(value,'$.googleConnectionId'),'')=? AND COALESCE(json_extract(value,'$.googleRefreshToken'),'')=?" +
        (stable ? "" : " AND COALESCE(json_extract(value,'$.googleAccessToken'),'')=?");
      const identity = [config.googleConnectionId || "", config.googleRefreshToken || "", ...(stable ? [] : [config.googleAccessToken || ""])];
      const live = JSON.stringify({ status: google.status, detail: google.detail.slice(0, 240), checkedAt });
      const update = google.status === "not_connected" ? "json_remove(value,'$.googleLive')" : "json_set(value,'$.googleLive',json(?))";
      const result = await db().prepare(`UPDATE keys SET value=${update},updated_at=? WHERE key=? AND ${guard}`)
        .bind(...(google.status === "not_connected" ? [] : [live]), Date.now(), "settings:" + owner, ...identity).run();
      if (!result.meta.changes && google.status !== "not_connected") changed();
    }
  }
  return { checkedAt, integrations };
}
