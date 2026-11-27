import assert from "node:assert/strict";
import test from "node:test";
import { getE2BKeychainCredential } from "./keychain.mjs";

test("Keychain retrieval pipes the credential privately and rejects clipboard mismatches", () => {
  const dummy = "e2b_" + "x".repeat(36);
  assert.equal(getE2BKeychainCredential((binary, args, options) => {
    assert.equal(binary, "/usr/bin/security");
    assert.deepEqual(args, ["find-generic-password", "-s", "org.oron.cloud-computer.e2b",
      "-a", "oron-cloud-computer-verified", "-w"]);
    assert.deepEqual(options.stdio, ["ignore", "pipe", "ignore"]);
    return dummy + "\n";
  }), dummy);
  assert.throws(() => getE2BKeychainCredential(() => "https://clipboard.example/"),
    /Keychain does not contain a valid E2B key/);
});
