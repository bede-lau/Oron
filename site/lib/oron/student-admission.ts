import {db} from './store';

export const studentInvitationKind='student-workspace-invitation';
export const studentInvitationConsentVersion='student-workspace-consent-v1';
export function validStudentActor(actor:unknown):actor is string{
 return typeof actor==='string'&&/^[a-zA-Z0-9_:.-]{1,160}$/.test(actor);
}

export function studentAdmissionGuard(owner:string,actor:string,id:string){
 return {sql:` AND EXISTS (SELECT 1 FROM records WHERE id=? AND owner=? AND kind=?
  AND json_extract(data,'$.status')='accepted' AND json_extract(data,'$.actor')=?
  AND json_extract(data,'$.consentVersion')=?)`,
  bindings:[id,owner,studentInvitationKind,actor,studentInvitationConsentVersion]};
}

export async function acceptedStudentInvitation(owner:string,actor:string){
 if(!validStudentActor(actor))return null;
 const row=await db().prepare(`SELECT id FROM records WHERE owner=? AND kind=?
  AND json_extract(data,'$.status')='accepted' AND json_extract(data,'$.actor')=?
  AND json_extract(data,'$.consentVersion')=? LIMIT 1`)
  .bind(owner,studentInvitationKind,actor,studentInvitationConsentVersion).first<{id:string}>();
 return row?.id??null;
}

export async function acceptedStudentActors(owner:string){
 const rows=await db().prepare(`SELECT json_extract(data,'$.actor') AS actor FROM records WHERE owner=? AND kind=?
  AND json_extract(data,'$.status')='accepted' AND json_extract(data,'$.consentVersion')=? LIMIT 64`)
  .bind(owner,studentInvitationKind,studentInvitationConsentVersion).all<{actor:string}>();
 return rows.results.map(row=>row.actor).filter(validStudentActor);
}

export async function previouslyAdmittedStudent(actor:string){
 if(!validStudentActor(actor))return false;
 return !!await db().prepare(`SELECT id FROM records WHERE kind=? AND json_extract(data,'$.status')='accepted'
  AND json_extract(data,'$.actor')=? LIMIT 1`).bind(studentInvitationKind,actor).first();
}
