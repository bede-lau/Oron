import { composeVercelRuntime } from "../../../vercel-composition.mjs";
import { openFixtureSql } from "../../lib/fixture-sql.mjs";
import { openHostedSql } from "../../lib/libsql.mjs";
import { openSandboxProvider } from "../../lib/sandbox.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Settings are read once per instance, from named variables only.
const names = ["ORON_AGENT_RUNTIME_HOST", "ORON_AGENT_RUNTIME_ENV", "ORON_AGENT_RUNTIME_SECRET", "OPENAI_API_KEY",
  "ORON_AGENT_RUNTIME_DATABASE_URL", "ORON_AGENT_RUNTIME_DATABASE_TOKEN", "ORON_AGENT_RUNTIME_FIXTURE_STORE",
  "ORON_AGENT_RUNTIME_FIXTURE", "ORON_PLAYWRIGHT_ORIGINS", "ORON_AGENT_RUNTIME_BROWSER",
  "ORON_AGENT_RUNTIME_SANDBOX_SNAPSHOT", "ORON_AGENT_RUNTIME_RAILWAY_SECRET_SHA256", "ORON_AGENT_RUNTIME_TRANSFER_KEY",
  "CRON_SECRET", "VERCEL", "VERCEL_ENV"];
let composed;
const handle = (request) => (composed ??= composeVercelRuntime(
  Object.fromEntries(names.map((name) => [name, process.env[name]])),
  { openHostedSql, openFixtureSql, openSandboxProvider },
)).handle(request);

export const GET = handle;
export const POST = handle;
