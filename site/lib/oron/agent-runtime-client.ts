const encoder = new TextEncoder();

type Config = { endpoint: URL; secret: string; host?: 'railway' | 'vercel' };
type RuntimeEnv = {
 ORON_AGENT_RUNTIME_URL?: unknown;
 ORON_AGENT_RUNTIME_SECRET?: unknown;
 ORON_AGENT_RUNTIME_WEBSITE_ORIGINS?: unknown;
 ORON_AGENT_RUNTIME_TRANSFER?: unknown;
 ORON_AGENT_RUNTIME_HOST?: unknown;
 ORON_AGENT_RUNTIME_VERCEL_ORIGIN?: unknown;
};

export function agentRuntimeConfig(env: RuntimeEnv): Config | null {
 const value = env.ORON_AGENT_RUNTIME_URL;
 if (value === undefined || value === '') return null;
 if (typeof value !== 'string' || typeof env.ORON_AGENT_RUNTIME_SECRET !== 'string' ||
     env.ORON_AGENT_RUNTIME_SECRET.length < 32) throw new Error('Agent runtime configuration is incomplete');
 const endpoint = new URL(value);
 if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.port ||
     endpoint.pathname !== '/' || endpoint.search || endpoint.hash) throw new Error('Invalid agent runtime origin');
 return {endpoint, secret:env.ORON_AGENT_RUNTIME_SECRET, host:approvedRuntimeHost(env, endpoint)};
}

const bareOrigin = (value: unknown) => {
 if (typeof value !== 'string') return null;
 let url: URL;
 try { url = new URL(value); } catch { return null; }
 return url.protocol === 'https:' && !url.username && !url.password && !url.port && value === url.origin ? url : null;
};
const onRailway = (url: URL) => /(^|\.)railway\.app$/.test(url.hostname);
const onVercel = (url: URL) => /(^|\.)vercel\.app$/.test(url.hostname);

/**
 * The signature covers the path, not the origin, so the destination is fixed by configuration before
 * anything is signed. Without ORON_AGENT_RUNTIME_HOST the runtime is the existing Railway service and the
 * destination may not be a Vercel one. With ORON_AGENT_RUNTIME_HOST=vercel the destination must equal the
 * one origin approved in ORON_AGENT_RUNTIME_VERCEL_ORIGIN, which may not be a Railway host. Any mismatch
 * (a half-applied cutover or rollback) throws here, before a request is built.
 */
function approvedRuntimeHost(env: RuntimeEnv, endpoint: URL): 'railway' | 'vercel' {
 const mode = env.ORON_AGENT_RUNTIME_HOST, declared = env.ORON_AGENT_RUNTIME_VERCEL_ORIGIN;
 const approved = declared === undefined || declared === '' ? null : bareOrigin(declared);
 if (declared !== undefined && declared !== '' && (!approved || onRailway(approved))) throw new Error('Invalid approved Vercel runtime origin');
 if (mode === undefined || mode === '') {
  if (onVercel(endpoint) || approved?.origin === endpoint.origin) throw new Error('The agent runtime origin is a Vercel origin but Vercel mode is not set');
  if (env.ORON_AGENT_RUNTIME_TRANSFER === 'parts') throw new Error('Part transfer needs the Vercel agent runtime');
  return 'railway';
 }
 if (mode !== 'vercel') throw new Error('Unknown agent runtime host');
 if (!approved || approved.origin !== endpoint.origin) throw new Error('The agent runtime origin is not the approved Vercel origin');
 return 'vercel';
}

type RuntimePath = '/v1/interpretation' | '/v1/website' | '/v1/openai' | `/v1/openai/parts/${string}` | `/v1/openai/commit/${string}`;

