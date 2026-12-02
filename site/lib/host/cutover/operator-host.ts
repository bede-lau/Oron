/**
 * Binds the operator surface to the Sites host. It is on only when the write fence is on, `ORON_OPERATOR_EXPORT`
 * is exactly `synthetic`, and both bindings exist. Removing the surface is: unset the two settings, delete this
 * file with operator.ts, operator-client.ts and operator-crypto.ts, and delete the one branch that calls it.
 */
import { env } from "cloudflare:workers";
import { cutoverFenceEnabled } from "./runtime";
import { operatorRequest } from "./operator";

export const OPERATOR_PATH = "operator-cutover";
const settings = () => env as unknown as Record<string, string | undefined>;

export function operatorSurfaceEnabled() {
  return cutoverFenceEnabled() && settings().ORON_OPERATOR_EXPORT === "synthetic" && Boolean(env.DB) && Boolean(env.BUCKET);
}
/** Call only after the request has been proved to come from the signed-in current owner. */
export function operatorSurface(request: Request): Promise<Response> {
  // The unfenced bindings: this surface writes only its own migration rows, and must read while the source is frozen.
  return operatorRequest(request, { stores: { db: env.DB as D1Database, bucket: env.BUCKET as R2Bucket }, grant: settings().ORON_OPERATOR_GRANT, now: Date.now });
}
