import {notFound} from 'next/navigation';
import Link from 'next/link';
import {requireChatGPTUser} from '@/app/chatgpt-auth';
import {ownerUser} from '@/lib/oron/auth';
import {get,runtime} from '@/lib/oron/store';
import {isSourceEligible} from '@/lib/oron/knowledge';
import './source.css';

export const dynamic='force-dynamic';
export default async function SourcePage({params}:{params:Promise<{id:string}>}){
 const {id}=await params;
 await requireChatGPTUser('/source/'+encodeURIComponent(id));
 const origin=runtime().SITE_ORIGIN||'http://localhost';
 const owner=(await ownerUser(new Request(new URL('/source/'+encodeURIComponent(id),origin)))).userId;
 const source=await get(owner,'source',id);
 if(!source||!isSourceEligible(source))notFound();
 const updated=new Date(source.syncedAt||source.updatedAt).toLocaleString('en-GB',{timeZone:'Europe/London'});
 return <main className="source-document"><Link className="source-document-back" href="/#sources">← Sources</Link><article><p className="source-document-meta">{source.provider} · Revision {source.revision||1} · Captured {updated}</p><h1>{source.title}</h1>{source.reference&&<p className="source-document-reference">{source.reference}</p>}{source.status==='stale'&&<p role="status">The latest refresh failed. This is the last saved capture.</p>}{source.coverage&&<p className="source-document-reference">{source.coverage}</p>}<pre>{source.content||'This capture has no readable text.'}</pre></article></main>;
}
