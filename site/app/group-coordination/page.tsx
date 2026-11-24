import { notFound } from "next/navigation";
import { requireChatGPTUser } from "@/app/chatgpt-auth";
import { groupPreviewEnabled } from "@/lib/oron/group-coordination";
import { GroupStart } from "./group-board";

export const dynamic = "force-dynamic";
export const metadata = { title: "Study groups · Oron", robots: { index: false, follow: false } };

export default async function GroupStartPage() {
  if (!groupPreviewEnabled()) notFound();
  await requireChatGPTUser("/group-coordination");
  return <main className="mx-auto w-full max-w-2xl space-y-5 px-4 py-10 sm:px-8">
    <h1 className="text-2xl font-semibold">Start a study group</h1>
    <p>Share tasks with people you invite.</p>
    <GroupStart />
  </main>;
}
