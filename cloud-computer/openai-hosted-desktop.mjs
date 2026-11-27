const PUBLIC_ORIGIN = "https://example.com";

export const hostedDesktopFixture = Object.freeze({
  origin: PUBLIC_ORIGIN,
  prompt: `Use the computer tool to open ${PUBLIC_ORIGIN}/ and read the heading visible on the page. Report the heading exactly. Do not sign in or submit any forms.`,
  expectedHeading: "Example Domain",
});

export function openAIHostedDesktop(sessions) {
  return {
    provider: {
      async create({ signal }) {
        signal.throwIfAborted();
        // Retain a successfully created session ID even if the task is cancelled.
        const session = await sessions.create({
          agent: { model: "gpt-6.1-terra", tools: [{ type: "computer_use", include_screenshots: true }] },
          environment: {
            type: "openai_hosted",
            desktop: { enabled: true },
            container_size: "small",
            network: { access: "restricted", allowed_domains: ["example.com"] },
          },
          spend_control: { limit: 5 },
        });
        let activity;
        return {
          id: session.id,
          observed(result) { activity = result; },
          async verify(task) {
            if (!activity?.screenshots || !activity.answer.includes(task.expectedHeading)) return null;
            return { origin: task.origin, heading: task.expectedHeading, screenshots: activity.screenshots };
          },
        };
      },
      async destroy(lease) {
        const deleted = await sessions.delete(lease.id);
        if (deleted.deleted !== true || deleted.id !== lease.id) {
          throw new Error("OpenAI did not confirm hosted session deletion");
        }
        return { kind: "hosted_desktop", status: "session_deleted" };
      },
    },
    runner: {
      async run(lease, task, signal) {
        if (task !== hostedDesktopFixture) throw new Error("Hosted trial accepts only the public fixture");
        const events = await sessions.events.stream(lease.id, {}, { signal });
        let screenshots = 0;
        let answer = "";
        const handled = new Set();
        try {
          await sessions.events.create(lease.id, {
            events: [{
              type: "agent.session.input.message",
              input: [{ role: "user", content: [{ type: "input_text", text: task.prompt }] }],
            }],
          }, { signal });
          for await (const event of events) {
            if (event.type === "agent.session.requires_action") {
              const current = await sessions.retrieve(lease.id, { signal });
              for (const approval of current.required_actions) {
                if (handled.has(approval.request_id)) continue;
                if (approval.type !== "computer_use_approval_request" ||
                    approval.request?.type !== "browser_origin_access" ||
                    approval.request.origin !== task.origin) throw new Error("Unapproved hosted desktop action");
                await sessions.events.create(lease.id, {
                  events: [{
                    type: "agent.session.input.computer_use_approval_request_result",
                    request_id: approval.request_id,
                    response: { type: "browser_origin_access", decision: "approve" },
                  }],
                }, { signal });
                handled.add(approval.request_id);
              }
            } else if (event.type === "agent.session.turn.item.done" &&
                event.item?.type === "computer_use_call" &&
                event.item.output?.type === "computer_screenshot" &&
                event.item.output.image_url?.startsWith("data:image/jpeg;base64,/9j/")) {
              screenshots += 1;
            } else if (event.type === "agent.session.turn.output_text.done") {
              answer += event.text;
            } else if (event.type === "agent.session.turn.completed" && !event.turn.subagent_id) {
              lease.observed({ screenshots, answer });
              return { screenshots };
            } else if (["error", "agent.session.failed", "agent.session.environment.failed",
              "agent.session.turn.failed", "agent.session.turn.cancelled"].includes(event.type)) {
              throw new Error(`Hosted desktop ended with ${event.type}`);
            }
          }
          throw new Error("Hosted desktop stream ended without completing the task");
        } finally {
          events.controller.abort();
        }
      },
    },
  };
}
