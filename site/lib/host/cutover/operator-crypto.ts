/**
 * Sealing for the operator surface. Every successful answer is AES-256-GCM ciphertext under a key derived from
 * the operator's grant secret, so nothing between the host and the operator (a log, a proxy, an agent driving
 * the request) sees a row or an object. The nonce is derived from the request and the plaintext, so asking the
 * same question of the same frozen source gives the same bytes.
 */
const encoder = new TextEncoder();
const bytes = (value: string) => encoder.encode(value);
export const hex = (value: ArrayBuffer | Uint8Array) => [...new Uint8Array(value as ArrayBuffer)].map(byte => byte.toString(16).padStart(2, "0")).join("");
export const sha256Hex = async (value: string | Uint8Array) => hex(await crypto.subtle.digest("SHA-256", (typeof value === "string" ? bytes(value) : value) as BufferSource));

export type OperatorKeys = { seal: CryptoKey; nonce: CryptoKey };
export async function operatorKeys(secret: string): Promise<OperatorKeys> {
  const material = await crypto.subtle.importKey("raw", bytes(secret), "HKDF", false, ["deriveKey"]);
  const derive = (info: string, algorithm: AesKeyGenParams | HmacKeyGenParams, usages: KeyUsage[]) => crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: bytes("oron-operator-export-v1"), info: bytes(info) }, material, algorithm, false, usages);
  return { seal: await derive("seal", { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]), nonce: await derive("nonce", { name: "HMAC", hash: "SHA-256", length: 256 }, ["sign"]) };
}

/** A header and optional raw bytes as one frame: 4-byte header length, header JSON, bytes. */
export function frame(header: unknown, body: Uint8Array = new Uint8Array()) {
  const head = bytes(JSON.stringify(header)), out = new Uint8Array(4 + head.byteLength + body.byteLength);
  new DataView(out.buffer).setUint32(0, head.byteLength);
  out.set(head, 4); out.set(body, 4 + head.byteLength);
  return out;
}
export function unframe<T>(framed: Uint8Array): { header: T; body: Uint8Array } {
  const length = new DataView(framed.buffer, framed.byteOffset, framed.byteLength).getUint32(0);
  if (length > framed.byteLength - 4) throw new Error("The answer is not a valid frame.");
  return { header: JSON.parse(new TextDecoder().decode(framed.subarray(4, 4 + length))) as T, body: framed.subarray(4 + length) };
}

/** `context` names the question (operation and its parameters). It is authenticated, and a different question cannot open the answer. */
export async function sealAnswer(keys: OperatorKeys, context: string, plaintext: Uint8Array) {
  const derived = await crypto.subtle.sign("HMAC", keys.nonce, bytes(`${context}\n${await sha256Hex(plaintext)}`));
  const nonce = new Uint8Array(derived).slice(0, 12);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: bytes(context) }, keys.seal, plaintext as BufferSource));
  const out = new Uint8Array(12 + sealed.byteLength);
  out.set(nonce); out.set(sealed, 12);
  return out;
}
export async function openAnswer(keys: OperatorKeys, context: string, sealed: Uint8Array) {
  if (sealed.byteLength < 28) throw new Error("The answer is too short to be sealed.");
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: sealed.subarray(0, 12) as BufferSource, additionalData: bytes(context) }, keys.seal, sealed.subarray(12) as BufferSource));
}
/** The question as both sides name it: the operation and its parameters, without the per-request nonce and time. */
export function questionContext(body: Record<string, unknown>) {
  const { nonce: _nonce, issuedAt: _issuedAt, ...question } = body;
  void _nonce; void _issuedAt;
  return JSON.stringify(Object.keys(question).sort().map(key => [key, question[key]]));
}

export function constantTimeEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}
