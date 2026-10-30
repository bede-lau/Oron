/** Read one GB Apple App Store listing through Apple's documented Search API. */
const MAX_RESPONSE_BYTES = 256_000;
const MAX_URL_LENGTH = 2048;
const LOOKUP_ORIGIN = 'https://itunes.apple.com/lookup';

export type ApplePriceSnapshot = {
  productId: string;
  title: string;
  pricePence: number;
  currency: 'GBP';
  sourceUrl: string;
  checkedAt: number;
};

/** Accept only a direct GB App Store product URL; reject tracking query strings. */
export function appleProductId(input: unknown): string {
  if (typeof input !== 'string' || input.length > MAX_URL_LENGTH || !/^https:\/\/apps\.apple\.com\//i.test(input) || /[\u0000-\u0020\u007f]/u.test(input)) throw new TypeError('Use a GB App Store product link.');
  let url: URL;
  try { url = new URL(input); } catch { throw new TypeError('Use a GB App Store product link.'); }
  if (url.protocol !== 'https:' || url.hostname !== 'apps.apple.com' || url.username || url.password || url.port || url.search || url.hash) throw new TypeError('Use a direct GB App Store product link without query parameters.');
  // The optional descriptive slug is not an identifier and is never forwarded.
  const match = /^\/gb\/app\/(?:[a-z0-9][a-z0-9-]{0,199}\/)?id([1-9]\d{0,14})\/?$/i.exec(url.pathname);
  if (!match || !Number.isSafeInteger(Number(match[1]))) throw new TypeError('Use a direct GB App Store app link containing its product ID.');
  return match[1];
}

/** Convert the API's decimal GBP price into exact integer pence, rejecting bad precision. */
function priceInPence(price: unknown): number {
  if (typeof price !== 'number' || !Number.isFinite(price) || price < 0) throw new Error('Apple did not return a valid GB price.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(String(price))) throw new Error('Apple did not return a valid GB price.');
  const pence = price * 100;
  const rounded = Math.round(pence);
  if (!Number.isSafeInteger(rounded) || Math.abs(pence - rounded) > 1e-8) throw new Error('Apple did not return a valid GB price.');
  return rounded;
}

async function boundedBody(response: Response): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) { await response.body?.cancel(); throw new Error('The Apple price response was too large.'); }
  if (!response.body) throw new Error('The Apple price response was unavailable.');
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error('The Apple price response was too large.'); }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

/** Prices cover the listed app only, not in-app purchases, subscriptions or fees. */
export async function readApplePrice(input: unknown, fetcher: typeof fetch = fetch): Promise<ApplePriceSnapshot> {
  const productId = appleProductId(input);
  const lookup = new URL(LOOKUP_ORIGIN);
  lookup.searchParams.set('id', productId);
  lookup.searchParams.set('country', 'gb');
  let response: Response;
  try {
    response = await fetcher(lookup.href, { method: 'GET', redirect: 'manual', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  } catch { throw new Error('The Apple price service is unavailable.'); }
  if (!response.ok) { await response.body?.cancel(); throw new Error(`The Apple price service is unavailable (HTTP ${response.status}).`); }
  // The documented lookup returns JSON with text/javascript on Apple's live endpoint.
  // Parse it as JSON only; never execute it as script.
  const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!['application/json', 'text/javascript', 'application/javascript'].includes(contentType)) { await response.body?.cancel(); throw new Error('The Apple price response was not JSON.'); }
  let data: unknown;
  try { data = JSON.parse(await boundedBody(response)); }
  catch (error) { if (error instanceof Error && error.message === 'The Apple price response was too large.') throw error; throw new Error('The Apple price response could not be read.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Apple did not return one matching app.');
  const record = data as { resultCount?: unknown; results?: unknown };
  if (record.resultCount !== 1 || !Array.isArray(record.results) || record.results.length !== 1 || !record.results[0] || typeof record.results[0] !== 'object' || Array.isArray(record.results[0])) throw new Error('Apple did not return one matching app.');
  const app = record.results[0] as Record<string, unknown>;
  if (typeof app.trackId !== 'number' || !Number.isSafeInteger(app.trackId) || String(app.trackId) !== productId || !['software', 'mac-software'].includes(String(app.kind)) || app.currency !== 'GBP') throw new Error('Apple did not return the requested GB app.');
  if (typeof app.trackName !== 'string' || !app.trackName.trim() || app.trackName.length > 200 || /[\u0000-\u001f\u007f]/u.test(app.trackName)) throw new Error('Apple did not return a valid app title.');
  return { productId, title: app.trackName.trim(), pricePence: priceInPence(app.price), currency: 'GBP', sourceUrl: `https://apps.apple.com/gb/app/id${productId}`, checkedAt: Date.now() };
}
