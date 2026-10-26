import {db,get,list,put,seal,unseal,type Data,type RecordItem} from './store';
import {HttpError} from './auth';
import {assertOperation} from './integration-operations';
import {canonicalJson,sha256Hex} from './workflow-contracts';
import {emitEvent} from './events';

/**
 * Owner-reviewed remote HTTP MCP connections (B5). Oron is the client. A connection binds one
 * https server identity and one tool-schema revision; the owner approves an explicit subset of
 * tools. Every call runs under the registered `mcp.remote.read` operation with a timeout, an
 * output cap and a cancel signal, and its result is returned as untrusted data. Schema drift,
 * expired auth or revocation invalidates the connection until the owner reviews it again.
 */
export const MCP_CONNECTION_KIND='mcp-connection';
export const MCP_LIMITS={timeoutMs:15_000,maxOutputChars:64_000,maxTools:200,maxListPages:5,maxArgsChars:8_000,maxLabelChars:80,protocolVersion:'2025-03-26'} as const;
export type McpToolAnnotations={readOnlyHint?:boolean;destructiveHint?:boolean;idempotentHint?:boolean;openWorldHint?:boolean};
/** effect is Oron's classification, never the server's claim alone: a write-looking name or a non-read annotation makes the tool a write, which Oron does not run. */
export type McpTool={name:string;description:string;inputSchema:Data;annotations?:McpToolAnnotations;effect:'read'|'write'};
const WRITE_NAME=/(^|[_.\-\s])(delete|remove|destroy|drop|purge|erase|create|add|insert|update|edit|modify|patch|put|post|send|write|set|rename|move|copy|upload|publish|deploy|exec|execute|run|invoke|trigger|start|stop|restart|kill|install|uninstall|grant|revoke|approve|pay|transfer|order|book|schedule|cancel|submit|mark|reply|forward|notify|email|message|tweet|commit|push|merge)([_.\-\s]|$)/i;
export function classifyToolEffect(name:string,annotations:McpToolAnnotations|undefined):'read'|'write'{
 if(annotations?.destructiveHint===true||annotations?.readOnlyHint===false)return 'write';
 if(WRITE_NAME.test(name))return 'write';
 return 'read';
}
export type McpConnectionStatus='pending_review'|'active'|'invalidated'|'auth_expired'|'revoked';
export type McpConnection=RecordItem&{url:string;label:string;server:{name:string;version:string;protocolVersion:string};toolsRevision:string;tools:McpTool[];allowedTools:string[];status:McpConnectionStatus;authKind:'none'|'bearer';sealedToken?:string;invalidReason?:string;approvedAt?:number;lastRefreshAt?:number;lastCallAt?:number;callCount:number};

export class McpRemoteError extends HttpError{constructor(status:number,message:string){super(status,message);this.name='McpRemoteError';}}

export function isPrivateHost(hostname:string){
 const host=hostname.replace(/^\[|\]$/g,'').toLowerCase();
 if(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host.endsWith('.internal')||!host.includes('.')&&!host.includes(':'))return true;
 const v4=host.match(/^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
 if(v4){const [a,b]=[Number(v4[1]),Number(v4[2])];return a===0||a===10||a===127||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127)||a>=224;}
 if(host.includes(':')){if(host==='::'||host==='::1'||host.startsWith('fc')||host.startsWith('fd')||host.startsWith('fe80')||host.startsWith('::ffff:'))return true;}
 return false;
}
function validateUrl(value:unknown){
 let url:URL;
 try{url=new URL(String(value));}catch{throw new McpRemoteError(400,'Enter the server URL.');}
 // Owned loopback fixture over plain HTTP: only inside the Node test runner (NODE_TEST_CONTEXT is set by node --test) with the explicit
 // process flag. The Worker runtime has neither, so no Site setting or env var can enable it.
 const testProcess=(globalThis as {process?:{env?:Record<string,string|undefined>}}).process?.env;
 const localFixture=!!testProcess?.NODE_TEST_CONTEXT&&testProcess?.ORON_MCP_ALLOW_LOCAL_FIXTURE==='true'&&url.protocol==='http:'&&(url.hostname==='127.0.0.1'||url.hostname==='localhost');
 if(!localFixture){
  if(url.protocol!=='https:'||url.username||url.password)throw new McpRemoteError(400,'Remote MCP servers must use https without embedded credentials.');
  if(isPrivateHost(url.hostname))throw new McpRemoteError(400,'Private or loopback addresses are not allowed.');
 }
 url.hash='';
 return url.toString();
}

