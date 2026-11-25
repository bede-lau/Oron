"use client";

import {useState, type FormEvent} from 'react';
import {Button} from '@/components/ui/button';
import {accountabilitySetupFromTurn, type AccountabilitySetupDraft} from '@/lib/oron/accountability-conversation';

export function StudentGoalComposer({openReview,onForm}:{
  openReview:(draft:AccountabilitySetupDraft)=>Promise<void>;
  onForm:()=>void;
}) {
  const [draft,setDraft]=useState<AccountabilitySetupDraft|null>(null);
  const [message,setMessage]=useState('');
  const [prompt,setPrompt]=useState('What study goal or unfinished commitment would you like to keep up with?');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  async function review(complete:AccountabilitySetupDraft) {
    setBusy(true);setError('');
    try { await openReview(complete); }
    catch { setError('The review couldn’t be opened. Your draft is still here.'); }
    finally { setBusy(false); }
  }
  async function submit(event:FormEvent) {
    event.preventDefault();
    if (busy || !message.trim()) return;
    let turn=accountabilitySetupFromTurn(message,draft?{accountabilitySetup:draft}:null,{delivery:'student-workspace'});
    if (!turn && !draft) {
      if (/^(?:confirm|cancel) goal[.!]?$/i.test(message.trim())) {
        setPrompt('Start with the goal you want to work on.');setMessage('');return;
      }
      const start=accountabilitySetupFromTurn('Create a study goal',null);
      if (start?.draft) turn=accountabilitySetupFromTurn(message,{accountabilitySetup:start.draft},{delivery:'student-workspace'});
    }
    if (!turn || turn.kind!=='reply') return;
    setDraft(turn.draft);setMessage('');setError('');
    if (!turn.draft) {setPrompt(turn.summary);return;}
    if (turn.draft.waitingFor==='confirmation') {await review(turn.draft);return;}
    setPrompt(turn.summary);
  }
  return <form onSubmit={event=>void submit(event)} aria-label="Conversational study goal setup" className="space-y-3">
    {draft?.goal && <p><strong>Your goal</strong> · {draft.goal}</p>}
    {error && <p role="alert">{error}</p>}
    {draft?.waitingFor==='confirmation' ? <Button type="button" disabled={busy} onClick={()=>void review(draft)}>Open goal review</Button> : <>
      <p role="status" style={{whiteSpace:'pre-line'}}>{prompt}</p>
      <label>Your reply<textarea value={message} maxLength={2500} rows={2} onChange={event=>setMessage(event.target.value)} /></label>
      <Button type="submit" disabled={busy||!message.trim()}>Continue</Button>
    </>}
    <Button type="button" variant="ghost" disabled={busy} onClick={onForm}>Use the form instead</Button>
  </form>;
}
