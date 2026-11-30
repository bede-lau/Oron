import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

const pages = { overview: "About Oron", privacy: "Privacy policy", terms: "Terms of use" } as const;
type DocumentName = keyof typeof pages;
type PageProps = { params: Promise<{ document?: string[] }> };

function documentName(document: string[] = []): DocumentName | null {
  if (!document.length) return "overview";
  if (document.length === 1 && (document[0] === "privacy" || document[0] === "terms")) return document[0];
  return null;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const name = documentName((await params).document);
  return { title: name ? `${pages[name]} · Oron` : "Oron" };
}

function Overview() {
  return <>
    <p>Oron is a personal assistant for research, notes, and tasks. Its signed-in workspace brings together the sources and services you choose to connect.</p>
    <p>With your permission, Oron can read Gmail, Google Drive and Calendar to answer questions, find relevant context, and prepare tasks. You can enable additional permissions for features such as sending email, adding calendar events, or working with Google Tasks and Contacts.</p>
    <p><Link href="/" style={{ textDecoration: "underline" }}>Open your Oron workspace</Link></p>
  </>;
}

function Privacy() {
  return <>
    <p>Effective 30 November 2026. This notice describes how Oron handles data from its Google integration.</p>
    <h2>What Oron accesses</h2>
    <p>When you connect Google, Oron can read the Gmail messages and attachments, Drive files and metadata, and Calendar events available to the permissions you grant. Optional features can request separate permissions to send email, manage Gmail labels, edit Calendar or Tasks, or read and add Contacts. Google shows the permissions requested during consent.</p>
    <h2>How Oron uses the data</h2>
    <p>Oron uses connected data to retrieve evidence, answer your questions, prepare actions, and run the briefs, reminders, and checks you enable. It can keep records of those actions and their results. Data from sources you import can be stored as searchable copies, and relevant details can appear in the conversation, saved notes, or memory used to help you later.</p>
    <h2>Where data is processed</h2>
    <p>Oron stores workspace records and imported content on its hosting infrastructure. Saved Google credentials are encrypted. Relevant portions of a request and its evidence can be processed by OpenAI to provide assistant features and, if you enable private model failover, by the configured fallback model provider. Enabled Telegram delivery can send selected replies or alerts to your linked chat. When you approve an external action, Oron can send the data needed to carry out that action to its destination.</p>
    <p>Oron does not sell Google user data, use it for advertising, or use it to train a general-purpose model. Oron’s use and transfer of information received from Google APIs follows the <a href="https://developers.google.com/terms/api-services-user-data-policy" style={{ textDecoration: "underline" }}>Google API Services User Data Policy</a>, including its Limited Use requirements.</p>
    <h2>How to manage or remove data</h2>
    <p>Use Settings to disconnect Google and stop new reads. You can also remove Oron’s access in your Google Account. To remove copies already saved in your workspace, use the removal or Forget controls for sources, conversations, and memories. Saved copies and derived records may remain until removed. For questions or a deletion request, use the support contact displayed on Oron’s Google consent screen.</p>
  </>;
}

function Terms() {
  return <>
    <p>Oron provides a signed-in personal workspace for working with your information and connected services.</p>
    <p>Connect only accounts and sources you are authorised to use. Check important information and review an action’s recipient, destination, and content before approving it.</p>
    <p>Google and other connected services apply their own terms and permissions. You can manage Oron’s connection to each service in Settings. The privacy policy explains what Oron accesses and how to manage saved data.</p>
  </>;
}

export default async function PublicOronDocument({ params }: PageProps) {
  const name = documentName((await params).document);
  if (!name) notFound();
  return (
    <main style={{ width: "min(100% - 2.5rem, 43rem)", margin: "0 auto", padding: "3rem 0", fontSize: "1rem", lineHeight: 1.65 }}>
      <nav aria-label="About Oron" style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem 1.25rem" }}>
        {([["overview", "/about"], ["privacy", "/about/privacy"], ["terms", "/about/terms"]] as const).map(([key, href]) => (
          <Link key={key} href={href} aria-current={name === key ? "page" : undefined} style={{ textDecoration: "underline" }}>{pages[key]}</Link>
        ))}
      </nav>
      <h1 style={{ margin: "1.5rem 0 0.75rem", fontSize: "2rem", fontWeight: 650 }}>{pages[name]}</h1>
      <article className="oron-public-document">
        {name === "overview" ? <Overview /> : name === "privacy" ? <Privacy /> : <Terms />}
      </article>
      <style>{".oron-public-document p{margin:.8rem 0}.oron-public-document h2{font-size:1.15rem;font-weight:650;margin:1.5rem 0 .25rem}"}</style>
    </main>
  );
}
