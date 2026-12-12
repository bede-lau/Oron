import {readBoundedBodyBytes} from './bounded-response-bytes';

export async function readStudentGmailJson(response:Response,maximum:number,unavailable:()=>Error):Promise<Record<string,unknown>>{
 if(!response.body)throw unavailable();
 const bytes=await readBoundedBodyBytes(response.body,maximum,unavailable,'cancel-always');
 try{
  const value:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(!value||typeof value!=='object'||Array.isArray(value))throw unavailable();
  return value as Record<string,unknown>;
 }catch{throw unavailable();}
}
