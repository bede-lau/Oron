/**
 * The owner a signed scheduler lane runs for. Call it only after the lane's exact-path signature check.
 *
 * On Sites this is `serviceOwner()`, unchanged: the Sites dispatch boundary and its service flags. A composition
 * root that replaces `cloudflare:workers` and exports `signedLaneOwner` answers instead (the production host:
 * the store's canonical owner, only while activated) and the Sites flags are never consulted there. This seam is
 * for the signed lanes only; `/api/service/*` and `/mcp` keep calling `serviceOwner()`, which a composed host
 * leaves closed.
 */
import * as host from "cloudflare:workers";
import { HttpError } from "../oron/auth";
import { serviceOwner } from "../oron/service";

export async function signedLaneOwner(): Promise<string> {
  const resolve = (host as unknown as { signedLaneOwner?: () => Promise<string | null> }).signedLaneOwner;
  if (typeof resolve !== "function") return serviceOwner();
  const owner = await resolve();
  if (!owner) throw new HttpError(403, "Scheduler ingress is not enabled on this Site.");
  return owner;
}
