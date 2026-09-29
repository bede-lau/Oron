import OronApp from './oron-app';
import {requireChatGPTUser} from './chatgpt-auth';
export default async function Page(){await requireChatGPTUser('/');return <OronApp/>;}
