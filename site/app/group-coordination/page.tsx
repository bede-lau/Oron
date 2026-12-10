import Link from "next/link";
import { notFound } from "next/navigation";
import { requireChatGPTUser } from "@/app/chatgpt-auth";
import { groupPreviewEnabled } from "@/lib/oron/group-access";
import { groupAdmission } from "@/lib/oron/group-membership-access";
import { isGroupDirectoryCursor, listStudentGroups, type GroupDirectory } from "@/lib/oron/group-coordination";
import { GroupStart } from "./group-board";

export const dynamic = "force-dynamic";
export const metadata = { title: "Study groups · Oron", robots: { index: false, follow: false } };

type SearchParams = Promise<{ after?: string | string[] }>;

function expiresLabel(timestamp: number): string {
  return `Expires ${new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(timestamp))} UTC`;
}

function GroupDirectoryList({ directory }: { directory: GroupDirectory }) {
  const owned = directory.entries.filter((entry) => entry.access === "owner");
  const joined = directory.entries.filter((entry) => entry.access === "member");
  const invited = directory.entries.filter((entry) => entry.access === "invited");
  const sections = [
    { id: "owned-groups", title: "Groups you own", entries: owned },
    { id: "joined-groups", title: "Groups you’ve joined", entries: joined },
    { id: "pending-group-invitations", title: "Pending invitations", entries: invited },
  ];

  return <div className="space-y-5">
    {sections.map(({ id, title, entries }) => <section key={id} aria-labelledby={id} className="space-y-2">
      <h2 id={id} className="text-lg font-medium">{title}</h2>
      {entries.length ? <ul className="list-inside list-disc space-y-2">
        {entries.map((entry) => <li key={entry.id}>
          <Link prefetch={false} className="underline underline-offset-2" href={`/group-coordination/${encodeURIComponent(entry.id)}`}>{entry.title}</Link>
          {entry.access === "invited" && typeof entry.expiresAt === "number" && <span className="ml-2 text-sm text-muted-foreground">{expiresLabel(entry.expiresAt)}</span>}
        </li>)}
      </ul> : <p className="text-sm text-muted-foreground">None yet.</p>}
    </section>)}
    {directory.next && <nav aria-label="Group directory pages">
      <Link className="underline underline-offset-2" href={{ pathname: "/group-coordination", query: { after: directory.next } }}>Show more groups</Link>
    </nav>}
  </div>;
}

export default async function GroupStartPage({ searchParams }: { searchParams: SearchParams }) {
  if (!groupPreviewEnabled()) notFound();
  const { userId } = await requireChatGPTUser("/group-coordination");
  const admission = await groupAdmission(userId);
  if (!admission) notFound();
  const query = await searchParams;
  const directory = await listStudentGroups(userId, isGroupDirectoryCursor(query?.after) ? query.after : null);

  return <main className="mx-auto w-full max-w-2xl space-y-7 px-4 py-10 sm:px-8">
    <div className="space-y-2">
      <h1 className="text-2xl font-semibold">My groups</h1>
      <p>Open a group you own, have joined or have been invited to.</p>
    </div>
    <GroupDirectoryList directory={directory} />
    {admission.canHost && <section aria-labelledby="start-study-group-heading" className="space-y-3">
      <h2 id="start-study-group-heading" className="text-lg font-medium">Start a study group</h2>
      <GroupStart />
    </section>}
    <Link className="inline-block text-sm underline underline-offset-2" href="/group-coordination/access">My pilot access</Link>
  </main>;
}
