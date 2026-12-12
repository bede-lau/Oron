"use client";

import {useCallback,useEffect,useLayoutEffect,useRef,useState,useSyncExternalStore} from 'react';
import {Button} from '@/components/ui/button';
import StudentAgendaCalendar from './student-agenda-calendar';
import StudentDailyAgenda from './student-daily-agenda';
import StudentCommitmentRow from './student-commitment-row';
import StudentCommitmentFields from './student-commitment-fields';
import {startsStudentCommitment,type CommitmentFields} from '@/lib/oron/student-commitment-capture';
import StudentCalendarImport from './student-calendar-import';
import StudentPublicDeadline from './student-public-deadline';
import StudentAgendaInbox from './student-agenda-inbox';
import {Card} from '@/components/ui/card';
import {request} from './oron-shared';
import type {StudentDayResult} from '@/lib/oron/student-reminder-brief';
import type {CalendarDayBrief} from '@/lib/oron/student-calendar-day-brief';

const endpoint='/api/student-workspace/day';
const defaultZone='Europe/London';
const browserZone=()=>Intl.DateTimeFormat().resolvedOptions().timeZone||defaultZone;
const serverZone=()=>defaultZone;
const subscribeToZone=()=>()=>{};
type LoadedBrief=StudentDayResult&{selection:string;receivedAt:number;googleCalendar?:CalendarDayBrief['googleCalendar']};

