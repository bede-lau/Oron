import {readBounded,robotsAllow,robotsDelayMs} from './public-page-watch';

export class SocialWatchError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) { super(message); this.status=status; this.code=code; }
}

type SocialWatchPolicy = {
  origin: string;
  name: string;
  permits: (url: URL) => boolean;
  ErrorType: typeof SocialWatchError;
  scope: string;
  robots: string;
  rateLimit: string;
  unexpected: string;
  invalidJson: string;
  wrapDelayError?: string;
  http404?: string;
  cancelRejectedBody?: boolean;
};

/** Both public adapters use the same fixed, credential-free request envelope. */
export function socialWatchTransport(policy: SocialWatchPolicy, fetcher: typeof fetch) {
  const {origin, name, ErrorType} = policy;
  const deadline = Date.now() + 30_000;
  const failure = (status: number, code: string, detail: string) =>
    new ErrorType(status, code, detail + ' The previous baseline was kept.');
  const cancel = (response: Response) => response.body?.cancel().catch(() => undefined);
  const read = (url: string, accept: string) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw failure(503, 'timeout', `The ${name} check exceeded its time limit.`);
    return fetcher(url, {method:'GET', redirect:'manual', headers:{'User-Agent':'OronWatch', Accept:accept}, signal:AbortSignal.timeout(Math.min(10_000, remaining))});
  };
  return async (path: string, decode: (text: string) => unknown | Promise<unknown> = JSON.parse) => {
    const page = new URL(path, origin);
    if (page.origin !== origin || page.protocol !== 'https:' || page.username || page.password || page.port || !policy.permits(page))
      throw new ErrorType(400, 'request_refused', `The ${name} request is outside the approved ${policy.scope} scope.`);
    const robots = await read(origin+'/robots.txt','text/plain');
    if (robots.status===404||robots.status===410) {
      if (policy.cancelRejectedBody) await cancel(robots);
    } else {
      if (!robots.ok||!(robots.headers.get('content-type')||'').toLowerCase().startsWith('text/'))
        throw failure(503,'robots_unavailable',`${policy.robots} monitoring policy could not be checked.`);
      const rules = await readBounded(robots,64_000);
      if (!robotsAllow(rules,page.pathname))
        throw failure(403,'robots_denied',`${policy.robots} robots policy does not allow this request.`);
      let delay: number;
      try { delay=robotsDelayMs(rules); }
      catch (error) {
        if (!policy.wrapDelayError) throw error;
        throw failure(503,'crawl_delay',policy.wrapDelayError);
      }
      if (delay>10_000) throw failure(503,'crawl_delay',`${policy.robots} requires a longer delay than this monitor supports.`);
      if (delay) await new Promise(resolve=>setTimeout(resolve,delay));
    }
    const response = await read(page.href, 'application/json');
    if (!response.ok||(response.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase()!=='application/json') {
      if (policy.cancelRejectedBody) await cancel(response);
      if (response.ok) throw failure(503,'invalid_response',policy.unexpected);
      if (response.status>=300&&response.status<400) throw failure(503,'redirect_refused',`The ${name} API redirected.`);
      if (response.status===429) throw failure(429,'rate_limited',policy.rateLimit);
      if (response.status===404&&policy.http404) throw failure(404,'account_not_found',policy.http404);
      throw failure(503,'provider_unavailable',`The ${name} API returned HTTP ${response.status}.`);
    }
    let text: string;
    try { text = await readBounded(response, 750_000); }
    catch { throw failure(503, 'response_too_large', `The ${name} response exceeded the size limit.`); }
    try { return await decode(text); }
    catch (error) {
      if (error instanceof ErrorType) throw error;
      throw failure(503, 'invalid_response', policy.invalidJson);
    }
  };
}

export type SocialWatchItem = {id: string; createdAt: string | null; url: string; summary: string; contentHash: string};
export async function socialWatchPost(id: string, timestamp: unknown, url: string, text: string): Promise<SocialWatchItem> {
  const milliseconds = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  const createdAt = Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const contentHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('');
  return {id, createdAt, url, summary:Array.from(text).slice(0,400).join(''), contentHash};
}
