import OpenAI from "openai";
import { E2B } from "@e2b/desktop";
import { executeCloudGoal } from "./executor.mjs";
import { e2bDesktopProvider } from "./e2b-desktop.mjs";
import { openAIComputerRunner } from "./openai-computer.mjs";
import { hostedDesktopFixture, openAIHostedDesktop } from "./openai-hosted-desktop.mjs";
import { reservationFixture } from "./reservation-fixture.mjs";

const providers = new Map([
  ["e2b", {
    credentials: ["E2B_API_KEY"],
    configure(client) {
      const desktop = new E2B({ apiKey: process.env.E2B_API_KEY });
      return { provider: e2bDesktopProvider(desktop.Sandbox), runner: openAIComputerRunner(client), task: reservationFixture() };
    },
  }],
  ["openai-hosted", {
    credentials: [],
    configure(client) {
      return { ...openAIHostedDesktop(client.beta.agents.sessions), task: hostedDesktopFixture };
    },
  }],
]);
const selection = providers.get(process.argv[2] ?? "e2b");
const missing = ["OPENAI_API_KEY", ...(selection?.credentials ?? [])].filter((name) => !process.env[name]?.trim());
if (!selection) {
  console.error("Unknown sandbox provider");
  process.exitCode = 2;
} else if (missing.length) {
  console.error(`Missing configuration: ${missing.join(", ")}`);
  process.exitCode = 2;
} else {
  const cancellation = new AbortController();
  const cancel = () => cancellation.abort(new Error("Smoke test interrupted"));
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const client = new OpenAI({ maxRetries: 0, timeout: 20_000 });
    const result = await executeCloudGoal({
      ...selection.configure(client),
      signal: AbortSignal.any([cancellation.signal, AbortSignal.timeout(90_000)]),
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    // Do not emit provider messages, prompts, or screenshot data.
    console.error(JSON.stringify({ failure: error.name, status: error.status, code: error.code,
      diagnostic: error instanceof AggregateError ? "task_and_cleanup" : undefined }));
    process.exitCode = 1;
  } finally {
    process.removeListener("SIGINT", cancel);
    process.removeListener("SIGTERM", cancel);
  }
}
