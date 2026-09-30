"use client";

import { useState, type FormEvent } from "react";
import {
  ChevronRight,
  FileText,
  Link2,
  LoaderCircle,
  Mail,
  Sparkles,
} from "lucide-react";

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

function Spinner({ size = 16 }: { size?: number }) {
  return <LoaderCircle className="spin" size={size} aria-hidden="true" />;
}

async function postJson<T>(
  path: string,
  body: Record<string, unknown>,
): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      data &&
      typeof data === "object" &&
      "error" in data &&
      typeof data.error === "string"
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
      onError(
        error instanceof Error
          ? error.message
          : "Could not save Google settings.",
      );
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
      onError(
        error instanceof Error
          ? error.message
          : "Could not start Google connection.",
      );
    }
  }

  const callbackUrl =
    typeof window === "undefined"
      ? "/api/google/callback"
      : `${window.location.origin}/api/google/callback`;

  return (
    <section className="settings-card" aria-labelledby="google-connection-title">
      <div className="settings-title">
        <Mail size={19} aria-hidden="true" />
        <div>
          <h2 id="google-connection-title">Google</h2>
          <p>
            {settings.googleConnected
              ? "Google access saved. Imports check access when they run."
              : "Connect Gmail and Drive with read-only access."}
          </p>
        </div>
        <span
          className={`badge ${settings.googleConnected ? "is-positive" : ""}`}
        >
          {settings.googleConnected ? "Connected" : "Not connected"}
        </span>
      </div>

      {/* Credentials come first: the connect button cannot work without them,
          so it only becomes the primary action once they exist. */}
      {settings.googleConfigured ? (
        <div className="button-row">
          <button
            type="button"
            className={`primary-button${connecting ? " is-busy" : ""}`}
            onClick={connect}
            disabled={connecting}
          >
            {connecting ? <Spinner /> : <Link2 size={15} aria-hidden="true" />}
            {connecting ? "Connecting…" : "Connect Google"}
          </button>
        </div>
      ) : (
        <>
          <label>
            OAuth client ID
            <input
              id="google-client-id"
              type="text"
              autoComplete="off"
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
              placeholder="000000000000-xxxxxxxx.apps.googleusercontent.com"
            />
          </label>
          <label>
            OAuth client secret
            <input
              id="google-client-secret"
              type="password"
              autoComplete="new-password"
              value={clientSecret}
              onChange={(event) => setClientSecret(event.target.value)}
            />
          </label>
          <div className="button-row">
            {/* Nested in the settings form, so this posts through its own
                handler rather than a nested <form>, which HTML forbids. */}
            <button
              type="button"
              className={`secondary-button${saving ? " is-busy" : ""}`}
              onClick={() =>
                void saveCredentials({
                  preventDefault() {},
                } as FormEvent<HTMLFormElement>)
              }
              disabled={saving || (!clientId.trim() && !clientSecret)}
            >
              {saving && <Spinner />}
              {saving ? "Saving…" : "Save Google credentials"}
            </button>
            {saved && (
              <span className="badge is-positive" role="status">
                Credentials saved
              </span>
            )}
          </div>
        </>
      )}

      <details className="disclosure">
        <summary>
          <ChevronRight size={14} aria-hidden="true" />
          Google setup instructions
        </summary>
        <ol className="setup-steps">
          <li>
            Create a personal OAuth web client in Google Cloud and enable the
            Gmail API and Google Drive API.
          </li>
          <li>
            Add this authorized redirect URI to the OAuth client:{" "}
            <code>{callbackUrl}</code>
          </li>
          <li>
            Save the OAuth client ID and secret above. Oron requests read-only
            Gmail and Drive access.
          </li>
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
      const result = await postJson<{
        documentCount: number;
        coverage: string;
      }>("/api/sources", { provider });
      setStatus(
        `Imported ${result.documentCount} ${provider === "gmail" ? "messages" : "documents"}. ${result.coverage}.`,
      );
      await onRefresh();
    } catch (error) {
      onError(
        error instanceof Error
          ? error.message
          : "Could not import this source.",
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="settings-card" aria-labelledby="google-sources-title">
      <div className="settings-title">
        <Mail size={19} aria-hidden="true" />
        <div>
          <h2 id="google-sources-title">Import from Google</h2>
          <p>
            Pull a recent snapshot of your inbox or Docs in as a source. Connect
            Google in Settings first.
          </p>
        </div>
      </div>
      <div className="button-row">
        <button
          type="button"
          className={`secondary-button${busy === "gmail" ? " is-busy" : ""}`}
          disabled={busy !== null}
          onClick={() => importSource("gmail")}
        >
          {busy === "gmail" ? (
            <Spinner size={15} />
          ) : (
            <Mail size={15} aria-hidden="true" />
          )}
          {busy === "gmail" ? "Importing inbox…" : "Import recent inbox"}
        </button>
        <button
          type="button"
          className={`secondary-button${busy === "drive" ? " is-busy" : ""}`}
          disabled={busy !== null}
          onClick={() => importSource("drive")}
        >
          {busy === "drive" ? (
            <Spinner size={15} />
          ) : (
            <FileText size={15} aria-hidden="true" />
          )}
          {busy === "drive" ? "Importing Docs…" : "Import recent Docs"}
        </button>
      </div>
      {status && (
        <p className="inline-alert is-notice" role="status">
          {status}
        </p>
      )}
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
      const labels = labelsText
        .split(/\r?\n/)
        .map((label) => label.trim())
        .filter(Boolean);
      const draft = await postJson<Draft>("/api/drafts/suggest", {
        url: url.trim(),
        labels,
      });
      onCreated(draft);
      setUrl("");
      setLabelsText("");
    } catch (error) {
      onError(
        error instanceof Error ? error.message : "Could not create a draft.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="settings-card" onSubmit={suggestDraft}>
      <div className="settings-title">
        <Sparkles size={19} aria-hidden="true" />
        <div>
          <h2>Draft from a form link</h2>
          <p>
            Paste the form and Oron prepares answers from your memory and
            sources. Nothing is submitted.
          </p>
        </div>
      </div>
      <label htmlFor="draft-source-url">
        Form URL
        <input
          id="draft-source-url"
          type="url"
          required
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://luma.com/your-event"
        />
      </label>
      <label htmlFor="draft-labels">
        Field names <span className="optional">optional, one per line</span>
        <textarea
          id="draft-labels"
          rows={3}
          value={labelsText}
          onChange={(event) => setLabelsText(event.target.value)}
          placeholder={"Full name\nEmail\nWhat are you building?"}
        />
      </label>
      <div className="button-row">
        <button
          type="submit"
          className={`primary-button${busy ? " is-busy" : ""}`}
          disabled={busy || !url.trim()}
        >
          {busy ? <Spinner /> : <Sparkles size={15} aria-hidden="true" />}
          {busy ? "Creating draft…" : "Draft answers"}
        </button>
      </div>
    </form>
  );
}
