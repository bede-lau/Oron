import { notFound } from 'next/navigation';
import Link from 'next/link';
import { requireChatGPTUser } from '@/app/chatgpt-auth';
import { ownerUser } from '@/lib/oron/auth';
import { get, runtime } from '@/lib/oron/store';
import '@/app/source/[id]/source.css';

export const dynamic = 'force-dynamic';

/** An exact, owner-protected citation to an original user message. */
export default async function ChatSourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const path = '/chat-source/' + encodeURIComponent(id);
  await requireChatGPTUser(path);
  const origin = runtime().SITE_ORIGIN || 'http://localhost';
  const owner = (await ownerUser(new Request(new URL(path, origin)))).userId;
  const message = await get(owner, 'message', id);
  if (!message || message.role !== 'user' || typeof message.content !== 'string' || !message.conversationId) notFound();
  const conversation = await get(owner, 'conversation', message.conversationId);
  if (!conversation) notFound();
  const sent = new Date(message.createdAt).toLocaleString('en-GB', { timeZone: 'Europe/London' });
  return (
    <main className="source-document">
      <Link className="source-document-back" href="/#memory">← Memory</Link>
      <article>
        <p className="source-document-meta">Your message · {sent}</p>
        <h1>Original chat message</h1>
        <p className="source-document-reference">{conversation.title || 'Conversation'}</p>
        <pre>{message.content}</pre>
      </article>
    </main>
  );
}
