// Vercel Queues adapter: the only file that touches `@vercel/queue`. It is imported lazily and only after the
// candidate is switched on, so a host without the queue (Sites, tests, an unconfigured Vercel project) never loads it.
import {WAKE_TOPIC,type WakePublisher} from './contract';

export const vercelWakePublisher:WakePublisher=async(message,options)=>{
 const {send}=await import('@vercel/queue');
 const sent=await send(WAKE_TOPIC,message,options);
 return {messageId:sent.messageId??null};
};
/** Push delivery: resolving acknowledges, throwing asks for redelivery after five seconds (`WakePublishError` only). */
export async function vercelWakeCallback(request:Request,handle:(message:unknown)=>Promise<unknown>):Promise<Response>{
 const {handleCallback}=await import('@vercel/queue');
 return handleCallback(async message=>{await handle(message);},{retry:()=>({afterSeconds:5})})(request);
}
