import Link from 'next/link';
import StudentSocialRead from './student-social-read';
import StudentAppointments from './student-appointments';
import StudentDining from './student-dining';
import StudentRailJourney from './student-rail-journey';
import StudentContacts from './student-contacts';
import StudentSecFilings from './student-sec-filings';
import StudentTubeTimetable from './student-tube-timetable';
import StudentTubeFares from './student-tube-fares';
import StudentTubeLineStatus from './student-tube-line-status';
import StudentTubeArrivals from './student-tube-arrivals';
import StudentBusArrivals from './student-bus-arrivals';
import StudentCycleHire from './student-cycle-hire';
import StudentGroceries from './student-groceries';
import StudentMerchantRequests from './student-merchant-requests';
import StudentShoeComparison from './student-shoe-comparison';
import SpendingLedgerPanel from './oron-spending-ledger';
import StudentCalendarCapture from './student-calendar-capture';
import StudentMemoryPanel from './student-memory';
import StudentGoogleCalendar from './student-google-calendar';
import StudentDay from './student-day';
import StudentDailyAgenda from './student-daily-agenda';
import HealthKitReview from './oron-healthkit-review';
import StudentWatches from './student-public-watches';
import StudentTelegram from './student-telegram';
import StudentStudyGoals from './student-study-goals';
import StudentWebChat from './student-web-chat';
import WellbeingJournal from './oron-wellbeing-journal';
import StudentWorkspaceAccessShell from './student-workspace-access-shell';

export default function StudentJournal({scope,groups=false,socialRead=false,appointments=false,dining=false,railJourney=false,contacts=false,secFilings=false,tube=false,tubeStatus=false,busArrivals=false,grocery=false,shoeComparison=false,gmail=false,googleEvent=false,googleCalendar=false,calendarCapture=false,spendingLedger=false,healthImport=false,watches=false,studyGoals=false,invitedStudy=false,telegram=false}:{scope:string;groups?:boolean;socialRead?:boolean;appointments?:boolean;dining?:boolean;railJourney?:boolean;contacts?:boolean;secFilings?:boolean;tube?:boolean;tubeStatus?:boolean;busArrivals?:boolean;grocery?:boolean;shoeComparison?:boolean;gmail?:boolean;googleEvent?:boolean;googleCalendar?:boolean;calendarCapture?:boolean;spendingLedger?:boolean;healthImport?:boolean;watches?:boolean;studyGoals?:boolean;invitedStudy?:boolean;telegram?:boolean}){
 return <main className="mx-auto w-full max-w-2xl space-y-5 px-4 py-10 sm:px-8">
  <StudentWorkspaceAccessShell scope={scope}>
   <h1 className="text-2xl font-semibold">Your student workspace</h1>
   {groups&&<Link className="inline-block underline underline-offset-2" href="/group-coordination" prefetch={false}>My groups</Link>}
   {(studyGoals||invitedStudy)&&<StudentWebChat calendarCapture={calendarCapture} googleEvent={googleCalendar&&googleEvent}/>}
   {telegram&&<StudentTelegram/>}
   {invitedStudy&&telegram&&<StudentDailyAgenda timeZone="Europe/London"/>}
   {socialRead&&<StudentSocialRead/>}
   {watches&&<StudentWatches telegram={telegram} secFilings={secFilings} studyGoals={studyGoals||invitedStudy}/>}
   {studyGoals&&<StudentDay telegram={telegram} googleCalendar={googleCalendar} gmail={gmail}/>}
   {contacts&&<StudentContacts/>}
   {gmail&&<StudentGoogleCalendar gmail calendarCapture={calendarCapture} canCreate={googleCalendar&&googleEvent}/>}
   {googleCalendar&&<StudentGoogleCalendar canCreate={googleEvent}/>}
   {(studyGoals||invitedStudy)&&<StudentStudyGoals telegram={telegram}/>}
   {healthImport&&<HealthKitReview endpoint="/api/student-workspace/healthkit"/>}
   {calendarCapture&&!studyGoals&&!invitedStudy&&<StudentCalendarCapture googleEvent={googleCalendar&&googleEvent}/>}
   {tubeStatus&&<StudentTubeLineStatus/>}
   {tubeStatus&&<StudentTubeArrivals/>}
   {tube&&<StudentTubeTimetable/>}
   {tube&&<StudentTubeFares/>}
   {railJourney&&<StudentRailJourney canFollowUp={studyGoals}/>}
   {busArrivals&&<StudentBusArrivals/>}
   {busArrivals&&<StudentCycleHire/>}
   {appointments&&<StudentAppointments/>}
   {dining&&<StudentDining canFollowUp={studyGoals}/>}
   {grocery&&<StudentGroceries/>}
   {studyGoals&&<StudentMerchantRequests/>}
   {shoeComparison&&<StudentShoeComparison/>}
   {secFilings&&<StudentSecFilings/>}
   <StudentMemoryPanel key={scope} scope={scope}/>
   {spendingLedger&&<SpendingLedgerPanel endpoint="/api/student-workspace/spending-ledger" telegram={telegram}/>}
   <WellbeingJournal apiPath="/api/student-workspace/journal" growthReminders={studyGoals}/>
  </StudentWorkspaceAccessShell>
 </main>;
}
