const encoder = new TextEncoder();

type Config = { endpoint: URL; secret: string };
type RuntimeEnv = {
 ORON_AGENT_RUNTIME_URL?: unknown;
 ORON_AGENT_RUNTIME_SECRET?: unknown;
 ORON_AGENT_RUNTIME_WEBSITE_ORIGINS?: unknown;
};

export function agentRuntimeConfig(env: RuntimeEnv): Config | null {
 const value = env.ORON_AGENT_RUNTIME_URL;
 if (value === undefined || value === '') return null;
 if (typeof value !== 'string' || typeof env.ORON_AGENT_RUNTIME_SECRET !== 'string' ||
     env.ORON_AGENT_RUNTIME_SECRET.length < 32) throw new Error('Agent runtime configuration is incomplete');
 const endpoint = new URL(value);
 if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.port ||
     endpoint.pathname !== '/' || endpoint.search || endpoint.hash) throw new Error('Invalid agent runtime origin');
 return {endpoint, secret:env.ORON_AGENT_RUNTIME_SECRET};
}

export async function sendAgentRuntime(config: Config, path: '/v1/interpretation' | '/v1/website' | '/v1/openai', body: string, signal: AbortSignal) {
 const timestamp = String(Date.now());
 const nonce = crypto.randomUUID();
 const key = await crypto.subtle.importKey('raw', encoder.encode(config.secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
 signal.throwIfAborted();
 const signature = await crypto.subtle.sign('HMAC',key,encoder.encode(`${timestamp}.${nonce}.POST.${path}.${body}`));
 const hex = Array.from(new Uint8Array(signature), byte=>byte.toString(16).padStart(2,'0')).join('');
 const response = await fetch(new URL(path,config.endpoint),{
  method:'POST',redirect:'manual',body,signal,
  headers:{'Content-Type':'application/json','x-oron-timestamp':timestamp,'x-oron-nonce':nonce,'x-oron-signature':hex},
 });
 if (response.status >= 300 && response.status < 400) {
  await response.body?.cancel();
  throw new Error('The Railway runtime returned an unexpected redirect');
 }
 return response;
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