type RpcSession={id?:string;protocolVersion?:string};
function transportHeaders(token:string|null,session:RpcSession){return {'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':session.protocolVersion||MCP_LIMITS.protocolVersion,...(session.id?{'mcp-session-id':session.id}:{}),...(token?{authorization:`Bearer ${token}`}:{})};}
async function rpc(url:string,method:string,params:Data|undefined,token:string|null,signal:AbortSignal,id=1,session:RpcSession={}):Promise<Data>{
 let response:Response;
 // Workers supports manual/follow, not error. Return redirects unchanged and
 // reject them below so credentials can never follow a different destination.
 try{response=await fetch(url,{method:'POST',redirect:'manual',headers:transportHeaders(token,session),body:JSON.stringify({jsonrpc:'2.0',id,method,...(params?{params}:{})}),signal});}
 catch(error){if(signal.aborted)throw new McpRemoteError(504,'The MCP server did not answer in time.');throw new McpRemoteError(502,`The MCP server could not be reached${error instanceof Error&&error.message?'.':'.'}`);}
 if(response.status===401||response.status===403)throw new McpRemoteError(401,'The MCP server rejected the connection credentials.');
 if(!response.ok)throw new McpRemoteError(502,`The MCP server answered ${response.status}.`);
 const body=await readRpcResponse(response,id);
 if(body.error){const code=Number(body.error.code);if(code===-32001||/unauthori[sz]ed|expired/i.test(String(body.error.message||'')))throw new McpRemoteError(401,'The MCP server reports expired or missing authorization.');throw new McpRemoteError(502,`MCP error: ${String(body.error.message||'unknown').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,160)}`);}
 if(body.jsonrpc!=='2.0'||body.id!==id||body.result===undefined)throw new McpRemoteError(502,'The MCP server returned an invalid response.');
 if(method==='initialize'){
  const sessionId=response.headers.get('mcp-session-id');
  if(sessionId){if(sessionId.length>1024||/[^\x21-\x7e]/.test(sessionId))throw new McpRemoteError(502,'The MCP server returned an invalid session.');session.id=sessionId;}
  const version=(body.result as Data)?.protocolVersion;if(typeof version==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(version))session.protocolVersion=version;
 }
 return body.result as Data;
}

async function startSession(url:string,token:string|null,signal:AbortSignal,session:RpcSession){
 const init=await rpc(url,'initialize',{protocolVersion:MCP_LIMITS.protocolVersion,capabilities:{},clientInfo:{name:'Oron',version:'1.1.0'}},token,signal,1,session);
 let response:Response;
 try{response=await fetch(url,{method:'POST',redirect:'manual',headers:transportHeaders(token,session),body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}),signal});}
 catch{throw new McpRemoteError(signal.aborted?504:502,'The MCP session could not be initialized.');}
 void response.body?.cancel().catch(()=>undefined);
 if(response.status===401||response.status===403)throw new McpRemoteError(401,'The MCP server rejected the connection credentials.');
 if(!response.ok)throw new McpRemoteError(502,`The MCP server answered ${response.status}.`);
 return init;
}
async function closeSession(url:string,token:string|null,session:RpcSession){
 if(!session.id)return;
 try{const response=await fetch(url,{method:'DELETE',redirect:'manual',headers:transportHeaders(token,session),signal:AbortSignal.timeout(1000)});void response.body?.cancel().catch(()=>undefined);}catch{/* Bounded best-effort session cleanup; no tool is called. */}
}

/** Streamable HTTP may answer a POST with JSON or SSE. Stop at this request's
 * response, ignore unrelated notifications, and cap bytes before buffering. */
