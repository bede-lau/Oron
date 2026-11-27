import { createHmac, timingSafeEqual } from "node:crypto";

const skewMs = 60_000;
const maxNonces = 8_192;

export function verifier(secret, now = Date.now) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("Missing agent runtime signing secret");
  const used = new Map();
  return (headers, path, body) => {
    const timestamp = headers["x-oron-timestamp"];
    const nonce = headers["x-oron-nonce"];
    const signature = headers["x-oron-signature"];
    const current = now();
    if (typeof timestamp !== "string" || !/^\d{13}$/.test(timestamp) || Math.abs(current - Number(timestamp)) > skewMs ||
        typeof nonce !== "string" || !/^[a-f0-9-]{36}$/.test(nonce) ||
        typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature)) return false;
    const expected = createHmac("sha256", secret).update(`${timestamp}.${nonce}.POST.${path}.`).update(body).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return false;
    for (const [id, expiry] of used) if (expiry < current) used.delete(id);
    if (used.has(nonce) || used.size >= maxNonces) return false;
    used.set(nonce, Number(timestamp) + skewMs);
    return true;
  };
}
