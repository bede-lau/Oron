import { GitHubApiError, GitHubClient } from "./github";
import { googleToken } from "./google";
import { ProviderApiError, GoogleClient, NotionClient } from "./providers";
import { settings, list, unseal } from "./store";
import { HttpError } from "./auth";
import { checkBotConnection } from "./telegram";

export type IntegrationStatus = "connected" | "not_connected" | "needs_attention";
export type IntegrationCheck = {
  provider: "github" | "notion" | "google" | "telegram";
  status: IntegrationStatus;
  detail: string;
};
type CheckOutcome = { status: IntegrationStatus; detail: string };

function safeFailure(error: unknown, fallback: string): string {
  if (error instanceof ProviderApiError || error instanceof GitHubApiError) return error.message;
  if (error instanceof HttpError && error.status < 500) return error.message;
  return fallback;
}

async function check(
  provider: IntegrationCheck["provider"],
  task: () => Promise<string | void | CheckOutcome>,
  fallback: string,
): Promise<IntegrationCheck> {
  try {
    const detail = await task();
    if (detail && typeof detail === "object") return { provider, ...detail };
    return { provider, status: "connected", detail: detail || "Connection verified." };
  } catch (error) {
    return { provider, status: "needs_attention", detail: safeFailure(error, fallback) };
  }
}

/** Verifies saved credentials with provider identity/scope endpoints only. */
export async function checkIntegrations(owner: string): Promise<{ checkedAt: string; integrations: IntegrationCheck[] }> {
  const [config, sources] = await Promise.all([settings(owner), list(owner, "source", 100)]);
  const jobs: Promise<IntegrationCheck>[] = [];

  if (config.githubToken) {
    jobs.push(check("github", async () => {
      await new GitHubClient({ token: await unseal(config.githubToken, owner) }).checkConnection();
      return "GitHub token works. Repository access is checked when each source syncs.";
    }, "Could not verify the GitHub token."));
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
    }, "Could not verify the Notion integration."));
  } else {
    jobs.push(Promise.resolve({ provider: "notion", status: "not_connected", detail: sources.some((source) => source.provider === "notion") ? "Saved page copies remain available. Add a token to refresh Notion pages." : "Add an integration token to connect Notion pages." }));
  }

  if (config.googleAccessToken) {
    jobs.push(check("google", async () => {
      const accessToken = await googleToken(owner);
      const access = await new GoogleClient(accessToken).checkConnection();
      if (access.gmail && access.drive) return "Gmail and Drive read access are working.";
      if (access.gmail || access.drive) return { status: "needs_attention", detail: `Partial access: ${access.gmail ? "Gmail" : "Drive"} works; reconnect Google to restore ${access.gmail ? "Drive" : "Gmail"}.` };
      throw new ProviderApiError("Google", "Google could not verify Gmail or Drive access. Reconnect Google and review the read-only permissions.", 403);
    }, "Could not verify Google access."));
  } else {
    jobs.push(Promise.resolve({ provider: "google", status: "not_connected", detail: sources.some((source) => source.provider === "gmail" || source.provider === "drive") ? "Saved Google copies remain available. Reconnect to refresh Gmail and Drive." : "Connect Google to use Gmail and Drive." }));
  }

  if (config.telegramToken) {
    jobs.push(check("telegram", async () => {
      const result = await checkBotConnection(owner);
      return result.linked ? `Bot token works${result.username ? ` (@${result.username})` : ""}; your Telegram account is linked.` : `Bot token works${result.username ? ` (@${result.username})` : ""}; link your Telegram account to use it.`;
    }, "Could not verify the Telegram bot token."));
  } else {
    jobs.push(Promise.resolve({ provider: "telegram", status: "not_connected", detail: "Add a bot token to connect Telegram." }));
  }

  return { checkedAt: new Date().toISOString(), integrations: await Promise.all(jobs) };
}