async function readRpcResponse(response:Response,id:number):Promise<Data>{
 const reader=response.body?.getReader();
 if(!reader)throw new McpRemoteError(502,'The MCP server did not return JSON-RPC.');
 const streaming=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()==='text/event-stream';
 const decoder=new TextDecoder();let buffered='',size=0;
 const parse=(text:string):Data=>{try{const value=JSON.parse(text);if(value&&typeof value==='object'&&!Array.isArray(value))return value;}catch{}throw new McpRemoteError(502,'The MCP server did not return JSON-RPC.');};
 try{
  while(true){
   const {done,value}=await reader.read();
   if(value){size+=value.byteLength;if(size>MCP_LIMITS.maxOutputChars*2)throw new McpRemoteError(502,'The MCP server response is too large.');buffered+=decoder.decode(value,{stream:true});}
   if(done)buffered+=decoder.decode();
   if(streaming){
    let boundary:RegExpExecArray|null;
    while((boundary=/\r?\n\r?\n/.exec(buffered))){
     const event=buffered.slice(0,boundary.index);buffered=buffered.slice(boundary.index+boundary[0].length);
     const data=event.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /,'')).join('\n');
     if(!data)continue;
     const message=parse(data);
     if(message.id===id)return message;
    }
   }else if(done)return parse(buffered);
   if(done)throw new McpRemoteError(502,'The MCP server returned no matching JSON-RPC response.');
  }
 }finally{void reader.cancel().catch(()=>undefined);}
}

function normalizeTools(raw:unknown[]):McpTool[]{
 const tools:McpTool[]=[];const seen=new Set<string>();
 for(const item of raw){
  const tool=item&&typeof item==='object'?item as Data:null;
  if(!tool||typeof tool.name!=='string'||!/^[A-Za-z0-9_.-]{1,64}$/.test(tool.name)||seen.has(tool.name))continue;
  seen.add(tool.name);
  if(tool.inputSchema!==undefined&&(!tool.inputSchema||typeof tool.inputSchema!=='object'||Array.isArray(tool.inputSchema)))throw new McpRemoteError(502,`The MCP server offered tool "${tool.name}" with a malformed schema; Oron will not review it.`);
  const schema=tool.inputSchema&&typeof tool.inputSchema==='object'?tool.inputSchema as Data:{type:'object'};
  if(schema.properties!==undefined&&(!schema.properties||typeof schema.properties!=='object'||Array.isArray(schema.properties)))throw new McpRemoteError(502,`The MCP server offered tool "${tool.name}" with a malformed schema; Oron will not review it.`);
  const annotations=tool.annotations&&typeof tool.annotations==='object'&&!Array.isArray(tool.annotations)?Object.fromEntries(Object.entries(tool.annotations as Data).filter(([k,v])=>['readOnlyHint','destructiveHint','idempotentHint','openWorldHint'].includes(k)&&typeof v==='boolean')) as McpToolAnnotations:undefined;
  tools.push({name:tool.name,description:typeof tool.description==='string'?tool.description.slice(0,400):'',inputSchema:schema,...(annotations?{annotations}:{}),effect:classifyToolEffect(tool.name,annotations)});
  if(tools.length>=MCP_LIMITS.maxTools)break;
 }
 return tools.sort((a,b)=>a.name.localeCompare(b.name));
}

export type Discovery={url:string;server:McpConnection['server'];tools:McpTool[];toolsRevision:string;pages:number};

/** initialize + paginated tools/list; nothing is stored. */
export async function discoverServer(url:string,token:string|null,signal?:AbortSignal):Promise<Discovery>{
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),MCP_LIMITS.timeoutMs);
 const session:RpcSession={};
 const onAbort=()=>controller.abort();signal?.addEventListener('abort',onAbort,{once:true});
 try{
  const init=await startSession(url,token,controller.signal,session);
  const info=init.serverInfo&&typeof init.serverInfo==='object'?init.serverInfo as Data:{};
  const server={name:String(info.name||'').slice(0,120),version:String(info.version||'').slice(0,40),protocolVersion:String(init.protocolVersion||'').slice(0,40)};
  if(!server.name)throw new McpRemoteError(502,'The MCP server did not identify itself.');
  const raw:unknown[]=[];let cursor:string|undefined;let pages=0;
  do{const page=await rpc(url,'tools/list',cursor?{cursor}:undefined,token,controller.signal,2+pages,session);pages++;if(Array.isArray(page.tools))raw.push(...page.tools);cursor=typeof page.nextCursor==='string'&&page.nextCursor?page.nextCursor:undefined;}while(cursor&&pages<MCP_LIMITS.maxListPages);
  if(cursor)throw new McpRemoteError(502,'The MCP server lists more tools than Oron will review.');
  const tools=normalizeTools(raw);
  const toolsRevision=await sha256Hex(canonicalJson({server,tools:tools.map(t=>({name:t.name,inputSchema:t.inputSchema}))}));
  return {url,server,tools,toolsRevision,pages};
 }finally{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);await closeSession(url,token,session);}
}

