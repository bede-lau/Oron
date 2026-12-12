import OronApp from './oron-app';
import StudentJournal from './student-journal';
import {groupPilotAllowed,groupPreviewEnabled} from '@/lib/oron/group-access';
import {studentDiningEnabled,studentRailJourneyGrantEnabled,studentWebSocialReadGrantEnabled,studentAppointmentsEnabled,studentWorkspace,studentContactsEnabled,studentSecFilingsEnabled,studentTubeEnabled,studentTubeStatusEnabled,studentBusArrivalsEnabled,studentGroceryEnabled,studentShoeComparisonEnabled,studentGmailEnabled,studentGoogleEnabled,studentEventEnabled,studentLedgerGrantEnabled,studentCaptureGrantEnabled,studentHealthEnabled,studentWatchGrantEnabled,studentStudyEnabled,studentTelegramEnabled} from '@/lib/oron/student-workspace';
import {requireChatGPTUser} from './chatgpt-auth';
import {HttpError} from '@/lib/oron/auth';
import {loadWorkspaceState} from '@/lib/oron/workspace';
import type {State} from './oron-shared';

// The first HTML response contains private owner data, so it must be dynamic.
export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function Page(){
 const user=await requireChatGPTUser('/');
 const personal=await studentWorkspace(user.userId);
 if(personal.mode==='student'&&personal.grant.invitation)return <StudentJournal scope={personal.grant.scope} invitedStudy telegram socialRead={studentWebSocialReadGrantEnabled(personal.grant)} railJourney={studentRailJourneyGrantEnabled(personal.grant)} spendingLedger={studentLedgerGrantEnabled(personal.grant)} calendarCapture={studentCaptureGrantEnabled(personal.grant)} groups={groupPreviewEnabled()} watches={studentWatchGrantEnabled(personal.grant)}/>;
 if(personal.mode==='student')return <StudentJournal scope={personal.grant.scope} groups={groupPilotAllowed(user.userId)} socialRead={studentWebSocialReadGrantEnabled(personal.grant)} dining={studentDiningEnabled(user.userId)} railJourney={studentRailJourneyGrantEnabled(personal.grant)} appointments={studentAppointmentsEnabled(user.userId)} contacts={studentContactsEnabled(user.userId)} secFilings={studentSecFilingsEnabled(user.userId)} tube={studentTubeEnabled(user.userId)} tubeStatus={studentTubeStatusEnabled(user.userId)} busArrivals={studentBusArrivalsEnabled(user.userId)} grocery={studentGroceryEnabled(user.userId)} shoeComparison={studentShoeComparisonEnabled(user.userId)} gmail={studentGmailEnabled(user.userId)} googleEvent={studentEventEnabled(user.userId)} googleCalendar={studentGoogleEnabled(user.userId)} calendarCapture={studentCaptureGrantEnabled(personal.grant)} spendingLedger={studentLedgerGrantEnabled(personal.grant)} healthImport={studentHealthEnabled(user.userId)} watches={studentWatchGrantEnabled(personal.grant)} studyGoals={studentStudyEnabled(user.userId)} telegram={studentTelegramEnabled(user.userId)}/>;
 if(personal.mode==='unavailable')return <main>Your student workspace is unavailable. Contact the Site owner to check access.</main>;
 let initialState:State|undefined;
 let initialError:string|undefined;
 let initialRenderTime:number|undefined;
 try{
  const {state,loadedAt}=await loadWorkspaceState(user);
  initialRenderTime=loadedAt;
  // Persisted records have the same JSON shape used by GET /api/state.
  initialState=state as unknown as State;
 }catch(error){
  if(!(error instanceof HttpError))console.error('Oron workspace failed',error instanceof Error?error.name:'unknown');
  initialError=error instanceof HttpError?error.message:'Unable to load Oron. Please try again.';
 }
 return <OronApp initialState={initialState} initialError={initialError} initialRenderTime={initialRenderTime}/>;
}
