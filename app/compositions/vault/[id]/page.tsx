import VaultReview from './view';
import {requireChatGPTUser} from '@/app/chatgpt-auth';
import {ownerForUser} from '@/lib/oron/auth';
export default async function Page({params}:{params:Promise<{id:string}>}){const {id}=await params;await ownerForUser(await requireChatGPTUser(`/compositions/vault/${encodeURIComponent(id)}`));return <VaultReview id={id}/>;}
