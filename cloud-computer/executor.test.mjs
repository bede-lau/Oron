import assert from "node:assert/strict";
import test from "node:test";
import { SandboxNotFoundError } from "@e2b/desktop";
import { executeCloudGoal } from "./executor.mjs";
import { e2bDesktopProvider } from "./e2b-desktop.mjs";
import { openAIComputerRunner } from "./openai-computer.mjs";
import { hostedDesktopFixture, openAIHostedDesktop } from "./openai-hosted-desktop.mjs";
import { reservationFixture } from "./reservation-fixture.mjs";

const bounds = { width: 1024, height: 768 };
const click = { type: "click", button: "left", x: 125, y: 250 };
const screenshot = { type: "screenshot" };

function pngHeader({ width, height }) {
  const image = Buffer.alloc(24);
  image.write("89504e470d0a1a0a", 0, "hex");
  image.writeUInt32BE(width, 16);
  image.writeUInt32BE(height, 20);
  return image;
}

function simulation({ batches = [[screenshot], [click]], verify = true, cleanupError, image = pngHeader(bounds) } = {}) {
  const task = reservationFixture();
  const receipt = JSON.parse(task.serverSource.match(/^receipt = (.*)$/m)[1]);
  const trace = [];
  const api = [];
  let opened = false;
  let count = 0;
  const desktop = {
    async prepare() { opened = true; trace.push("prepare"); },
    async bounds() { assert.ok(opened); return bounds; },
    async screenshot() { trace.push("screenshot"); return image; },
    async perform(action) { assert.deepEqual(action, click); count += 1; trace.push("click"); },
    async verify() { trace.push("verify"); return task.evidence(JSON.stringify({ receipt, count: verify ? count : 0 })); },
  };
  const provider = {
    async create() { trace.push("create"); return desktop; },
    async destroy(lease) {
      assert.equal(lease, desktop);
      trace.push("destroy");
      if (cleanupError) throw cleanupError;
      return { kind: "test", status: "released" };
    },
  };
  const client = { responses: {
    async create(request) {
      const index = api.length;
      api.push(structuredClone(request));
      const batch = batches[index];
      const output = Array.isArray(batch)
        ? [{ type: "computer_call", call_id: `call_${index}`, status: "completed", actions: batch }]
        : batch ? [batch] : [{ type: "message" }];
      return { status: "completed", output, usage: { total_tokens: 6 } };
    },
  } };
  const signal = new AbortController().signal;
  return { trace, api, options: { provider, task, runner: openAIComputerRunner(client), signal } };
}

test("verified completion triggers teardown without another model call or screenshot", async () => {
  const { options, trace, api } = simulation();
  const result = await executeCloudGoal(options);
  assert.deepEqual(trace, ["create", "prepare", "screenshot", "click", "verify", "destroy"]);
  assert.deepEqual(result.cleanup, { kind: "test", status: "released" });
  assert.deepEqual(result.evidence, { receipt: result.evidence.receipt, count: 1 });
  assert.match(result.evidence.receipt, /^TEST-/);
  assert.deepEqual([result.calls, result.tokens, result.actionsTaken], [2, 12, 2]);
  assert.ok(result.lifecycle.teardownDispatchMs >= 0);
  assert.ok(result.lifecycle.teardownConfirmationMs >= 0);
  assert.equal(api[0].model, "gpt-6.1-terra");
  assert.equal(api[0].store, false);
  assert.equal(api[0].tools[0].type, "computer");
  const returnedScreen = api[1].input.at(-1);
  assert.equal(returnedScreen.call_id, "call_0");
  assert.equal(returnedScreen.output.type, "computer_screenshot");
});

test("invalid second action rejects the whole batch before any click", async () => {
  const { options, trace } = simulation({ batches: [[click, { ...click, x: bounds.width }]] });
  await assert.rejects(executeCloudGoal(options), /approved fixture policy/);
  assert.deepEqual(trace, ["create", "prepare", "destroy"]);
});