export default function StudentDay({telegram,googleCalendar=false,gmail=false}:{telegram:boolean;googleCalendar?:boolean;gmail?:boolean}){
 const [day,setDay]=useState<'today'|'tomorrow'>('today'),[zoneOverride,setZone]=useState<string|null>(null);
 const deviceZone=useSyncExternalStore(subscribeToZone,browserZone,serverZone);
 const zone=zoneOverride??deviceZone;
 const selectionRef=useRef('');
 useLayoutEffect(()=>{selectionRef.current=day+'|'+zone;},[day,zone]);
 const [loadedBrief,setBrief]=useState<LoadedBrief|null>(null),[text,setText]=useState(''),[feedback,setFeedback]=useState('');
 const brief=loadedBrief?.selection===day+'|'+zone&&loadedBrief.timeZone===zone?loadedBrief:null;
 const [version,setVersion]=useState<string>(),[stage,setStage]=useState<StudentDayResult['stage']>();
 const [fields,setFields]=useState<CommitmentFields>(),[captureText,setCaptureText]=useState('');
 const [pasteOpen,setPasteOpen]=useState(false),[pastedText,setPastedText]=useState('');
 const [reminderCandidate,setReminderCandidate]=useState<NonNullable<StudentDayResult['reminderCommitment']>&{version:string;captureText:string}>();
 const [target,setTarget]=useState<{id:string;version:string;workspaceOnly?:true}>();
 const [notify,setNotify]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [voiceLoading,setVoiceLoading]=useState(false),[voiceError,setVoiceError]=useState(''),[voiceSource,setVoiceSource]=useState(false);
 const readVersion=useRef(0),briefGeneration=useRef(0);
 const composerRevision=useRef(0),voiceFocus=useRef(false),commitmentFocus=useRef(false),pasteFocus=useRef(false),pasteTriggerFocus=useRef(false),composerInput=useRef<HTMLInputElement>(null),pasteInput=useRef<HTMLTextAreaElement>(null),pasteTrigger=useRef<HTMLButtonElement>(null),commitmentFieldsRoot=useRef<HTMLDivElement>(null);
 useLayoutEffect(()=>{
  if(pasteFocus.current){pasteFocus.current=false;pasteInput.current?.focus();}
  if(pasteTriggerFocus.current){pasteTriggerFocus.current=false;pasteTrigger.current?.focus();}
  if(voiceFocus.current){voiceFocus.current=false;composerInput.current?.focus();const end=composerInput.current?.value.length??0;composerInput.current?.setSelectionRange(end,end);}
  if(commitmentFocus.current){commitmentFocus.current=false;commitmentFieldsRoot.current?.querySelector('input')?.focus();}
 },[text,fields,pasteOpen]);
 const focusCommitment=useRef<{id:string;version:string}|null>(null);
 useLayoutEffect(()=>{
  const target=focusCommitment.current;
  if(!target)return;
  focusCommitment.current=null;
  const match=brief?.commitments?.find(item=>item.status==='Unfinished'&&item.id===target.id&&item.version===target.version);
  const row=match&&document.getElementById('student-commitment-'+match.id+':'+match.version);
  (row||document.getElementById('student-day-heading'))?.focus();
 },[brief]);
 const read=useCallback((signal?:AbortSignal,open?:{id:string;version:string})=>{
  const selected=++readVersion.current;
  return request<StudentDayResult>(endpoint+'?'+new URLSearchParams({day,zone}),{signal})
   .then(value=>{if(!signal?.aborted&&selected===readVersion.current){
    if(open){
     focusCommitment.current=open;
     if(!value.commitments?.some(item=>item.status==='Unfinished'&&item.id===open.id&&item.version===open.version)){
      setFeedback('That commitment changed. Check the current list before choosing it.');
      window.dispatchEvent(new Event('oron-day-commitment-changed'));
     }else setFeedback('');
    }
    setBrief(current=>{const sameSnapshot=current?.selection===day+'|'+zone&&current.date===value.date&&current.timeZone===value.timeZone;return {...value,...(sameSnapshot&&current.googleCalendar?{googleCalendar:current.googleCalendar}:{}),selection:day+'|'+zone,receivedAt:Date.now()};});setError('');}})
   .catch(reason=>{if(!signal?.aborted&&selected===readVersion.current){
     if(open){window.dispatchEvent(new Event('oron-day-commitment-changed'));document.getElementById('student-day-heading')?.focus();}
     setBrief(null);setError(reason instanceof Error?reason.message:'Could not read your day.');}});
 },[day,zone]);
 const resetCalendar=useCallback(()=>{
  briefGeneration.current++;
  setBrief(current=>current&&current.selection===day+'|'+zone?{...current,googleCalendar:undefined}:current);
  return briefGeneration.current;
 },[day,zone]);
 const includeCalendar=useCallback((value:CalendarDayBrief,generation:number)=>{
  if(generation!==briefGeneration.current||selectionRef.current!==day+'|'+zone||value.timeZone!==zone)return;
  setBrief(current=>current&&current.selection===day+'|'+zone&&current.date===value.date&&current.timeZone===value.timeZone?{...current,googleCalendar:value.googleCalendar}:current);setError('');
 },[day,zone]);
 useEffect(()=>{
  let controller=new AbortController();
  const refresh=()=>{controller.abort();controller=new AbortController();void read(controller.signal);};
  void read(controller.signal);
  const open=(event:Event)=>{
   const target=(event as CustomEvent).detail;
   if(typeof target?.id!=='string'||typeof target.version!=='string')return;
   controller.abort();controller=new AbortController();
   void read(controller.signal,{id:target.id,version:target.version});
  };
  window.addEventListener('oron-open-commitment',open);
  window.addEventListener('oron-student-goal-changed',refresh);
  return ()=>{controller.abort();window.removeEventListener('oron-open-commitment',open);window.removeEventListener('oron-student-goal-changed',refresh);};
 },[read]);
 async function post<T=StudentDayResult>(body:object){return request<T>(endpoint,{method:'POST',body:JSON.stringify(body)});}
 const composerHasDraft=!!(text.trim()||pasteOpen||pastedText.trim()||fields||stage==='pending'||stage==='review'||target);
 async function loadVoiceCommitment(){
  if(!telegram||busy||voiceLoading||composerHasDraft)return;
  const revision=composerRevision.current;
  setVoiceLoading(true);setVoiceError('');
  try{
   const result=await post<{text:string}>({operation:'load-voice-commitment'});
   if(revision!==composerRevision.current){
    setVoiceError('Your draft changed while the voice text was loading. Try again when the composer is clear.');return;
   }
   if(typeof result.text!=='string'||!result.text.trim()||result.text.length>600)throw new Error('No usable voice commitment was returned. Start a new voice commitment in Telegram.');
   composerRevision.current++;
   setText(result.text);setVoiceSource(true);setVoiceError('');setError('');setFeedback('');setStage(undefined);voiceFocus.current=true;
  }catch(reason){
   if(revision===composerRevision.current)setVoiceError(reason instanceof Error?reason.message:'Could not load the voice commitment. Try again from Your day.');
  }finally{setVoiceLoading(false);}
 }
 async function send(message:string,corrected?:CommitmentFields){
  if(busy||!message.trim())return;
  composerRevision.current++;
  setBusy(true);setError('');
  try{
   const result=await post(corrected?{operation:'review-commitment',version,fields:corrected}:{text:message,version,timeZone:zone,notifyTelegram:notify&&!target?.workspaceOnly,target:target?{id:target.id,version:target.version}:undefined});
   setFields(result.commitmentFields);setCaptureText(result.captureText??'');
   const originalRequest=/^(?:please\s+)?remind me to\b/i.test(message.trim())?message:'';
   setReminderCandidate(result.reminderCommitment&&result.version?{...result.reminderCommitment,version:result.version,captureText:originalRequest}:undefined);
   setFeedback(result.message);setText('');
   if(result.stage){setVersion(result.version);setStage(result.stage);}
   if(result.stage==='saved')window.dispatchEvent(new Event('oron-day-commitment-changed'));
   if(result.stage==='saved'||result.stage==='cancelled'){setVersion(undefined);setTarget(undefined);setVoiceSource(false);await read();}
  }catch(e){setError(e instanceof Error?e.message:'Could not update your reminder.');}
  finally{setBusy(false);}
 }
 async function reviewReminderAsCommitment(){
  const candidate=reminderCandidate;if(!candidate||busy)return;
  setBusy(true);setError('');
  try{
   const result=await post({operation:'review-reminder-as-commitment',version:candidate.version});
   if(!result.version||!result.commitmentFields)throw new Error('The commitment review was incomplete. Start the reminder review again.');
   setVersion(result.version);setStage(result.stage);setFields(result.commitmentFields);setCaptureText(result.captureText??candidate.captureText);
   setReminderCandidate(undefined);setText('');setNotify(false);setFeedback(result.message);commitmentFocus.current=true;
  }catch(reason){
   setReminderCandidate(undefined);setVersion(undefined);setStage(undefined);setFields(undefined);setCaptureText('');setNotify(false);
   setText(candidate.captureText);setFeedback(candidate.captureText?'':'Enter the full reminder again to retry the commitment review.');
   setError(reason instanceof Error?reason.message:'Could not open the commitment review.');
  }finally{setBusy(false);}
 }
 async function reviewPastedCommitment(){
  if(busy||!pasteOpen||!pastedText.trim())return;
  const revision=++composerRevision.current,note=pastedText;
  setBusy(true);setError('');
  try{
   const result=await post({operation:'review-pasted-commitment',text:note,timeZone:zone,version:null});
   if(revision!==composerRevision.current){setError('Your note changed while it was being reviewed. Review the current note again.');return;}
   if(!result.version||!result.commitmentFields)throw new Error('The commitment review was incomplete. Review the note again.');
   setVersion(result.version);setStage(result.stage);setFields(result.commitmentFields);setCaptureText(result.captureText??note);
   setPasteOpen(false);setPastedText('');setVoiceSource(false);setFeedback(result.message);commitmentFocus.current=true;
  }catch(reason){
   if(revision===composerRevision.current)setError(reason instanceof Error?reason.message:'Could not review this note as a commitment.');
  }finally{setBusy(false);}
 }
 async function dismiss(id:string,v:string){
  setBusy(true);setError('');
  try{await post({operation:'dismiss',id,version:v});await read();setFeedback('Reminder dismissed.');}
  catch(e){setError(e instanceof Error?e.message:'Could not dismiss your reminder.');}finally{setBusy(false);}
 }
 async function changedCommitment(id:string,notice:string){
  window.dispatchEvent(new Event('oron-day-commitment-changed'));
  if(target?.id===id||stage==='saved'){setStage(undefined);setTarget(undefined);setVersion(undefined);setFields(undefined);setCaptureText('');setText('');}
  await read();setFeedback(notice);
  document.getElementById('student-day-heading')?.focus();
 }
 const commitments=brief?.commitments??[],activeCommitments=commitments.filter(c=>c.status==='Unfinished'),closed=commitments.filter(c=>c.status!=='Unfinished');
 const active=new Map(activeCommitments.map(c=>[c.id,c])),ordinaryReminders=(brief?.reminders??[]).filter(r=>!active.has(r.id));
 return <Card render={<section/>} className="settings-card space-y-4" aria-labelledby="student-day-heading">
  <h2 id="student-day-heading" tabIndex={-1} className="text-lg font-semibold">Your day</h2>
  <div className="flex gap-2">{(['today','tomorrow'] as const).map(d=><Button key={d} type="button" variant={day===d?'default':'outline'} aria-pressed={day===d} onClick={()=>{selectionRef.current=d+'|'+zone;setDay(d);}}>{d==='today'?'Today':'Tomorrow'}</Button>)}</div>
  <label>Brief time zone<input value={zone} onChange={e=>{selectionRef.current=day+'|'+e.target.value;setZone(e.target.value||'');}} maxLength={90}/></label>
  {brief&&!brief.googleCalendar&&!googleCalendar&&<div className="space-y-2">
   <p className="text-sm">Workspace brief loaded <time dateTime={new Date(brief.receivedAt).toISOString()}>{new Date(brief.receivedAt).toLocaleTimeString(undefined,{timeZone:zone,timeStyle:'short'})}</time></p>
   <div aria-live="polite" className="whitespace-pre-line">{brief.message}</div>
  </div>}
  {brief&&(brief.googleCalendar||googleCalendar)&&<section aria-label="Daily timeline" className="space-y-2">
   <h3 className="font-medium">Daily timeline</h3>
   <p>{day==='today'?'Today':'Tomorrow'} · {brief.date} · {zone}</p>
   <p className="text-sm">Workspace brief loaded <time dateTime={new Date(brief.receivedAt).toISOString()}>{new Date(brief.receivedAt).toLocaleTimeString(undefined,{timeZone:zone,timeStyle:'short'})}</time></p>
   {brief.googleCalendar?.state==='checked'&&<p className="text-sm">Google Calendar checked <time dateTime={new Date(brief.googleCalendar.checkedAt).toISOString()}>{new Date(brief.googleCalendar.checkedAt).toLocaleTimeString(undefined,{timeZone:zone,timeStyle:'short'})}</time></p>}
   {brief.googleCalendar?.state==='unavailable'&&<p role="status">Google Calendar is unavailable. Your workspace items are still shown.</p>}
   {brief.googleCalendar?.state==='disconnected'&&<p role="status">Google Calendar is disconnected. Your workspace items are still shown.</p>}
   {brief.googleCalendar?.state==='not-enabled'&&<p role="status">Google Calendar is not enabled for this workspace.</p>}
   <div aria-live="polite">{(()=>{
    const local=(brief.items??[]).map(item=>({key:'local:'+item.id,time:item.time,title:item.title,source:item.kind,at:item.at}));
    const remote=brief.googleCalendar?.state==='checked'?brief.googleCalendar.events.map((event,index)=>({key:'google:'+index,time:event.time,title:event.title,source:'Google Calendar',at:0})):[];
    const rank=(time:string)=>/^all day/i.test(time)?-1:(/^([01]?\d|2[0-3]):([0-5]\d)/.exec(time)?.slice(1).reduce((minutes,part,index)=>minutes+(Number(part)*(index===0?60:1)),0)??1440);
    const entries=[...local,...remote].sort((a,b)=>rank(a.time)-rank(b.time)||a.title.localeCompare(b.title));
    return entries.length?<ol className="space-y-1">{entries.map(entry=><li key={entry.key} className="flex flex-wrap gap-x-2"><time>{entry.time}</time><span>{entry.title}</span><span className="text-sm">{entry.source==='Google Calendar'?'Google Calendar':'Your workspace · '+entry.source}</span></li>)}</ol>:brief.googleCalendar?<p>No reminders, imported events, or calendar events for this day.</p>:<p>Your workspace timeline is ready. Calendar events have not been included.</p>;
   })()}</div>
   {brief.googleCalendar?.state==='checked'&&brief.googleCalendar.partial&&<p>Google has more events. This read covers the first 50 entries.</p>}
   {brief.googleCalendar?.state==='checked'&&!brief.googleCalendar.events.length&&<p>No Google Calendar events returned for this day.</p>}
  </section>}
  {googleCalendar&&brief?.date&&<StudentAgendaCalendar key={[day,brief.date,zone].join('|')} day={day} date={brief.date} zone={zone} refreshBrief={read} onBrief={includeCalendar} onReset={resetCalendar} sourceState={brief.googleCalendar?.state}/>}
  {gmail&&<StudentAgendaInbox/>}
  {telegram&&<StudentDailyAgenda timeZone={zone} googleCalendar={googleCalendar}/>}
  <StudentCalendarImport zone={zone} version={brief?.calendarVersion??null} onSaved={()=>{window.dispatchEvent(new Event('oron-student-calendar-changed'));return read();}}/>
  <StudentPublicDeadline onSaved={()=>{window.dispatchEvent(new Event('oron-day-commitment-changed'));void read();}}/>
  {telegram&&<section aria-label="Telegram voice commitment" className="space-y-2">
   <p>In your linked Telegram chat, send “voice commitment” and then one voice note within 10 minutes. OpenAI transcribes it. Review and save it here.</p>
   <Button type="button" variant="outline" disabled={busy||voiceLoading||composerHasDraft} onClick={()=>void loadVoiceCommitment()}>{voiceLoading?'Loading voice transcript…':'Bring voice note into composer'}</Button>
   {composerHasDraft&&<p>Finish or cancel the current draft before bringing in a voice note.</p>}
   {voiceSource&&<p role="status">Text transcribed from your Telegram voice note. Edit the wording, then review it to save.</p>}
   {voiceError&&<p role="alert">{voiceError}</p>}
  </section>}
  {pasteOpen?<form aria-label="Paste a private note" className="grid gap-2" onSubmit={event=>{event.preventDefault();void reviewPastedCommitment();}}>
   <label>Note to review privately<textarea ref={pasteInput} required maxLength={600} rows={4} disabled={busy} value={pastedText} onChange={event=>{composerRevision.current++;setPastedText(event.target.value);}} placeholder="Maya — ask about the group project tomorrow"/></label>
   <p>This opens editable commitment details. Nothing is saved until you review the fields and choose Save private commitment.</p>
   <div className="flex gap-2"><Button type="submit" disabled={busy||!pastedText.trim()}>Review this note as a private commitment</Button><Button type="button" variant="outline" disabled={busy} onClick={()=>{composerRevision.current++;setPasteOpen(false);setPastedText('');setError('');pasteTriggerFocus.current=true;}}>Cancel pasted note</Button></div>
  </form>:<form className="grid gap-2" onSubmit={e=>{e.preventDefault();if(fields)void send('review commitment',fields);else void send(text);}}>
   {fields?<div ref={commitmentFieldsRoot}><StudentCommitmentFields fields={fields} source={captureText} disabled={busy} change={next=>{setFields(next);setStage('pending');setFeedback('Review your changes before saving.');}}/></div>:<>
    <label>One-time reminder or commitment<input ref={composerInput} required maxLength={600} value={text} onChange={e=>{composerRevision.current++;setText(e.target.value);setReminderCandidate(undefined);if(!e.target.value.trim())setVoiceSource(false);}} placeholder="I promised Maya I’d send the slides by tomorrow at 4pm"/></label>
    <p>Start with “Remind me to”, “I promised”, or “Capture a commitment:”.</p></>}
   {target?.workspaceOnly?<p>This reminder stays in your workspace.</p>:telegram&&!fields&&!startsStudentCommitment(text)&&<label><input type="checkbox" checked={notify} disabled={stage==='review'||stage==='pending'} onChange={e=>setNotify(e.target.checked)}/> Send this reminder to my linked Telegram chat</label>}
   {(!fields||stage!=='review')&&<Button type="submit" disabled={busy||(fields?fields.personState==='unresolved':!text.trim())}>{fields?'Review commitment':stage==='pending'||stage==='review'?'Update reminder review':startsStudentCommitment(text)?'Review commitment':'Review reminder'}</Button>}
  </form>}
  {!pasteOpen&&!fields&&<Button ref={pasteTrigger} type="button" variant="outline" disabled={busy||voiceLoading||composerHasDraft} onClick={()=>{composerRevision.current++;setPasteOpen(true);setPastedText('');setError('');setFeedback('');pasteFocus.current=true;}}>Paste a note to review privately</Button>}
  {reminderCandidate&&<section aria-label="Private commitment option" className="space-y-2">
   <h3>Possible private commitment</h3>
   <dl><div><dt>Person mentioned</dt><dd>{reminderCandidate.person}</dd></div><div><dt>Proposed date</dt><dd>{reminderCandidate.date}</dd></div>
    <div><dt>Proposed time</dt><dd>{reminderCandidate.time||'Choose a time before saving'}</dd></div><div><dt>Time zone</dt><dd>{reminderCandidate.timeZone}</dd></div></dl>
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void reviewReminderAsCommitment()}>Review as a private commitment</Button>
  </section>}
  {feedback&&<p className="whitespace-pre-line" role="status">{feedback}</p>}
  {(stage==='review'||stage==='pending')&&<div className="flex gap-2">
   {stage==='review'&&<Button type="button" disabled={busy} onClick={()=>void send('confirm reminder')}>{fields?'Save private commitment':'Confirm reminder'}</Button>}
   <Button type="button" variant="outline" disabled={busy} onClick={()=>void send('cancel reminder')}>{fields?'Cancel commitment':'Cancel reminder'}</Button>
  </div>}
  {!!activeCommitments.length&&<section aria-label="Unfinished commitments"><h3>Unfinished commitments</h3><ul>
   {activeCommitments.map(item=><StudentCommitmentRow key={item.id+item.version} item={item} changed={changedCommitment}/>)}
  </ul></section>}
  {!!ordinaryReminders.length&&<section aria-label="Active reminders"><h3>Active reminders</h3><ul>
   {ordinaryReminders.map(r=><li key={r.id} className="flex items-center justify-between gap-2"><span>{r.title}{r.commitment&&<> · {r.commitment.person??'No person'}{r.overdue?' · Overdue':''}</>} · {new Date(r.at).toLocaleString(undefined,{timeZone:brief?.timeZone??zone})} {brief?.timeZone??zone}</span><Button type="button" variant="outline" disabled={busy||!!fields||pasteOpen} aria-label={'Reschedule '+r.title} onClick={()=>{composerRevision.current++;setText('Move reminder “'+r.title+'” to ');setTarget({id:r.id,version:r.version,workspaceOnly:r.workspaceOnly});setNotify(r.telegram);setFeedback('Enter the new day and time, then review the change.');}}>Reschedule</Button><Button type="button" variant="outline" disabled={busy} aria-label={'Dismiss '+r.title} onClick={()=>void dismiss(r.id,r.version)}>Dismiss</Button></li>)}
  </ul></section>}
  {!!closed.length&&<details><summary>Completed and dismissed commitments ({closed.length})</summary><ul>
   {closed.map(c=><StudentCommitmentRow key={c.id+c.version} item={c} changed={changedCommitment}/>)}
  </ul></details>}
  {error&&<p role="alert">{error}</p>}
 </Card>;
}
