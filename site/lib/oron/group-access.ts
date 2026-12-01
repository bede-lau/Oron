import {runtime} from './store';

export function isGroupSubject(value: unknown): value is string {
 return typeof value==='string' && /^[a-zA-Z0-9_:.-]{1,160}$/.test(value);
}

export function groupPreviewEnabled(){
 const mode=runtime().GROUP_COORDINATION_PREVIEW;
 return mode==='pilot'||mode==='true';
}

export function groupPilotActors(): string[] {
 const value=runtime().GROUP_COORDINATION_PILOT_PARTICIPANTS;
 if(!groupPreviewEnabled()||!value||value.length>12_000)return [];
 try {
  const subjects:unknown=JSON.parse(value);
  return Array.isArray(subjects)&&subjects.length<=64&&subjects.every(isGroupSubject)?[...new Set(subjects)]:[];
 } catch {
  return [];
 }
}

export function groupPilotAllowed(actor:string){
 return groupPilotActors().includes(actor);
}