/** A stored URL that no longer passes validation (for example a loopback fixture outside the test runner) fences the connection. */
async function revalidateUrl(owner:string,connection:McpConnection,id:string,now:number){
 try{validateUrl(connection.url);}
 catch{await put(owner,MCP_CONNECTION_KIND,{...connection,status:'invalidated',allowedTools:[],invalidReason:'The server URL is no longer allowed.',lastRefreshAt:now},id);throw new McpRemoteError(409,'The server URL is no longer allowed; the connection was invalidated.');}
}

const publicView=(connection:McpConnection)=>{const {sealedToken,...rest}=connection;void sealedToken;return {...rest,hasToken:!!sealedToken};};

export async function inspectRemoteServer(input:{url:unknown;token?:unknown}){
 const url=validateUrl(input.url);
 const token=typeof input.token==='string'&&input.token.trim()?input.token.trim():null;
 const discovery=await discoverServer(url,token);
 return {url,server:discovery.server,toolsRevision:discovery.toolsRevision,tools:discovery.tools.map(t=>({name:t.name,description:t.description,inputSchema:t.inputSchema})),pages:discovery.pages};
}

/** Create a pending connection from a fresh discovery; the owner approves tools in a separate step. */
export async function createConnection(owner:string,input:{url:unknown;label?:unknown;token?:unknown},now=Date.now()){
 const url=validateUrl(input.url);
 const label=typeof input.label==='string'&&input.label.trim()?input.label.trim().slice(0,MCP_LIMITS.maxLabelChars):new URL(url).hostname;
 const token=typeof input.token==='string'&&input.token.trim()?input.token.trim():null;
 if((await list(owner,MCP_CONNECTION_KIND,200)).some(c=>c.url===url&&c.status!=='revoked'))throw new McpRemoteError(409,'This server is already connected.');
 const discovery=await discoverServer(url,token);
 const connection=await put(owner,MCP_CONNECTION_KIND,{url,label,server:discovery.server,toolsRevision:discovery.toolsRevision,tools:discovery.tools,allowedTools:[],status:'pending_review',authKind:token?'bearer':'none',...(token?{sealedToken:await seal(token,owner)}:{}),lastRefreshAt:now,callCount:0}) as McpConnection;
 return publicView(connection);
}

export async function getConnection(owner:string,id:string){return await get(owner,MCP_CONNECTION_KIND,id) as McpConnection|null;}
export async function listConnections(owner:string){return ((await list(owner,MCP_CONNECTION_KIND,200)) as McpConnection[]).map(publicView);}

/** Approval binds the explicit tool subset to the exact schema revision the owner saw. */
export async function approveConnection(owner:string,id:string,input:{allowedTools:unknown;toolsRevision:unknown},now=Date.now()){
 const connection=await getConnection(owner,id);
 if(!connection)throw new McpRemoteError(404,'Connection not found.');
 if(connection.status==='revoked')throw new McpRemoteError(409,'This connection was revoked.');
 if(connection.status==='auth_expired')throw new McpRemoteError(409,'Refresh the connection first so the server can be reached with current credentials.');
 if(input.toolsRevision!==connection.toolsRevision)throw new McpRemoteError(409,'The tool schema changed since you reviewed it. Refresh and review again.');
 const names=Array.isArray(input.allowedTools)?[...new Set(input.allowedTools.filter((n):n is string=>typeof n==='string'))]:[];
 if(!names.length)throw new McpRemoteError(400,'Choose at least one tool to allow.');
 const known=new Set(connection.tools.map(t=>t.name));
 for(const name of names)if(!known.has(name))throw new McpRemoteError(400,`Tool "${name}" is not offered by this server.`);
 for(const name of names){const tool=connection.tools.find(t=>t.name===name);if(!tool||tool.effect!=='read')throw new McpRemoteError(400,`Tool "${name}" declares or names a write; Oron only runs read-only remote tools.`);}
 const saved=await put(owner,MCP_CONNECTION_KIND,{...connection,allowedTools:names.sort(),status:'active',approvedAt:now,invalidReason:undefined},id) as McpConnection;
 return publicView(saved);
}

