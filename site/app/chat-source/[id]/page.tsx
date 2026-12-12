import { notFound } from 'next/navigation';
import Link from 'next/link';
import { requireChatGPTUser } from '@/app/chatgpt-auth';
import { ownerUser } from '@/lib/oron/auth';
import { db, runtime } from '@/lib/oron/store';
import { forgottenContextGuard } from '@/lib/oron/private-context-guard';
import '@/app/source/[id]/source.css';

export const dynamic = 'force-dynamic';

/** An exact, owner-protected citation to an original user message. */
export default async function ChatSourcePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const path = '/chat-source/' + encodeURIComponent(id);
  await requireChatGPTUser(path);
  const origin = runtime().SITE_ORIGIN || 'http://localhost';
  const owner = (await ownerUser(new Request(new URL(path, origin)))).userId;
  const privacy = forgottenContextGuard(owner, [{ kind: 'message', id }], true);
  const row = await db().prepare(`SELECT m.data ->> '$.content' AS content, m.created_at AS createdAt, c.data AS conversation
    FROM records m JOIN records c ON c.owner=m.owner AND c.kind='conversation' AND c.id=m.data ->> '$.conversationId'
    WHERE m.owner=? AND m.kind='message' AND m.id=? AND c.id<>''
      AND m.data ->> '$.role'='user' AND json_type(m.data,'$.content')='text' ${privacy.sql}`)
    .bind(owner, id, ...privacy.bindings).first<{ content: string; createdAt: number; conversation: string }>();
  if (!row) notFound();
  const title = JSON.parse(row.conversation).title;
  const sent = new Date(row.createdAt).toLocaleString('en-GB', { timeZone: 'Europe/London' });
  return (
    <main className="source-document">
      <Link className="source-document-back" href="/#memory">← Memory</Link>
      <article>
        <p className="source-document-meta">Your message · {sent}</p>
        <h1>Original chat message</h1>
        <p className="source-document-reference">{title || 'Conversation'}</p>
        <pre>{row.content}</pre>
      </article>
    </main>
  );
}
