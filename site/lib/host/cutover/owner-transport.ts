/**
 * How the owner's machine reaches the Sites operator surface: one exact HTTPS origin, the owner's session
 * and the operator grant on that origin only, and no redirect followed. Runs on the owner's machine, never
 * in a host.
 */
import { OperatorError, type OperatorSend } from "./operator-client";

export const OPERATOR_PATH = "/api/operator-cutover";
/** Accepts exactly `https://host` or `https://host:port`: no path, query, fragment or user information. */
export function pinnedOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("The origin is not a URL."); }
  if (url.protocol !== "https:") throw new Error("The origin must use https.");
  if (url.username || url.password) throw new Error("The origin must not carry user information.");
  if (value !== url.origin) throw new Error("Pass the exact origin: https://host with nothing after it.");
  return url.origin;
}
const headerValue = (value: string, what: string) => { if (!value || /[^\x20-\x7e]/.test(value)) throw new Error(`The ${what} holds characters a request header cannot carry.`); return value; };

/**
 * `session` is the owner's signed session as their browser sends it to this origin: the value of the Cookie
 * header. It and the grant are sent to the pinned origin only. A redirect is an answer from somewhere that
 * wants the request sent elsewhere; it is refused and never followed.
 */
export function createOwnerSend(input: { origin: string; session: string; fetch: typeof fetch }): OperatorSend {
  const origin = pinnedOrigin(input.origin), session = headerValue(input.session, "session");
  return async request => {
    const response = await input.fetch(origin + OPERATOR_PATH, {
      method: "POST", redirect: "manual", credentials: "omit", referrerPolicy: "no-referrer",
      headers: { origin, "content-type": "application/json", cookie: session, authorization: headerValue(request.authorization, "grant") },
      body: request.body,
    });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) throw new OperatorError(502, "The origin answered with a redirect. It was not followed and nothing was sent elsewhere.");
    if (response.redirected || (response.url && new URL(response.url).origin !== origin)) throw new OperatorError(502, "The answer did not come from the pinned origin.");
    return response;
  };
}