test("provider safety checks stop execution before desktop input", async () => {
  const { options, trace } = simulation({ batches: [{
    type: "computer_call", call_id: "safety", status: "completed", actions: [click],
    pending_safety_checks: [{ id: "request-review" }],
  }] });
  await assert.rejects(executeCloudGoal(options), /approval guard/);
  assert.deepEqual(trace, ["create", "prepare", "destroy"]);
});

test("a bounded model wait takes a screenshot without executing guest input", async () => {
  const { options, trace } = simulation({ batches: [[{ type: "wait" }], [click]] });
  await executeCloudGoal(options);
  assert.deepEqual(trace, ["create", "prepare", "screenshot", "click", "verify", "destroy"]);
});

test("a model answer without an independent receipt is insufficient", async () => {
  const { options, trace } = simulation({ verify: false });
  await assert.rejects(executeCloudGoal(options), /independent confirmation/);
  assert.deepEqual(trace.slice(-2), ["verify", "destroy"]);
});

test("mismatched screenshots stop the run and release the VM", async () => {
  const { options, trace } = simulation({ image: pngHeader({ width: 100, height: 100 }) });
  await assert.rejects(executeCloudGoal(options), /desktop bounds/);
  assert.equal(trace.at(-1), "destroy");
});

test("cancellation after allocation still releases the VM before it returns", async () => {
  const { options, trace } = simulation();
  const cancellation = new AbortController();
  options.signal = cancellation.signal;
  const create = options.provider.create;
  options.provider.create = async (input) => {
    const lease = await create(input);
    cancellation.abort(new Error("cancelled"));
    return lease;
  };
  await assert.rejects(executeCloudGoal(options), /cancelled/);
  assert.deepEqual(trace, ["create", "destroy"]);
});

test("provider creation failure is not retried", async () => {
  const { options, trace } = simulation();
  options.provider.create = async () => { trace.push("create"); throw new Error("uncertain create"); };
  await assert.rejects(executeCloudGoal(options), /uncertain create/);
  assert.deepEqual(trace, ["create"]);
});

test("cancellation dispatches a single destroy request while a tool call is still unwinding", async () => {
  const { options, trace } = simulation();
  const controller = new AbortController();
  const running = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const terminal = new Error("deadline elapsed");
  options.signal = controller.signal;
  options.runner = { async run() { running.resolve(); await finish.promise; } };
  const pending = executeCloudGoal(options);
  await running.promise;
  controller.abort(terminal);
  assert.deepEqual(trace, ["create", "destroy"]);
  finish.resolve();
  await assert.rejects(pending, (error) => error === terminal);
  assert.deepEqual(trace, ["create", "destroy"]);
});

test("a cleanup failure preserves both errors and never returns success", async () => {
  const cleanupError = new Error("provider unreachable");
  const { options, trace } = simulation({ verify: false, cleanupError });
  await assert.rejects(executeCloudGoal(options), (error) =>
    error instanceof AggregateError && error.errors[1] === cleanupError &&
    /independent confirmation/.test(error.errors[0].message));
  assert.equal(trace.at(-1), "destroy");
});

