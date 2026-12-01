import Link from "next/link";
import { notFound } from "next/navigation";
import { requireChatGPTUser } from "@/app/chatgpt-auth";
import { groupPilotAllowed, groupPreviewEnabled } from "@/lib/oron/group-access";
import { GroupStart } from "./group-board";

export const dynamic = "force-dynamic";
export const metadata = { title: "Study groups · Oron", robots: { index: false, follow: false } };

export default async function GroupStartPage() {
  if (!groupPreviewEnabled()) notFound();
  const { userId } = await requireChatGPTUser("/group-coordination");
  if (!groupPilotAllowed(userId)) notFound();
  return <main className="mx-auto w-full max-w-2xl space-y-5 px-4 py-10 sm:px-8">
    <h1 className="text-2xl font-semibold">Start a study group</h1>
    <p>Share tasks with people you invite.</p>
    <GroupStart />
    <Link className="inline-block text-sm underline" href="/group-coordination/access">My pilot access</Link>
  </main>;
}
