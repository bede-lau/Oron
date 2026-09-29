import { useState, type FormEvent } from "react";

type GoogleSettings = {
  googleConnected?: boolean;
  googleConfigured?: boolean;
};

type Draft = {
  id: string;
  title: string;
  url: string;
  fields: unknown;
  status: string;
};

async function postJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      data && typeof data === "object" && "error" in data && typeof data.error === "string"
        ? data.error
        : `Request failed (${response.status}).`;
    throw new Error(message);
  }
  return data as T;
}

export function GoogleConnection({
  settings,
  onRefresh,
  onError,
}: {
  settings: GoogleSettings;
  onRefresh: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [saving, setSaving] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [saved, setSaved] = useState(false);

  async function saveCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setSaved(false);
    try {
      await postJson<{ ok: true }>("/api/settings", {
        ...(clientId.trim() ? { googleClientId: clientId.trim() } : {}),
        ...(clientSecret ? { googleClientSecret: clientSecret } : {}),
      });
      setClientId("");
      setClientSecret("");
      setSaved(true);
      await onRefresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not save Google settings.");
    } finally {
      setSaving(false);
    }
  }

  async function connect() {
    setConnecting(true);
    try {
      const { url } = await postJson<{ url: string }>("/api/google/start", {});
      window.location.assign(url);
    } catch (error) {
      setConnecting(false);
      onError(error instanceof Error ? error.message : "Could not start Google connection.");
    }
  }

  const callbackUrl =
    typeof window === "undefined" ? "/api/google/callback" : `${window.location.origin}/api/google/callback`;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="google-connection-title">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 id="google-connection-title" className="text-lg font-semibold">Google</h2>
          <p className="mt-1 text-sm text-slate-600">
            {settings.googleConnected ? "Google access saved. Imports check access when run." : "Connect Gmail and Drive with read-only access."}
          </p>
        </div>
        <button
          type="button"
          className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white disabled:cursor-wait disabled:opacity-60"
          onClick={connect}
          disabled={connecting || !settings.googleConfigured}
        >
          {connecting ? "Connecting…" : "Connect Google"}
        </button>
      </div>

      {!settings.googleConfigured && (
        <form className="mt-5 space-y-3" onSubmit={saveCredentials}>
          <label className="block text-sm font-medium" htmlFor="google-client-id">OAuth client ID</label>
          <input
            id="google-client-id"
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
            type="text"
            autoComplete="off"
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
          />
          <label className="block text-sm font-medium" htmlFor="google-client-secret">OAuth client secret</label>
          <input
            id="google-client-secret"
            className="w-full rounded-lg border border-slate-300 px-3 py-2"
            type="password"
            autoComplete="new-password"
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
          />
          <button
            type="submit"
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium disabled:opacity-60"
            disabled={saving || (!clientId.trim() && !clientSecret)}
          >
            {saving ? "Saving…" : "Save Google credentials"}
          </button>
          {saved && <p className="text-sm text-teal-800" role="status">Google credentials saved.</p>}
        </form>
      )}

      <details className="mt-4 text-sm text-slate-700">
        <summary className="cursor-pointer font-medium">Google setup instructions</summary>
        <ol className="mt-3 list-decimal space-y-2 pl-5">
          <li>Create a personal OAuth web client in Google Cloud and enable the Gmail API and Google Drive API.</li>
          <li>Add this authorized redirect URI to the OAuth client: <code className="break-all rounded bg-slate-100 px-1">{callbackUrl}</code></li>
          <li>Save the OAuth client ID and secret above. Oron requests read-only Gmail and Drive access.</li>
        </ol>
      </details>
    </section>
  );
}

export function GoogleSources({
  onRefresh,
  onError,
}: {
  onRefresh: () => Promise<void>;
  onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState<"gmail" | "drive" | null>(null);
  const [status, setStatus] = useState("");

  async function importSource(provider: "gmail" | "drive") {
    setBusy(provider);
    setStatus("");
    try {
      const result = await postJson<{ documentCount: number; coverage: string }>("/api/sources", { provider });
      setStatus(`Imported ${result.documentCount} ${provider === "gmail" ? "messages" : "documents"}. ${result.coverage}.`);
      await onRefresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not import this source.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5" aria-labelledby="google-sources-title">
      <h2 id="google-sources-title" className="text-lg font-semibold">Google sources</h2>
      <div className="mt-4 flex flex-wrap gap-3">
        <button
          type="button"
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium disabled:opacity-60"
          disabled={busy !== null}
          onClick={() => importSource("gmail")}
        >
          {busy === "gmail" ? "Importing inbox…" : "Import recent inbox"}
        </button>
        <button
          type="button"
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium disabled:opacity-60"
          disabled={busy !== null}
          onClick={() => importSource("drive")}
        >
          {busy === "drive" ? "Importing Docs…" : "Import recent Docs"}
        </button>
      </div>
      {status && <p className="mt-3 text-sm text-teal-800" role="status">{status}</p>}
    </section>
  );
}

export function DraftGenerator({
  onCreated,
  onError,
}: {
  onCreated: (draft: Draft) => void;
  onError: (message: string) => void;
}) {
  const [url, setUrl] = useState("");
  const [labelsText, setLabelsText] = useState("");
  const [busy, setBusy] = useState(false);

  async function suggestDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    try {
      const labels = labelsText.split(/\r?\n/).map((label) => label.trim()).filter(Boolean);
      const draft = await postJson<Draft>("/api/drafts/suggest", { url: url.trim(), labels });
      onCreated(draft);
      setUrl("");
      setLabelsText("");
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not create a draft.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="rounded-xl border border-slate-200 bg-white p-5" onSubmit={suggestDraft}>
      <h2 className="text-lg font-semibold">Create a draft</h2>
      <label className="mt-4 block text-sm font-medium" htmlFor="draft-source-url">Form URL</label>
      <input
        id="draft-source-url"
        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
        type="url"
        required
        value={url}
        onChange={(event) => setUrl(event.target.value)}
        placeholder="https://luma.com/your-event"
      />
      <label className="mt-4 block text-sm font-medium" htmlFor="draft-labels">Field names (optional, one per line)</label>
      <textarea
        id="draft-labels"
        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
        rows={3}
        value={labelsText}
        onChange={(event) => setLabelsText(event.target.value)}
      />
      <button
        type="submit"
        className="mt-4 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white disabled:cursor-wait disabled:opacity-60"
        disabled={busy || !url.trim()}
      >
        {busy ? "Creating draft…" : "Draft answers"}
      </button>
    </form>
  );
}
