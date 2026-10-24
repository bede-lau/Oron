import BrowserCompanion from './view';
import {requireChatGPTUser} from '@/app/chatgpt-auth';
import {ownerForUser} from '@/lib/oron/auth';
export default async function Page(){await ownerForUser(await requireChatGPTUser('/browser'));return <BrowserCompanion/>;}
