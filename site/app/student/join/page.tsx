import {requireChatGPTUser} from '@/app/chatgpt-auth';
import StudentInvitationClient from './invitation-client';

export const dynamic='force-dynamic';
export const revalidate=0;
export const metadata={title:'Join a student workspace · Oron',robots:{index:false,follow:false}};

export default async function StudentJoinPage(){
 const user=await requireChatGPTUser('/student/join');
 return <StudentInvitationClient email={user.email}/>;
}
