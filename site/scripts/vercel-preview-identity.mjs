// Mints a short-lived synthetic session for the private Vercel preview. Run it on the operator's machine:
//   ORON_PREVIEW_IDENTITY_SECRET=... node scripts/vercel-preview-identity.mjs [name] [minutes]
// The subject is always namespaced (vercel-preview-synthetic:<name>) and the email uses a reserved domain,
// so the token can never name an existing owner or student. Paste the output into the preview sign-in form.
import { SignJWT } from "jose";

const [name = "owner", minutes = "60"] = process.argv.slice(2);
const secret = process.env.ORON_PREVIEW_IDENTITY_SECRET ?? "";
const lifetime = Number(minutes) * 60;
if (secret.length < 32) throw new Error("Set ORON_PREVIEW_IDENTITY_SECRET to at least 32 characters.");
if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) throw new Error("Use a lowercase synthetic name such as owner or student-1.");
if (!Number.isInteger(lifetime) || lifetime < 60 || lifetime > 12 * 3600) throw new Error("Choose 1 to 720 minutes.");

const issuedAt = Math.floor(Date.now() / 1000);
const token = await new SignJWT({ email: `${name}@oron-preview.invalid`, name: `Synthetic ${name}` })
  .setProtectedHeader({ alg: "HS256" })
  .setSubject(`vercel-preview-synthetic:${name}`)
  .setIssuer("oron-vercel-preview")
  .setAudience("oron-vercel-preview-session")
  .setIssuedAt(issuedAt)
  .setExpirationTime(issuedAt + lifetime)
  .sign(new TextEncoder().encode(secret));
process.stdout.write(`${token}\n`);
