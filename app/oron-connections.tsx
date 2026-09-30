"use client";
import { Form } from "@/components/ui/form";
import { Collapsible, CollapsibleTrigger, CollapsiblePanel } from "@/components/ui/collapsible";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Spinner as CossSpinner } from "@/components/ui/spinner";
import { Alert, AlertDescription } from "@/components/ui/alert";

import { useState, type FormEvent } from "react";
import {
  ChevronRight,
  FileText,
  FilePenLine,
  Link2,
  LoaderCircle,
  Mail,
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
  return <CossSpinner style={{width: size, height: size}} aria-hidden="true" />;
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
  const [savedMessage, setSavedMessage] = useState("");

  async function saveCredentials() {
    if (saving || (!clientId.trim() && !clientSecret)) return;
    setSaving(true);
    setSavedMessage("");
    try {
      await postJson<{ ok: true }>("/api/settings", {
        ...(clientId.trim() ? { googleClientId: clientId.trim() } : {}),
        ...(clientSecret ? { googleClientSecret: clientSecret } : {}),
      });
      setClientId("");
      setClientSecret("");
      setSavedMessage(
        "Google credentials saved. Reconnect Google to use the updated settings.",
      );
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
    <Card render={<section />} className="settings-card connection-card" aria-labelledby="google-connection-title" onKeyDown={(event) => {
      // Credentials have their own save action inside the larger settings form.
      if (event.key === "Enter" && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        event.stopPropagation();
        if (!saving && (settings.googleConfigured ? clientId.trim() || clientSecret : clientId.trim() && clientSecret)) void saveCredentials();
      }
    }}>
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
        <Badge variant={settings.googleConnected ? "success" : "outline"}>
          {settings.googleConnected ? "Connected" : "Not connected"}
        </Badge>
      </div>

      {/* Credentials come first: the connect button cannot work without them,
          so it only becomes the primary action once they exist. */}
      {settings.googleConfigured ? (
        <>
          <div className="button-row">
            <Button variant="default" size="default"
              type="button"
              className={`primary-button${connecting ? " is-busy" : ""}`}
              onClick={connect}
              disabled={connecting}
            >
              {connecting ? <Spinner /> : <Link2 size={15} aria-hidden="true" />}
              {connecting
                ? "Opening Google…"
                : settings.googleConnected
                  ? "Reconnect Google"
                  : "Connect Google"}
            </Button>
          </div>
          <Collapsible className="disclosure google-credential-disclosure">
            <CollapsibleTrigger render={<Button variant="ghost" />}>
              <ChevronRight size={14} aria-hidden="true" />
              Change credentials
            </CollapsibleTrigger><CollapsiblePanel className="flex flex-col gap-4 pt-3">
            <p className="field-hint" id="google-credential-help">
              Leave either field blank to keep its current value.
            </p>
            <Field>
<FieldLabel htmlFor="google-client-id">OAuth client ID</FieldLabel>
<Input
                id="google-client-id"
                type="text"
                autoComplete="off"
                value={clientId}
                onChange={(event) => setClientId(event.target.value)}
                placeholder="000000000000-xxxxxxxx.apps.googleusercontent.com"
                aria-describedby="google-credential-help"
              />
            </Field>
            <Field>
<FieldLabel htmlFor="google-client-secret">OAuth client secret</FieldLabel>
<Input
                id="google-client-secret"
                type="password"
                autoComplete="new-password"
                value={clientSecret}
                onChange={(event) => setClientSecret(event.target.value)}
                aria-describedby="google-credential-help"
              />
            </Field>
            <div className="button-row">
              <Button variant="outline" size="default"
                type="button"
                className={`secondary-button${saving ? " is-busy" : ""}`}
                onClick={() => void saveCredentials()}
                disabled={saving || (!clientId.trim() && !clientSecret)}
              >
                {saving && <Spinner />}
                {saving ? "Saving credentials…" : "Save credential changes"}
              </Button>
            </div>
          </CollapsiblePanel></Collapsible>
        </>
      ) : (
        <>
          <Field>
<FieldLabel htmlFor="google-client-id">OAuth client ID</FieldLabel>
<Input
              id="google-client-id"
              type="text"
              autoComplete="off"
              value={clientId}
              onChange={(event) => setClientId(event.target.value)}
              placeholder="000000000000-xxxxxxxx.apps.googleusercontent.com"
            />
          </Field>
          <Field>
<FieldLabel htmlFor="google-client-secret">OAuth client secret</FieldLabel>
<Input
              id="google-client-secret"
              type="password"
              autoComplete="new-password"
              value={clientSecret}
              onChange={(event) => setClientSecret(event.target.value)}
            />
          </Field>
          <div className="button-row">
            <Button variant="outline" size="default"
              type="button"
              className={`secondary-button${saving ? " is-busy" : ""}`}
              onClick={() => void saveCredentials()}
              disabled={saving || !clientId.trim() || !clientSecret}
            >
              {saving && <Spinner />}
              {saving ? "Saving credentials…" : "Save Google credentials"}
            </Button>
          </div>
        </>
      )}

      {savedMessage && (
        <Alert variant="info" role="status"><AlertDescription>
          {savedMessage}
        </AlertDescription></Alert>
      )}

      <Collapsible className="disclosure">
        <CollapsibleTrigger render={<Button variant="ghost" />}>
          <ChevronRight size={14} aria-hidden="true" />
          Google setup instructions
        </CollapsibleTrigger><CollapsiblePanel className="flex flex-col gap-4 pt-3">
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
      </CollapsiblePanel></Collapsible>
    </Card>
  );
}

export function GoogleSources({
  onRefresh,
  onError,
  connected,
  onConnect,
}: {
  onRefresh: () => Promise<void>;
  onError: (message: string) => void;
  connected?: boolean;
  onConnect?: () => void;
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
    <Card render={<section />}
      className="settings-card source-import-card"
      aria-labelledby="google-sources-title"
      aria-busy={busy !== null}
    >
      <div className="settings-title">
        <Mail size={19} aria-hidden="true" />
        <div>
          <p className="section-kicker">Source desk</p>
          <h2 id="google-sources-title">Import from Google</h2>
          <p>
            {connected === false
              ? "Connect Google in Settings before importing inbox or Docs."
              : "Pull a recent snapshot of your inbox or Docs in as a source."}
          </p>
        </div>
      </div>
      {connected === false ? (
        <div className="button-row">
          <Button variant="default" size="default"
            type="button"
            className="primary-button"
            onClick={onConnect}
            disabled={!onConnect}
          >
            <Link2 size={15} aria-hidden="true" /> Connect Google in Settings
          </Button>
        </div>
      ) : (
        <div className="button-row">
          <Button variant="outline" size="default"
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
          </Button>
          <Button variant="outline" size="default"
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
          </Button>
        </div>
      )}
      {status && (
        <Alert variant="info" role="status"><AlertDescription>
          {status}
        </AlertDescription></Alert>
      )}
    </Card>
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
  const [status, setStatus] = useState("");

  async function suggestDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!url.trim() || busy) return;
    setBusy(true);
    setStatus("Preparing a review draft from this form…");
    try {
      const labels = labelsText
        .split(/\r?\n/)
        .map((label) => label.trim())
        .filter(Boolean);
      const draft = await postJson<Draft>("/api/drafts/suggest", {
        url: url.trim(),
        labels,
      });
      await onCreated(draft);
      setUrl("");
      setLabelsText("");
      setStatus("Draft ready for review. Nothing has been submitted.");
    } catch (error) {
      setStatus("");
      onError(
        error instanceof Error ? error.message : "Could not create a draft.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-5 gap-4"><Form
      className="draft-generator flex flex-col gap-4"
      onSubmit={suggestDraft}
      aria-labelledby="draft-generator-title"
      aria-busy={busy}
    >
      <div className="settings-title">
        <FilePenLine size={19} aria-hidden="true" />
        <div>
          <p className="section-kicker">Draft desk</p>
          <h2 id="draft-generator-title">Prepare a form draft</h2>
          <p>
            Paste a form link and Oron prepares answers from your memory and
            sources. Nothing is submitted.
          </p>
        </div>
      </div>
      <Field>
<FieldLabel htmlFor="draft-source-url">Form URL <span className="required-field">required</span></FieldLabel>
<Input
          id="draft-source-url"
          type="url"
          required
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://luma.com/your-event"
          aria-describedby="draft-url-hint"
        />
      </Field>
      <p className="field-hint" id="draft-url-hint">
        Use the full link to the form you want to prepare for.
      </p>
      <div className="draft-field-group">
        <Field>
<FieldLabel htmlFor="draft-labels">Field names <span className="optional">optional</span></FieldLabel>
<Textarea
            id="draft-labels"
            rows={3}
            value={labelsText}
            onChange={(event) => setLabelsText(event.target.value)}
            placeholder={"Full name\nEmail\nWhat are you building?"}
            aria-describedby="draft-fields-title"
          />
        </Field>
        <p className="field-hint" id="draft-fields-title">Add one field name per line to guide the draft.</p>
      </div>
      <div className="button-row">
        <Button variant="default" size="default"
          type="submit"
          className={`primary-button${busy ? " is-busy" : ""}`}
          disabled={busy || !url.trim()}
        >
          {busy ? <Spinner /> : <FilePenLine size={15} aria-hidden="true" />}
          {busy ? "Preparing review draft…" : "Prepare review draft"}
        </Button>
      </div>
      {status && (
        <Alert variant="info" role="status"><AlertDescription>
          {status}
        </AlertDescription></Alert>
      )}
    </Form></Card>
  );
}
