import { getE2BKeychainCredential } from "./keychain.mjs";

if (process.platform !== "darwin") {
  console.error("This command requires macOS Keychain");
  process.exitCode = 2;
} else {
  try {
    process.env.E2B_API_KEY = getE2BKeychainCredential();
  } catch {
    console.error("Could not read a valid E2B credential from the Oron Keychain item");
    process.exitCode = 2;
  }
  if (!process.exitCode) {
    try {
      await import("./smoke.mjs");
    } finally {
      delete process.env.E2B_API_KEY;
    }
  }
}