export async function sendAgentRuntime(config: Config, path: RuntimePath, body: string | Uint8Array<ArrayBuffer>, signal: AbortSignal) {
 const target = new URL(path, config.endpoint);
 if (target.origin !== config.endpoint.origin || target.pathname !== path) throw new Error('The agent runtime destination changed');
 const timestamp = String(Date.now());
 const nonce = crypto.randomUUID();
 const key = await crypto.subtle.importKey('raw', encoder.encode(config.secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
 signal.throwIfAborted();
 const prefix = encoder.encode(`${timestamp}.${nonce}.POST.${path}.`);
 const payload = typeof body === 'string' ? encoder.encode(body) : body;
 const message = new Uint8Array(prefix.byteLength + payload.byteLength);
 message.set(prefix); message.set(payload, prefix.byteLength);
 const signature = await crypto.subtle.sign('HMAC',key,message);
 const hex = Array.from(new Uint8Array(signature), byte=>byte.toString(16).padStart(2,'0')).join('');
 const response = await fetch(target,{
  method:'POST',redirect:'manual',body,signal,
  headers:{'Content-Type':typeof body === 'string' ? 'application/json' : 'application/octet-stream','x-oron-timestamp':timestamp,'x-oron-nonce':nonce,'x-oron-signature':hex},
 });
 if (response.status >= 300 && response.status < 400) {
  await response.body?.cancel();
  throw new Error('The Railway runtime returned an unexpected redirect');
 }
 return response;
}

/** Off unless the runtime host cannot accept the relay bound in one request (Vercel accepts 4.5 MB). Valid only in Vercel mode. */
export const AGENT_RUNTIME_PART_BYTES = 3 * 1024 * 1024;
export const agentRuntimeUsesParts = (env: RuntimeEnv) => env.ORON_AGENT_RUNTIME_TRANSFER === 'parts';

/**
 * Sends one relay envelope as signed parts and a signed commit. The commit names the part count, size
 * and digest, so the runtime forwards exactly these bytes once or nothing. Its response is the relay response.
 */
export async function sendAgentRuntimeInParts(config: Config, envelope: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
 const transfer = crypto.randomUUID();
 const parts = Math.ceil(envelope.byteLength / AGENT_RUNTIME_PART_BYTES);
 if (parts < 1 || parts > 8) throw new Error('OpenAI runtime request exceeds the size limit');
 for (let index = 0; index < parts; index++) {
  const response = await sendAgentRuntime(config, `/v1/openai/parts/${transfer}/${index}`,
   envelope.subarray(index * AGENT_RUNTIME_PART_BYTES, (index + 1) * AGENT_RUNTIME_PART_BYTES), signal);
  await response.body?.cancel();
  if (!response.ok) throw new Error('The agent runtime did not accept a request part');
 }
 const digest = await crypto.subtle.digest('SHA-256', envelope);
 const sha256 = Array.from(new Uint8Array(digest), byte=>byte.toString(16).padStart(2,'0')).join('');
 return sendAgentRuntime(config, `/v1/openai/commit/${transfer}`, JSON.stringify({parts, bytes:envelope.byteLength, sha256}), signal);
}

export function registeredAgentWebsite(env: RuntimeEnv, url: string) {
 const origins=env.ORON_AGENT_RUNTIME_WEBSITE_ORIGINS;
 if(typeof origins!=='string'||!origins.split(',').map(value=>value.trim()).includes(new URL(url).origin))return undefined;
 const config=agentRuntimeConfig(env);
 if(!config)throw new Error('The registered website reader needs the Railway runtime');
 return async (address:string,signal:AbortSignal):Promise<{url:string;title:string;text:string}>=>{
  if(address!==url)throw new Error('The website reader target changed');
  const response=await sendAgentRuntime(config,'/v1/website',JSON.stringify({url:address}),signal);
  if(!response.ok)throw new Error('The registered website could not be read');
  const data=await response.json() as {transport?:unknown;evidence?:{url?:unknown;title?:unknown;text?:unknown}};
  const result=data.evidence;
  if((data.transport!=='api'&&data.transport!=='playwright')||result?.url!==address||
     typeof result.title!=='string'||result.title.length>512||typeof result.text!=='string'||result.text.length>16_000)throw new Error('The website runtime returned unverifiable evidence');
  return {url:address,title:result.title,text:result.text};
 };
}
