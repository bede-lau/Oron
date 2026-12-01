"use client";
import Link from "next/link";
import { SourceStatus } from "@/components/oron/source-status";
import { GoogleMark } from "@/components/oron/marks";
import { Form } from "@/components/ui/form";
import { Collapsible, CollapsibleTrigger, CollapsiblePanel } from "@/components/ui/collapsible";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import { Spinner as CossSpinner } from "@/components/ui/spinner";
import { Alert, AlertDescription } from "@/components/ui/alert";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import { googleConnectionView } from "@/lib/oron/google-connection";
import {
  ChevronRight,
  FileText,
  FilePenLine,
} from "lucide-react";

type GoogleSettings = {
  googleConnected?: boolean;
  googleTasksEnabled?: boolean;
  googleLiveStatus?: "connected" | "needs_attention" | "unverified" | "not_connected";
  googleLiveDetail?: string;
  googleConfigured?: boolean;
  googleClientId?: string;
  googleRedirectUri?: string;
};

type Draft = {
  id: string;
  title: string;
  url: string;
  fields: unknown;
  status: string;
  capability?: string;
  manualFallback?: string | null;
};

const subscribeToProtocol = () => () => {};
const isSecurePage = () => window.location.protocol === "https:";
const isSecurePageDuringSsr = () => false;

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
  const [clientId, setClientId] = useState(settings.googleClientId || "");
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

  async function connect(purpose?: "contacts-read" | "contacts-create" | "tasks") {
    setConnecting(true);
    try {
      const { url } = await postJson<{ url: string }>("/api/google/start", purpose ? {purpose} : {});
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

  const googleView = googleConnectionView(!!settings.googleConnected, settings.googleLiveStatus === "connected" || settings.googleLiveStatus === "needs_attention" ? { status: settings.googleLiveStatus, detail: settings.googleLiveDetail } : null);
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
        <GoogleMark />
        <div>
          <h2 id="google-connection-title">Google</h2>
          <p>{googleView.detail}</p>
        </div>
        <SourceStatus status={googleView.badge} label={googleView.status === "unverified" ? "Not verified" : undefined} />
      </div>

      <p className="field-hint"><Link href="/about/privacy" style={{ textDecoration: "underline" }}>How Oron uses Google data</Link></p>
      {settings.googleClientId && <p className="field-hint google-client-id-status">Configured OAuth client ID: <code>{settings.googleClientId}</code></p>}

      {/* Credentials come first: the connect button cannot work without them,
          so it only becomes the primary action once they exist. */}
      {settings.googleConfigured ? (
        <>
          <div className="button-row">
            <Button variant="default" size="default"
              type="button"
              className={`google-connect-button${connecting ? " is-busy" : ""}`}
              onClick={()=>void connect()}
              disabled={connecting}
            >
              {connecting ? <Spinner /> : <GoogleMark />}
              {connecting
                ? "Opening Google…"
                : settings.googleConnected
                  ? "Reconnect Google"
                  : "Connect Google"}
            </Button>
            {settings.googleConnected && <><Button type="button" variant="outline" disabled={connecting} onClick={()=>void connect("contacts-read")}>Authorize read-only contact search</Button><Button type="button" variant="outline" disabled={connecting} onClick={()=>void connect("contacts-create")}>Authorize Google Contacts creation</Button></>}
            {settings.googleConnected && !settings.googleTasksEnabled && <Button type="button" variant="outline" disabled={connecting} onClick={()=>void connect("tasks")}>Enable Google Tasks</Button>}
          </div>
          {settings.googleTasksEnabled && <p className="field-hint" role="status">Google Tasks permission enabled</p>}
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
            Gmail API, Google Drive API, and Google Calendar API.
          </li>
          <li>
            Add this exact authorized redirect URI to the OAuth client:{" "}
            {settings.googleRedirectUri ? <code>{settings.googleRedirectUri}</code> : <span>The deployment callback URI will appear here when configured.</span>}
          </li>
          <li>
            Save the OAuth client ID and secret above. Oron requests read-only
            Gmail, Drive, and Calendar access. Reconnect existing accounts to grant Calendar access.
          </li>
        </ol>
      </CollapsiblePanel></Collapsible>
    </Card>
  );
}

export function GoogleSources({
  connected,
  onConnect,
  onAddSource,
}: {
  connected?: boolean;
  onConnect?: () => void;
  onAddSource?: (provider: "gmail" | "drive" | "calendar") => void;
}) {
  return (
    <Card render={<section />}
      className="settings-card source-import-card"
      aria-labelledby="google-sources-title"
    >
      <div className="settings-title">
        <GoogleMark />
        <div>
          <p className="section-kicker">Source desk</p>
          <h2 id="google-sources-title">Import from Google</h2>
          <p>
            {connected === false
              ? "Connect Google in Settings before importing inbox or Docs."
              : "Choose the Gmail search, Drive folder or Calendar range you want Oron to read."}
          </p>
        </div>
      </div>
      {connected === false ? (
        <div className="button-row">
          <Button variant="outline" size="default"
            type="button"
            className="google-connect-button"
            onClick={onConnect}
            disabled={!onConnect}
          >
            <GoogleMark /> Connect Google in Settings
          </Button>
        </div>
      ) : (
        <div className="button-row">
          {(["gmail", "drive", "calendar"] as const).map((provider) => <Button key={provider} variant="outline" size="default"
            type="button"
            className="secondary-button"
            onClick={() => onAddSource?.(provider)}
          >
            <FileText size={15} aria-hidden="true" /> Add {provider === "gmail" ? "Gmail" : provider === "drive" ? "Drive" : "Calendar"} source
          </Button>)}
        </div>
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
  const securePage = useSyncExternalStore(subscribeToProtocol, isSecurePage, isSecurePageDuringSsr);
  const [url, setUrl] = useState("");
  const [labelsText, setLabelsText] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [inspection, setInspection] = useState<{ supported: boolean; capability: string; manualFallback: string | null; fields: string[] } | null>(null);

  async function inspectForm() {
    if (!url.trim() || busy) return;
    setBusy(true);
    setStatus("Checking what Oron can safely do with this form…");
    try {
      const response = await fetch(`/api/forms/inspect?url=${encodeURIComponent(url.trim())}`);
      const result = await response.json() as { error?: string; supported: boolean; capability: string; manualFallback: string | null; fields: string[] };
      if (!response.ok) throw new Error(result.error || "Form capability could not be checked.");
      setInspection(result);
      setStatus(result.supported ? "Supported internal receipt test. Review fields and approve before the one-use test." : result.manualFallback || "Manual handoff only. Oron will not submit this form.");
    } catch (error) {
      setInspection(null);
      setStatus("");
      onError(error instanceof Error ? error.message : "Form capability could not be checked.");
    } finally {
      setBusy(false);
    }
  }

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
      <div className="draft-generator-actions">
        {securePage ? <Button variant="outline" size="default" type="button" className="secondary-button" onClick={() => {
          setUrl(`${window.location.origin}/api/forms/pilot`);
          setLabelsText("Name\nEmail\nMessage");
          setInspection(null);
          setStatus("Oron’s internal test form uses Name, Email and Message and returns a receipt after approved submission.");
        }}>
          Try form pilot
        </Button> : <p className="field-hint form-pilot-deployment-hint" role="status">The internal test pilot is available on the deployed HTTPS site.</p>}
        <Button variant="outline" size="default" type="button" className="secondary-button" onClick={() => void inspectForm()} disabled={busy || !url.trim()}>
          {busy ? <Spinner /> : <FileText size={15} aria-hidden="true" />} Check capability
        </Button>
      </div>
      {inspection && <p className={`form-capability-note${inspection.supported ? " is-supported" : " is-manual"}`} role="status">{inspection.supported ? "Internal receipt pilot available after review and approval." : inspection.manualFallback || "Manual handoff only."}</p>}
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