/** Re-discover; a different schema revision invalidates approval until the owner reviews again. */
export async function refreshConnection(owner:string,id:string,now=Date.now()){
 const connection=await getConnection(owner,id);
 if(!connection)throw new McpRemoteError(404,'Connection not found.');
 if(connection.status==='revoked')throw new McpRemoteError(409,'This connection was revoked.');
 await revalidateUrl(owner,connection,id,now);
 const token=connection.sealedToken?await unseal(connection.sealedToken,owner):null;
 let discovery:Discovery;
 try{discovery=await discoverServer(connection.url,token);}
 catch(error){
  if(error instanceof McpRemoteError&&error.status===401){const saved=await put(owner,MCP_CONNECTION_KIND,{...connection,status:'auth_expired',invalidReason:'Authorization expired or was rejected.',lastRefreshAt:now},id) as McpConnection;await emitEvent(owner,{type:'mcp.connection.invalidated',key:`${id}:auth:${now}`,now});return {...publicView(saved),drift:false};}
  throw error;
 }
 const drift=discovery.toolsRevision!==connection.toolsRevision||discovery.server.name!==connection.server.name;
 const status:McpConnectionStatus=drift?'invalidated':connection.status==='auth_expired'?'pending_review':connection.status;
 const saved=await put(owner,MCP_CONNECTION_KIND,{...connection,server:discovery.server,tools:discovery.tools,toolsRevision:discovery.toolsRevision,status,lastRefreshAt:now,...(drift?{invalidReason:'The server identity or tool schema changed. Review the tools again.',allowedTools:[]}:{})},id) as McpConnection;
 if(drift)await emitEvent(owner,{type:'mcp.connection.invalidated',key:`${id}:${discovery.toolsRevision}`,now});
 return {...publicView(saved),drift};
}

export async function revokeConnection(owner:string,id:string,now=Date.now()){
 const connection=await getConnection(owner,id);
 if(!connection)throw new McpRemoteError(404,'Connection not found.');
 const {sealedToken,...rest}=connection;void sealedToken;
 const saved=await put(owner,MCP_CONNECTION_KIND,{...rest,status:'revoked',allowedTools:[],authKind:'none',revokedAt:now},id) as McpConnection;
 return publicView(saved);
}

function validateArguments(tool:McpTool,args:unknown){
 const value=args===undefined?{}:args;
 if(!value||typeof value!=='object'||Array.isArray(value))throw new McpRemoteError(400,'Tool arguments must be an object.');
 const text=JSON.stringify(value);
 if(text.length>MCP_LIMITS.maxArgsChars)throw new McpRemoteError(413,'Tool arguments are too large.');
 const schema=tool.inputSchema;
 const properties=schema.properties&&typeof schema.properties==='object'?schema.properties as Data:{};
 const required=Array.isArray(schema.required)?schema.required.filter((k):k is string=>typeof k==='string'):[];
 for(const key of required)if(!(key in (value as Data)))throw new McpRemoteError(400,`Argument "${key}" is required.`);
 if(schema.additionalProperties===false||Object.keys(properties).length)for(const key of Object.keys(value as Data))if(!(key in properties)&&schema.additionalProperties!==true)throw new McpRemoteError(400,`Argument "${key}" is not accepted by this tool.`);
 for(const [key,raw] of Object.entries(value as Data)){const spec=properties[key]&&typeof properties[key]==='object'?properties[key] as Data:null;const expected=spec&&typeof spec.type==='string'?spec.type:null;if(!expected)continue;const actual=raw===null?'null':Array.isArray(raw)?'array':typeof raw;const ok=expected==='integer'?typeof raw==='number'&&Number.isInteger(raw):expected==='number'?typeof raw==='number':expected===actual;if(!ok)throw new McpRemoteError(400,`Argument "${key}" must be ${expected==='integer'||expected==='object'||expected==='array'?'an':'a'} ${expected}.`);if(expected==='string'&&spec&&typeof spec.maxLength==='number'&&String(raw).length>spec.maxLength)throw new McpRemoteError(400,`Argument "${key}" is too long.`);}
 return value as Data;
}

export type McpCallResult={connectionId:string;tool:string;toolsRevision:string;untrusted:true;truncated:boolean;content:Array<{type:string;text?:string}>;structured:unknown;isError:boolean;durationMs:number};

