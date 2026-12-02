import {ownerUser,HttpError} from '@/lib/oron/auth';
import {serviceOwner,serviceTick,serviceGoalTick,serviceWatchTick,serviceEmailTick} from '@/lib/oron/service';
import {getBriefStatus} from '@/lib/oron/scheduling';
import {keyGet} from '@/lib/oron/store';
import {webhookStatus} from '@/lib/oron/telegram';
import {getChatGPTUser} from '@/app/chatgpt-auth';
import {onboardingTools,noArguments,runOnboardingTool} from '@/lib/oron/mcp-operations';
import {refreshPersonalMemory} from '@/lib/oron/personal-memory-updates';
import {GOAL_RUN_SOURCE_PATHS} from '@/lib/oron/jobs';
import {fencedMcp} from '@/lib/host/cutover/runtime';

export const dynamic='force-dynamic';
const tools=[
 ...onboardingTools,
 {name:'oron_status',description:'Read the private assistant delivery status, without reading source bodies.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'oron_refresh_memory',description:'Refresh a bounded batch of the owner\'s saved Gmail, Notion and Drive selections and learn useful source-backed personal memories when automatic memory is enabled. No messages or external writes.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'oron_run_updates',description:'Poll the owner bot, refresh selected saved sources and run due briefs and reminders once. No purchases or external form submissions.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'oron_check_goals',description:'Run only due, owner-configured accountability goal check-ins and return their persisted delivery receipt. This does not poll Telegram, refresh sources, run briefs, or execute other jobs.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'oron_check_important_email',description:'Check only new Gmail messages for urgent or clear action-needed mail and send high-confidence alerts to the owner’s linked private Telegram chat. This does not poll Telegram, refresh saved sources, run briefs, reminders or jobs, or contact anyone else.',inputSchema:{type:'object',properties:{},additionalProperties:false}},
 {name:'oron_check_watches',description:'Check only due public page, government news, Apple price, TechCrunch feed, public research, and confirmed Mastodon or Bluesky account watches for the current owner. Social account checks read public posts only and do not publish, like, reply, or follow. This does not poll Telegram, refresh connected apps, or run briefs, reminders, memory, inbox, or jobs.',inputSchema:{type:'object',properties:{},additionalProperties:false}}
];
function publicWatchTickReceipt(raw:string|null){
 if(!raw)return null;
 try{
  const receipt=JSON.parse(raw) as {startedAt?:unknown;completedAt?:unknown;result?:unknown;error?:unknown};
  const result=receipt.result&&typeof receipt.result==='object'?receipt.result as {checked?:unknown;notified?:unknown}:null;
  return {
   startedAt:typeof receipt.startedAt==='number'&&Number.isFinite(receipt.startedAt)?receipt.startedAt:null,
   completedAt:typeof receipt.completedAt==='number'&&Number.isFinite(receipt.completedAt)?receipt.completedAt:null,
   checked:typeof result?.checked==='number'&&Number.isSafeInteger(result.checked)?result.checked:null,
   notified:typeof result?.notified==='number'&&Number.isSafeInteger(result.notified)?result.notified:null,
   error:typeof receipt.error==='string'?receipt.error.slice(0,240):null
  };
 }catch{return null;}
}
function goalTickReceipt(raw:string|null){
 if(!raw)return null;
 try{
  const receipt=JSON.parse(raw) as {startedAt?:unknown;completedAt?:unknown;result?:unknown;error?:unknown};
  const result=receipt.result&&typeof receipt.result==='object'?receipt.result as Record<string,unknown>:null;
  const count=(key:string)=>typeof result?.[key]==='number'&&Number.isSafeInteger(result[key])?result[key]:null;
  return {startedAt:typeof receipt.startedAt==='number'&&Number.isFinite(receipt.startedAt)?receipt.startedAt:null,completedAt:typeof receipt.completedAt==='number'&&Number.isFinite(receipt.completedAt)?receipt.completedAt:null,due:count('due'),sent:count('sent'),failed:count('failed'),uncertain:count('uncertain'),skipped:count('skipped'),deferred:count('deferred'),error:typeof receipt.error==='string'?receipt.error.slice(0,240):null};
 }catch{return null;}
}
async function handle(request:Request){
 let rpc:{jsonrpc?:string;method?:string;id?:string|number|null;params?:{name?:string;arguments?:unknown}}|undefined;
 const response=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
 try{
  const body=await request.text();if(body.length>16000)throw new HttpError(413,'Request is too large.');
  rpc=JSON.parse(body);if(!rpc||rpc.jsonrpc!=='2.0'||typeof rpc.method!=='string')throw new HttpError(400,'Use JSON-RPC 2.0.');
  if(rpc.method.startsWith('notifications/'))return new Response(null,{status:202});
  let result:unknown;
  if(rpc.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'Oron',version:'1.1.0'}};
  else if(rpc.method==='tools/list')result={tools};
  else if(rpc.method==='ping')result={};
  else if(rpc.method==='tools/call'){
   const identity=await getChatGPTUser();
   const owner=identity?(await ownerUser(request)).userId:await serviceOwner();
   if(['oron_status','oron_run_updates','oron_refresh_memory','oron_check_watches','oron_check_goals','oron_check_important_email'].includes(rpc.params?.name??''))noArguments(rpc.params?.arguments);
   let data:unknown;
   if(rpc.params?.name==='oron_status'){
    let transport:{mode:'webhook'|'private-polling'|'unknown';confirmed:boolean}={mode:'private-polling',confirmed:false};
    try{const webhook=await webhookStatus(owner);transport={mode:webhook.active?'webhook':'private-polling',confirmed:webhook.active};}catch{transport={mode:'unknown',confirmed:false};}
    data={brief:await getBriefStatus(owner),lastTick:await keyGet('last-service-tick:'+owner),lastGoalTick:goalTickReceipt(await keyGet('last-goal-tick:'+owner)),lastPublicWatchTick:publicWatchTickReceipt(await keyGet('last-public-watch-tick:'+owner)),transport};
   }
   else if(rpc.params?.name==='oron_refresh_memory')data=await refreshPersonalMemory(owner);
   else if(rpc.params?.name==='oron_run_updates')data=await serviceTick(owner,GOAL_RUN_SOURCE_PATHS.mcpRunUpdates);
   else if(rpc.params?.name==='oron_check_goals')data=await serviceGoalTick(owner,Date.now(),GOAL_RUN_SOURCE_PATHS.mcpCheckGoals);
   else if(rpc.params?.name==='oron_check_important_email')data=await serviceEmailTick(owner);
   else if(rpc.params?.name==='oron_check_watches')data=await serviceWatchTick(owner);
   else data=await runOnboardingTool(owner,rpc.params?.name??'',rpc.params?.arguments);
   result={content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data,isError:false};
  }else return response({jsonrpc:'2.0',id:rpc.id??null,error:{code:-32601,message:'Method not found.'}});
  return response({jsonrpc:'2.0',id:rpc.id??null,result});
 }catch(error){return response({jsonrpc:'2.0',id:rpc?.id??null,error:{code:error instanceof HttpError?-32000:-32602,message:error instanceof HttpError?error.message:'Invalid request.'}},error instanceof HttpError?error.status:400);}
}
// With the cutover write fence off (the default) this is `handle` itself.
export const POST=fencedMcp(handle);
