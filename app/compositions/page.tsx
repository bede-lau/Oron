import Compositions from './view';
import {requireChatGPTUser} from '@/app/chatgpt-auth';
import {ownerForUser} from '@/lib/oron/auth';
export default async function Page(){await ownerForUser(await requireChatGPTUser('/compositions'));return <Compositions/>;}
