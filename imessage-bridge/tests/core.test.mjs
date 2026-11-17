import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readConfig, signRequest, identityKey, isAuthError, BridgeAuthError } from "../core.mjs";

const valid = {
  IMESSAGE_BRIDGE_SECRET: "synthetic-bridge-secret-0123456789abcdef",
  SPECTRUM_PROJECT_ID: "synthetic-project-1",
  SPECTRUM_PROJECT_SECRET: "synthetic-project-secret",
  IMESSAGE_LINE_E164: "+15550100001",
  IMESSAGE_ALLOWED_SENDERS: "+15550100002, +15550100003",
  ORON_BASE_URL: "http://localhost:3000/ignored/path"
};

test("readConfig accepts a complete configuration and normalises it", () => {
  const config = readConfig(valid);
  assert.deepEqual(config.senders, ["+15550100002", "+15550100003"]);
  assert.equal(config.baseUrl, "http://localhost:3000");
});

test("readConfig fails closed, naming the variable but never its value", () => {
  const cases = {
    IMESSAGE_BRIDGE_SECRET: "short",
    SPECTRUM_PROJECT_ID: "",
    SPECTRUM_PROJECT_SECRET: "",
    IMESSAGE_LINE_E164: "5550100001",
    IMESSAGE_ALLOWED_SENDERS: "+15550100002,not-a-number",
    ORON_BASE_URL: "http://oron.example"
  };
  for (const [name, value] of Object.entries(cases)) {
    assert.throws(() => readConfig({ ...valid, [name]: value }), error => error.message.includes(name) && (!value || !error.message.includes(value)), name);
  }
  assert.throws(() => readConfig({ ...valid, IMESSAGE_ALLOWED_SENDERS: "" }), /IMESSAGE_ALLOWED_SENDERS/);
  assert.equal(readConfig({ ...valid, ORON_BASE_URL: "https://oron.example" }).baseUrl, "https://oron.example");
});

test("signatures bind timestamp, nonce, path and the exact body bytes", () => {
  const body = Buffer.from('{"v":1,"text":"héllo"}');
  const base = signRequest(valid.IMESSAGE_BRIDGE_SECRET, "1700000000", "abc", "/api/imessage/inbound", body);
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.notEqual(base, signRequest(valid.IMESSAGE_BRIDGE_SECRET, "1700000001", "abc", "/api/imessage/inbound", body));
  assert.notEqual(base, signRequest(valid.IMESSAGE_BRIDGE_SECRET, "1700000000", "abd", "/api/imessage/inbound", body));
  assert.notEqual(base, signRequest(valid.IMESSAGE_BRIDGE_SECRET, "1700000000", "abc", "/api/imessage/delivery", body));
  assert.notEqual(base, signRequest(valid.IMESSAGE_BRIDGE_SECRET, "1700000000", "abc", "/api/imessage/inbound", Buffer.from('{"v":1,"text":"hello"}')));
});

test("identity keys are keyed hashes that separate lines from senders", () => {
  const key = identityKey(valid.IMESSAGE_BRIDGE_SECRET, "sender", "+15550100002");
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.ok(!key.includes("5550100002"));
  assert.notEqual(key, identityKey(valid.IMESSAGE_BRIDGE_SECRET, "line", "+15550100002"));
});

test("authentication failures are recognised; transient failures are not", () => {
  assert.ok(isAuthError(new BridgeAuthError("x")));
  assert.ok(isAuthError(Object.assign(new Error("denied"), { code: 16 })));
  assert.ok(!isAuthError(Object.assign(new Error("UNAVAILABLE"), { code: 14 })));
  assert.ok(!isAuthError(new Error("socket hang up")));
});

test("only the cloud iMessage provider is imported, in the entrypoint alone", () => {
  const read = name => readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
  assert.ok(!/^import .*(spectrum|photon)/m.test(read("core.mjs")));
  assert.ok(/from "@spectrum-ts\/imessage"/.test(read("index.mjs")));
  assert.ok(!/^import .*imessage-local/m.test(read("index.mjs")));
  assert.ok(!/imessage-local|sqlite/.test(read("package.json")));
});
