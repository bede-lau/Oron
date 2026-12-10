import Link from "next/link";
import { notFound } from "next/navigation";
import { requireChatGPTUser } from "@/app/chatgpt-auth";
import { groupPreviewEnabled, isGroupSubject } from "@/lib/oron/group-access";
import { groupAdmission } from "@/lib/oron/group-membership-access";

export const dynamic = "force-dynamic";
export const metadata = { title: "Group pilot access · Oron", robots: { index: false, follow: false } };

export default async function GroupPilotAccessPage() {
  if (!groupPreviewEnabled()) notFound();
  const { userId } = await requireChatGPTUser("/group-coordination/access");
  if (!isGroupSubject(userId)) notFound();
  const admission = await groupAdmission(userId);

  return <main className="mx-auto w-full max-w-2xl space-y-5 px-4 py-10 sm:px-8">
    <h1 className="text-2xl font-semibold">Group pilot access</h1>
    <p>{admission?.canHost ? "Open the invite link from your group owner, or start a group." : admission ? "Share your Oron account ID privately with your group owner so they can invite you. You can review the invitation in My groups." : "If you’d like to join the pilot, share your Oron account ID privately with the pilot coordinator."}</p>
    <div className="space-y-2">
      <label className="block text-sm font-medium" htmlFor="pilot-account-id">Your Oron account ID</label>
      <input className="w-full rounded-md border border-border bg-background px-3 py-2 text-base" id="pilot-account-id" value={userId} readOnly autoComplete="off" />
    </div>
    {admission && <Link className="inline-block text-sm underline" href="/group-coordination">My groups</Link>}
  </main>;
}
