import Link from "next/link";
import { notFound } from "next/navigation";
import { requireChatGPTUser } from "@/app/chatgpt-auth";
import { HttpError } from "@/lib/oron/auth";
import { groupPreviewEnabled } from "@/lib/oron/group-access";
import { readGroup } from "@/lib/oron/group-coordination";
import { GroupBoard } from "../group-board";

export const dynamic = "force-dynamic";
export const metadata = { title: "Study group · Oron", robots: { index: false, follow: false } };

export default async function GroupPage({ params }: { params: Promise<{ id: string }> }) {
  if (!groupPreviewEnabled()) notFound();
  const { id } = await params;
  const actor = await requireChatGPTUser(`/group-coordination/${encodeURIComponent(id)}`);
  let group: Awaited<ReturnType<typeof readGroup>>;
  try { group = await readGroup(actor.userId, id); }
  catch (error) {
    if (error instanceof HttpError && error.status === 404) notFound();
    throw error;
  }
  return <main className="mx-auto w-full max-w-2xl space-y-4 px-4 py-10 sm:px-8">
    <Link className="inline-block text-sm underline underline-offset-2" href="/group-coordination">My groups</Link>
    <GroupBoard key={JSON.stringify([actor.userId, group.id])} initial={group} actor={actor.userId} />
  </main>;
}
