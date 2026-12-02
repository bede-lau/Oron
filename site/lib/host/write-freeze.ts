/**
 * Host seam for the migration write freeze, as seen by code outside the shared route wrapper. The freeze
 * itself (admission on the transport and in the shared wrapper) belongs to the freeze workstream. Until it
 * lands, no composition root exports `writesFrozen`, and this answers "not frozen" on every host.
 *
 * Binding contract for that workstream: the composition root that replaces `cloudflare:workers` exports
 * `writesFrozen(): boolean | Promise<boolean>`, true from the moment new writes are refused. The name is
 * provisional; if the freeze exposes a different reader, this function is the one place to change.
 */
import * as host from "cloudflare:workers";

export async function hostWritesFrozen(): Promise<boolean> {
  const read = (host as unknown as { writesFrozen?: unknown }).writesFrozen;
  return typeof read === "function" ? (await read()) === true : false;
}
