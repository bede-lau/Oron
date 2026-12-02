/**
 * Synthetic identities for the private Vercel preview. A session is an HS256 token signed with
 * ORON_PREVIEW_IDENTITY_SECRET and minted outside the deployment (scripts/vercel-preview-identity.mjs).
 * Subjects are namespaced and emails use a reserved domain, so a preview identity can never equal, or be
 * linked by email to, an existing owner or student ID. Any failure yields no identity.
 */
import { jwtVerify } from "jose";

export const PREVIEW_ISSUER = "oron-vercel-preview";
export const PREVIEW_AUDIENCE = "oron-vercel-preview-session";
export const PREVIEW_SUBJECT_PREFIX = "vercel-preview-synthetic:";
export const PREVIEW_EMAIL_DOMAIN = "oron-preview.invalid";
export const PREVIEW_OWNER_ID = `${PREVIEW_SUBJECT_PREFIX}owner`;
export const PREVIEW_SESSION_COOKIE = "__Host-oron-preview-session";
export const PREVIEW_LIMITS = { minSecretChars: 32, maxLifetimeSeconds: 12 * 3600, maxTokenChars: 2048 } as const;

export type PreviewIdentity = { userId: string; email: string; fullName: string | null; expiresAt: number };

const SUBJECT = /^vercel-preview-synthetic:[a-z0-9][a-z0-9-]{0,62}$/;
const EMAIL = /^[a-z0-9][a-z0-9.-]{0,62}@oron-preview\.invalid$/;

export function previewSecret(value: string | undefined): Uint8Array | null {
  if (!value || value.length < PREVIEW_LIMITS.minSecretChars) return null;
  return new TextEncoder().encode(value);
}

export async function verifyPreviewSession(token: string | null | undefined, secret: Uint8Array | null): Promise<PreviewIdentity | null> {
  if (!secret || !token || token.length > PREVIEW_LIMITS.maxTokenChars) return null;
  try {
    const { payload } = await jwtVerify(token, secret, { algorithms: ["HS256"], issuer: PREVIEW_ISSUER, audience: PREVIEW_AUDIENCE, requiredClaims: ["sub", "exp", "iat", "email"] });
    const { sub, exp, iat, email, name } = payload;
    if (typeof sub !== "string" || !SUBJECT.test(sub)) return null;
    if (typeof email !== "string" || !EMAIL.test(email)) return null;
    if (typeof exp !== "number" || typeof iat !== "number" || exp - iat > PREVIEW_LIMITS.maxLifetimeSeconds || exp <= iat) return null;
    if (name !== undefined && (typeof name !== "string" || name.length > 80)) return null;
    return { userId: sub, email, fullName: typeof name === "string" && name ? name : null, expiresAt: exp * 1000 };
  } catch {
    return null;
  }
}
