"use client";

import {useEffect,useState} from 'react';
import {Button} from '@/components/ui/button';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';
import StudentQuietHours from './student-notification-preferences';

type Channel={status:'off'|'pending'|'review'|'linked'|'inactive'|'expired';version:string|null;account?:string;username?:string;chatSuffix?:string;expires?:number;url?:string};
const endpoint='/api/student-workspace/telegram';
export default function StudentTelegram(){
 const [channel,setChannel]=useState<Channel|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{const controller=new AbortController();
  request<Channel>(endpoint,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted)setChannel(data);})
   .catch(()=>{if(!controller.signal.aborted)setError('Could not load your Telegram connection.');});
  return ()=>controller.abort();
 },[]);
 async function action(operation?:'start'|'confirm'|'unlink'){
  if(busy)return;setBusy(true);setError('');
  try{
   const data=await request<Channel>(endpoint,operation?{method:'POST',body:JSON.stringify({operation,version:channel?.version??null,...(operation==='start'?{consent:true}:{})})}:undefined);
   setChannel(previous=>!operation&&data.status==='pending'&&previous?.version===data.version?{...data,url:previous.url}:data);
  }catch(reason){setError(reason instanceof Error?reason.message:'Could not update your Telegram link.');}
  finally{setBusy(false);}
 }
 return <Card render={<section/>} className="settings-card space-y-3" aria-labelledby="student-telegram-title">
  <h2 id="student-telegram-title" className="text-lg font-semibold">Your private Telegram</h2>
  {error&&<p role="alert">{error}</p>}
  {channel?.status==='linked'?<p>Linked to {channel.account}, chat ending in {channel.chatSuffix}. Choose which study goals can send check-ins. To review a spoken reminder, type “voice reminder” in this chat before sending one note to OpenAI for transcription.</p>:
   <p>Link your own one-to-one chat to discuss study goals and receive the check-ins and public-watch alerts you enable. Unlinking stops Telegram delivery.</p>}
  {channel?.status==='pending'&&<><p>Open the bot in your private Telegram account, press Start, then check the connection here. The invitation lasts five minutes.</p>
   {channel.url&&<a href={channel.url} target="_blank" rel="noreferrer">Open @{channel.username} in Telegram</a>}</>}
  {channel?.status==='review'&&<><p>Telegram returned {channel.account}, chat ending in {channel.chatSuffix}. Confirm only if this is your own private chat.</p>
   <Button type="button" disabled={busy} onClick={()=>void action('confirm')}>Confirm my Telegram account</Button></>}
  {channel?.status==='inactive'&&<p>The bot connection changed. Unlink this account before connecting again.</p>}
  {channel?.status==='expired'&&<p>The invitation expired. Start a new connection to continue.</p>}
  {channel&&['off','expired'].includes(channel.status)&&<Button type="button" disabled={busy} onClick={()=>void action('start')}>Connect my private Telegram</Button>}
  {channel?.status==='pending'&&!channel.url&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void action('start')}>Get a new invitation</Button>}
  {channel&&['pending','review','linked','inactive'].includes(channel.status)&&<Button type="button" variant="outline" disabled={busy} onClick={()=>void action('unlink')}>{channel.status==='pending'||channel.status==='review'?'Cancel connection':'Unlink Telegram'}</Button>}
  <Button type="button" variant="outline" disabled={busy} onClick={()=>void action()}>Check Telegram connection</Button>
  <StudentQuietHours/>
 </Card>;
}