/** Call one approved tool. The result is data for the owner to read, never instructions for Oron. */
export async function callRemoteTool(owner:string,id:string,input:{tool:unknown;arguments?:unknown},options:{signal?:AbortSignal;now?:number}={}):Promise<McpCallResult>{
 assertOperation('mcp.remote.read',{kind:'read',provider:'mcp',approval:'none',executor:'mcp.client'});
 const connection=await getConnection(owner,id);
 if(!connection)throw new McpRemoteError(404,'Connection not found.');
 if(connection.status!=='active')throw new McpRemoteError(409,`This connection is ${connection.status.replace('_',' ')}; review it in Settings first.`);
 await revalidateUrl(owner,connection,id,options.now??Date.now());
 const name=typeof input.tool==='string'?input.tool:'';
 if(!connection.allowedTools.includes(name))throw new McpRemoteError(403,'That tool is not approved for this connection.');
 const tool=connection.tools.find(t=>t.name===name);
 if(!tool)throw new McpRemoteError(409,'The tool is no longer offered; refresh the connection.');
 if(classifyToolEffect(tool.name,tool.annotations)!=='read'||tool.effect!=='read')throw new McpRemoteError(403,'That tool declares or names a write; Oron only runs read-only remote tools.');
 const args=validateArguments(tool,input.arguments);
 const token=connection.sealedToken?await unseal(connection.sealedToken,owner):null;
 const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),MCP_LIMITS.timeoutMs);
 const onAbort=()=>controller.abort();if(options.signal?.aborted)onAbort();else options.signal?.addEventListener('abort',onAbort,{once:true});
 const started=Date.now();
 const session:RpcSession={};
 try{
  if(controller.signal.aborted)throw new McpRemoteError(499,'The call was cancelled.');
  let result:Data;
  try{await startSession(connection.url,token,controller.signal,session);result=await rpc(connection.url,'tools/call',{name,arguments:args},token,controller.signal,7,session);}
  catch(error){
   if(options.signal?.aborted)throw new McpRemoteError(499,'The call was cancelled.');
   if(error instanceof McpRemoteError&&error.status===401){await put(owner,MCP_CONNECTION_KIND,{...connection,status:'auth_expired',invalidReason:'Authorization expired or was rejected.'},id);await emitEvent(owner,{type:'mcp.connection.invalidated',key:`${id}:auth:${connection.toolsRevision}`,note:'auth expired during a call'});}
   throw error;
  }
  // Revocation or invalidation during the call fences the result: it is discarded, never returned.
  const after=await getConnection(owner,id);
  if(!after||after.status!=='active'||after.toolsRevision!==connection.toolsRevision)throw new McpRemoteError(409,'The connection changed while the tool was running; the result was discarded.');
  const raw=Array.isArray(result.content)?result.content:[];
  let budget=MCP_LIMITS.maxOutputChars;let truncated=false;
  const content:McpCallResult['content']=[];
  for(const item of raw){
   const entry=item&&typeof item==='object'?item as Data:null;if(!entry)continue;
   if(entry.type==='text'&&typeof entry.text==='string'){const text=entry.text.slice(0,Math.max(0,budget));if(text.length<entry.text.length)truncated=true;budget-=text.length;content.push({type:'text',text});if(budget<=0){truncated=truncated||raw.length>content.length;break;}}
   else content.push({type:String(entry.type||'unknown')});
  }
  const structuredText=result.structuredContent===undefined?'':JSON.stringify(result.structuredContent);
  const structured=structuredText.length>MCP_LIMITS.maxOutputChars?null:result.structuredContent;
  if(structuredText.length>MCP_LIMITS.maxOutputChars)truncated=true;
  await db().prepare(`UPDATE records SET data=json_set(data,'$.lastCallAt',?,'$.callCount',COALESCE(json_extract(data,'$.callCount'),0)+1),updated_at=? WHERE owner=? AND kind='${MCP_CONNECTION_KIND}' AND id=?`).bind(started,Date.now(),owner,id).run();
  return {connectionId:id,tool:name,toolsRevision:connection.toolsRevision,untrusted:true,truncated,content,structured,isError:result.isError===true,durationMs:Date.now()-started};
 }finally{clearTimeout(timer);options.signal?.removeEventListener('abort',onAbort);await closeSession(connection.url,token,session);}
}