test("the E2B SDK adapter uses a private loopback fixture and control-plane teardown", async () => {
  const { options } = simulation();
  const trace = [];
  const receipt = JSON.parse(options.task.serverSource.match(/^receipt = (.*)$/m)[1]);
  const provider = e2bDesktopProvider({
    async create(config) {
      assert.equal(config.allowInternetAccess, false);
      assert.equal(config.network.allowPublicTraffic, false);
      assert.equal(config.timeoutMs, 120_000);
      assert.deepEqual(config.lifecycle, { onTimeout: "kill", autoResume: false });
      assert.equal(config.envs, undefined);
      return {
        sandboxId: "test-vm",
        files: { async write(path, source) { assert.match(path, /^\/tmp\//); assert.match(source, /127\.0\.0\.1/); } },
        async launch(application, url) { assert.equal(application, "google-chrome"); assert.equal(url, undefined); trace.push("browser"); },
        commands: { async run(command) {
          if (command.includes("xdotool getactivewindow")) {
            trace.push(command.includes("Oron reservation test") ? "ready" : "window");
            return { stdout: "" };
          }
          if (command.startsWith("xdotool key ctrl+l")) {
            assert.match(command, /127\.0\.0\.1:8765/);
            trace.push("navigate");
            return { stdout: "" };
          }
          assert.match(command, /^(python3 \/tmp\/|curl .*127\.0\.0\.1:8765\/state)/);
          return { stdout: JSON.stringify({ receipt, count: 1 }) };
        } },
        async moveMouse(x, y) { assert.deepEqual([x, y], [0, 0]); trace.push("move"); },
        async leftClick() { trace.push("click"); },
        async kill() { trace.push("kill"); return true; },
        async getInfo() { trace.push("control-plane"); throw new SandboxNotFoundError("not found"); },
      };
    },
  });
  const lease = await provider.create({ signal: options.signal });
  await lease.prepare(options.task, options.signal);
  await lease.perform({ ...click, x: 0, y: 0 });
  assert.deepEqual(await lease.verify(options.task, options.signal), { receipt, count: 1 });
  assert.deepEqual(await provider.destroy(lease), {
    kind: "microvm", status: "terminated", sandboxId: "test-vm", controlPlane: "not_found",
  });
  assert.deepEqual(trace, ["browser", "window", "navigate", "ready", "move", "click", "kill", "control-plane"]);
});

function hostedSimulation({ origin = "https://example.com", output = true, acknowledge = true } = {}) {
  const log = [];
  const events = [
    { type: "agent.session.requires_action" },
    { type: "agent.session.turn.item.done", item: {
      type: "computer_use_call",
      output: output ? { type: "computer_screenshot", image_url: "data:image/jpeg;base64,/9j/test" } : null,
    } },
    { type: "agent.session.turn.output_text.done", text: "Example Domain" },
    { type: "agent.session.turn.completed", turn: { subagent_id: null } },
  ];
  const sessions = {
    async create(config) {
      assert.deepEqual(config.environment.network, { access: "restricted", allowed_domains: ["example.com"] });
      assert.equal(config.agent.model, "gpt-6.1-terra");
      assert.equal(config.spend_control.limit, 5);
      log.push("create");
      return { id: "test_session" };
    },
    async retrieve() {
      return { required_actions: [{
        type: "computer_use_approval_request",
        request_id: "test_origin",
        request: { type: "browser_origin_access", origin },
      }] };
    },
    events: {
      async create(_id, request) { log.push(request.events[0].type); },
      async stream() {
        return {
          controller: { abort() { log.push("close_stream"); } },
          async *[Symbol.asyncIterator]() { yield* events; },
        };
      },
    },
    async delete(id) { log.push("delete"); return { id, deleted: acknowledge }; },
  };
  return { log, options: {
    ...openAIHostedDesktop(sessions), task: hostedDesktopFixture, signal: new AbortController().signal,
  } };
}

test("the hosted provider plugs into the same lifecycle and reports session deletion separately", async () => {
  const { log, options } = hostedSimulation();
  const result = await executeCloudGoal(options);
  assert.deepEqual(result.cleanup, { kind: "hosted_desktop", status: "session_deleted" });
  assert.equal(result.evidence.screenshots, 1);
  assert.deepEqual(log, ["create", "agent.session.input.message",
    "agent.session.input.computer_use_approval_request_result", "close_stream", "delete"]);
});

test("the hosted provider stops on an unapproved origin and releases its session", async () => {
  const { log, options } = hostedSimulation({ origin: "https://other.example.com" });
  await assert.rejects(executeCloudGoal(options), /Unapproved hosted desktop action/);
  assert.deepEqual(log, ["create", "agent.session.input.message", "close_stream", "delete"]);
});

test("a hosted answer without a screenshot, or without deletion confirmation, cannot pass", async () => {
  await assert.rejects(executeCloudGoal(hostedSimulation({ output: false }).options), /independent confirmation/);
  await assert.rejects(executeCloudGoal(hostedSimulation({ acknowledge: false }).options), /did not confirm hosted session deletion/);
});
