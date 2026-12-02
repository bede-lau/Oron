import { createHmac, timingSafeEqual } from "node:crypto";

export const skewMs = 60_000;
const maxNonces = 8_192;

/** Pure signature and freshness check shared by every host. Returns the claim to record, or null. */
export function signedClaim(secret, header, path, body, current) {
  const timestamp = header("x-oron-timestamp");
  const nonce = header("x-oron-nonce");
  const signature = header("x-oron-signature");
  if (typeof timestamp !== "string" || !/^\d{13}$/.test(timestamp) || Math.abs(current - Number(timestamp)) > skewMs ||
      typeof nonce !== "string" || !/^[a-f0-9-]{36}$/.test(nonce) ||
      typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature)) return null;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${nonce}.POST.${path}.`).update(body).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return null;
  return { nonce, timestamp: Number(timestamp) };
}

export function requireSecret(secret) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("Missing agent runtime signing secret");
  return secret;
}

export function verifier(secret, now = Date.now) {
  requireSecret(secret);
  const used = new Map();
  return (headers, path, body) => {
    const current = now();
    const claim = signedClaim(secret, (name) => headers[name], path, body, current);
    if (!claim) return false;
    for (const [id, expiry] of used) if (expiry < current) used.delete(id);
    if (used.has(claim.nonce) || used.size >= maxNonces) return false;
    used.set(claim.nonce, claim.timestamp + skewMs);
    return true;
  };
}
