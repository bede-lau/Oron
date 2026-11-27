import { execFileSync } from "node:child_process";

export function getE2BKeychainCredential(read = execFileSync) {
  const key = read("/usr/bin/security",
    ["find-generic-password", "-s", "org.oron.cloud-computer.e2b", "-a", "oron-cloud-computer-verified", "-w"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
  if (!/^e2b_[A-Za-z0-9_-]{16,256}$/.test(key)) throw new Error("Keychain does not contain a valid E2B key");
  return key;
}
