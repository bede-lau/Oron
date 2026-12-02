import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

/**
 * Authenticated encryption for relay request parts at rest. The key is scoped to this purpose: it is
 * not the signing secret or a provider key, and each transfer gets its own derived keys, so a stored
 * row is unreadable from the database alone and cannot be moved to another transfer or index.
 */
export function transferKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}=?$/.test(value)) return null;
  const key = Buffer.from(value, "base64url");
  return key.byteLength === 32 ? key : null;
}

export function transferSeal(key) {
  if (!Buffer.isBuffer(key) || key.byteLength !== 32) throw new Error("Missing transfer encryption key");
  const derive = (transfer, use) => Buffer.from(hkdfSync("sha256", key, Buffer.from(transfer), `oron-agent-runtime-transfer-v1:${use}`, 32));
  return {
    /** iv (12) | tag (16) | ciphertext. */
    seal(transfer, index, bytes) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", derive(transfer, "seal"), iv);
      cipher.setAAD(Buffer.from(`${transfer}.${index}.${bytes.byteLength}`));
      const sealed = Buffer.concat([cipher.update(bytes), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), sealed]);
    },
    /** Throws unless the row is the exact one sealed for this transfer, index and size. */
    open(transfer, index, size, stored) {
      const bytes = Buffer.from(stored);
      const decipher = createDecipheriv("aes-256-gcm", derive(transfer, "seal"), bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(`${transfer}.${index}.${size}`));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    },
    /** Keyed mark used to recognise an identical retry without storing a digest of the plaintext. */
    mark: (transfer, bytes) => createHmac("sha256", derive(transfer, "mark")).update(bytes).digest("hex"),
  };
}
