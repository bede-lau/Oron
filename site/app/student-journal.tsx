import StudentTelegram from './student-telegram';
import StudentStudyGoals from './student-study-goals';
import WellbeingJournal from './oron-wellbeing-journal';

export default function StudentJournal({studyGoals=false,telegram=false}:{studyGoals?:boolean;telegram?:boolean}){
 return <main className="mx-auto w-full max-w-2xl space-y-5 px-4 py-10 sm:px-8">
  <h1 className="text-2xl font-semibold">Your student workspace</h1>
  {telegram&&<StudentTelegram/>}
  {studyGoals&&<StudentStudyGoals telegram={telegram}/>}
  <WellbeingJournal apiPath="/api/student-workspace/journal"/>
 </main>;
}
