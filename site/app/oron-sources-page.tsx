"use client";
import { Form } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import { Archive, Check, Link2, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { FormEvent, lazy, Suspense, useState } from "react";
import { GoogleSources } from "./oron-connections";
import VaultSync from "./oron-vault-sync";
import { PageIllustration, useConfirm } from "./oron-ui";
import { SourceStatus } from "@/components/oron/source-status";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { IconStack } from "@/components/reui/icon-stack";
import { type StateUpdater, type Navigate, type Source, type State, request, formatTime, shortUrl, sourceIcon, Spinner, Empty } from "./oron-shared";

const SourceBrowser = lazy(() => import("./oron-source-browser"));

export default function Sources({
  state,
  onState,
  onError,
  onNotice,
  onNavigate,
}: {
  state: State;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
  onNavigate: Navigate;
}) {
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<"github" | "notion" | "note" | "gmail" | "drive" | "calendar">("note");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [repo, setRepo] = useState("");
  const [token, setToken] = useState("");
  const [gmailQuery, setGmailQuery] = useState("in:inbox");
  const [gmailLabels, setGmailLabels] = useState("");
  const [gmailDays, setGmailDays] = useState("30");
  const [driveFolderId, setDriveFolderId] = useState("");
  const [calendarId, setCalendarId] = useState("primary");
  const [calendarDays, setCalendarDays] = useState("14");
  const [githubIssues, setGithubIssues] = useState(true);
  const [githubPulls, setGithubPulls] = useState(false);
  const [githubReleases, setGithubReleases] = useState(true);
  const [githubCodeQuery, setGithubCodeQuery] = useState("");
  const [githubPaths, setGithubPaths] = useState("");
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncProgress, setSyncProgress] = useState("");

  const add = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const selection = provider === "gmail" ? {
        query: gmailQuery.trim(),
        labelIds: gmailLabels.split(",").map((value) => value.trim()).filter(Boolean),
        lookbackDays: Math.min(3650, Math.max(1, Number(gmailDays) || 30)),
        limit: 100,
      } : provider === "drive" ? {
        folderId: driveFolderId.trim(),
        mimeTypes: ["application/vnd.google-apps.document", "text/plain", "text/markdown", "text/csv", "application/json"],
        limit: 100,
      } : provider === "calendar" ? {
        calendarId: calendarId.trim() || "primary",
        upcomingDays: Math.min(365, Math.max(1, Number(calendarDays) || 14)),
        limit: 100,
      } : provider === "github" ? {
        includeIssues: githubIssues,
        includePulls: githubPulls,
        includeReleases: githubReleases,
        codeQuery: githubCodeQuery.trim(),
        paths: githubPaths.split(",").map((value) => value.trim()).filter(Boolean),
        limit: 100,
      } : undefined;
      const source = await request<Source>("/api/sources", {
        method: "POST",
        body: JSON.stringify({ provider, title, content, repo, token, ...(selection ? { selection } : {}) }),
      });
      onState((current) => ({ ...current, sources: [source, ...current.sources.filter((item) => item.id !== source.id)] }));
      setOpen(false);
      setTitle("");
      setContent("");
      setRepo("");
      setToken("");
      onNotice("Source added.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Source could not be added.");
    } finally {
      setSaving(false);
    }
  };
  const sync = async (id: string) => {
    setBusy(id);
    try {
      const result = await request<Source>(`/api/sources/${id}/sync`, {
        method: "POST",
      });
      onState((current) => ({
        ...current,
        sources: current.sources.map((source) =>
          source.id === id ? result : source,
        ),
      }));
      onNotice("Source synced.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Source could not sync.");
      const refreshed = await request<State>("/api/state").catch(() => null);
      if (refreshed) onState((current) => ({ ...current, sources: refreshed.sources }));
    } finally {
      setBusy(null);
    }
  };
  const syncAll = async () => {
    if (syncingAll) return;
    setSyncingAll(true);
    try {
      let cursor: string | undefined;
      let total = 0;
      let attempted = 0;
      let synced = 0;
      let failed = 0;
      do {
        const result = await request<{ total: number; attempted: number; synced: number; failed: number; hasMore: boolean; nextCursor: string | null }>("/api/sources/sync-all", { method: "POST", body: JSON.stringify(cursor ? { cursor } : {}) });
        total = result.total;
        attempted += result.attempted;
        synced += result.synced;
        failed += result.failed;
        setSyncProgress(`${attempted} of ${total}`);
        cursor = result.hasMore ? result.nextCursor || undefined : undefined;
      } while (cursor);
      const refreshed = await request<State>("/api/state");
      onState((current) => ({ ...current, sources: refreshed.sources, settings: refreshed.settings }));
      const parts = [`Updated ${synced} of ${total} sources`];
      if (failed) parts.push(`${failed} need attention`);
      onNotice(parts.join(" · "));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Sources could not be refreshed.");
    } finally {
      setSyncingAll(false);
      setSyncProgress("");
    }
  };
  const remove = async (id: string) => {
    if (
      !(await confirm("Remove this source and its saved captures from Oron? Connector credentials remain in Settings."))
    )
      return;
    try {
      await request(`/api/sources/${id}`, { method: "DELETE" });
      onState((current) => ({
        ...current,
        sources: current.sources.filter((source) => source.id !== id),
      }));
      onNotice("Source removed.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Source could not be removed.");
    }
  };
  const googleLiveBlocked = state.settings.googleLiveStatus === "needs_attention";
  const googleImportReady = !!state.settings.googleConnected && !googleLiveBlocked;
  return (
    <section className="page sources-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Grounding and context</p>
          <h1>Sources</h1>
          <p>
            Only connected sources are used when you ask Oron to draw on your
            history.
          </p>
        </div>
        {state.sources.length > 0 && !open && <Button variant="default" size="default" className="primary-button" onClick={() => setOpen(true)}>
          <Plus size={16} aria-hidden="true" /> Add source
        </Button>}
      <PageIllustration page="sources" /></header>
      <div className="source-status-strip"><Badge variant="outline" className="source-stat"><Archive size={13} aria-hidden="true" />{state.sources.length} connected</Badge><Badge variant="outline" className="source-stat"><Check size={13} aria-hidden="true" />{state.sources.filter((source) => source.status === "ready" || source.status === "stale").length} available to use</Badge>{state.sources.some((source) => source.status === "stale") && <Badge variant="outline" className="source-stat">{state.sources.filter((source) => source.status === "stale").length} saved copies need refresh</Badge>}<span>One shared knowledge library for chat and briefs</span></div>
      {open && (
        <Card className="p-5 gap-4"><Form className="source-form flex flex-col gap-4" onSubmit={add}>
          <div className="form-head">
            <h2>Add a source</h2>
            <Button variant="ghost" size="icon"
              type="button"
              className="icon-button"
              onClick={() => setOpen(false)}
              aria-label="Close"
            >
              <X size={17} aria-hidden="true" />
            </Button>
          </div>
          <div className="provider-pills" role="group" aria-label="Source type">
            {(["note", "gmail", "drive", "calendar", "github", "notion"] as const).map((choice) => (
              <Button variant="ghost" size="default"
                type="button"
                key={choice}
                aria-pressed={provider === choice}
                className={provider === choice ? "selected" : ""}
                onClick={() => setProvider(choice)}
              >
                {choice === "note"
                  ? "Notebook"
                  : choice === "gmail"
                    ? "Gmail"
                    : choice === "drive"
                    ? "Drive"
                    : choice === "calendar"
                      ? "Calendar"
                  : choice === "github"
                    ? "GitHub"
                    : "Notion"}
              </Button>
            ))}
          </div>
          {provider === "note" ? (
            <>
              <Field>
<FieldLabel>Title</FieldLabel>
<Input
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="Notebook title"
                  required
                  autoFocus
                />
              </Field>
              <Field>
<FieldLabel>Notes</FieldLabel>
<Textarea
                  value={content}
                  onChange={(event) => setContent(event.target.value)}
                  rows={5}
                  placeholder="Paste notes, links, or context…"
                  required
                />
              </Field>
            </>
          ) : provider === "gmail" ? (
            <div className="source-selection-fields">
              <Field>
                <FieldLabel htmlFor="source-gmail-query">Gmail search</FieldLabel>
                <Input id="source-gmail-query" value={gmailQuery} onChange={(event) => setGmailQuery(event.target.value)} placeholder="in:inbox" autoFocus />
                <small className="field-hint">Use Gmail search operators to narrow the messages Oron imports.</small>
              </Field>
              <Field>
                <FieldLabel htmlFor="source-gmail-labels">Label IDs <span className="optional">optional, comma-separated</span></FieldLabel>
                <Input id="source-gmail-labels" value={gmailLabels} onChange={(event) => setGmailLabels(event.target.value)} placeholder="Label_123, Label_456" />
              </Field>
              <Field>
                <FieldLabel htmlFor="source-gmail-days">Look back days</FieldLabel>
                <Input id="source-gmail-days" type="number" inputMode="numeric" min={1} max={3650} value={gmailDays} onChange={(event) => setGmailDays(event.target.value)} />
              </Field>
              {!googleImportReady && <div className="source-access-note"><p>{googleLiveBlocked ? "Live Google access failed. Reconnect Google before importing Gmail." : "Connect or reconnect Google before importing Gmail."}</p><Button type="button" variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("settings", "settings-connections")}>Open Google settings</Button></div>}
            </div>
          ) : provider === "drive" ? (
            <div className="source-selection-fields">
              <Field>
                <FieldLabel htmlFor="source-drive-folder">Drive folder ID <span className="optional">optional, leave blank for recent files</span></FieldLabel>
                <Input id="source-drive-folder" value={driveFolderId} onChange={(event) => setDriveFolderId(event.target.value)} placeholder="Folder ID from its Drive URL" autoFocus />
                <small className="field-hint">Google Docs, text, Markdown, CSV and JSON files are included.</small>
              </Field>
              {!googleImportReady && <div className="source-access-note"><p>{googleLiveBlocked ? "Live Google access failed. Reconnect Google before importing Drive files." : "Connect or reconnect Google before importing Drive files."}</p><Button type="button" variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("settings", "settings-connections")}>Open Google settings</Button></div>}
            </div>
          ) : provider === "calendar" ? (
            <div className="source-selection-fields">
              <Field>
                <FieldLabel htmlFor="source-calendar-id">Calendar ID</FieldLabel>
                <Input id="source-calendar-id" value={calendarId} onChange={(event) => setCalendarId(event.target.value)} placeholder="primary" autoFocus />
              </Field>
              <Field>
                <FieldLabel htmlFor="source-calendar-days">Upcoming days</FieldLabel>
                <Input id="source-calendar-days" type="number" inputMode="numeric" min={1} max={365} value={calendarDays} onChange={(event) => setCalendarDays(event.target.value)} />
              </Field>
              <p className="field-hint">Calendar access is read-only. Existing Google connections must reconnect to grant Calendar access.</p>
              {!googleImportReady && <div className="source-access-note"><p>{googleLiveBlocked ? "Live Google access failed. Reconnect Google before importing Calendar." : "Connect or reconnect Google before importing Calendar events."}</p><Button type="button" variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("settings", "settings-connections")}>Open Google settings</Button></div>}
            </div>
          ) : (
            <>
              <Field>
<FieldLabel htmlFor="source-repo">{provider === "github" ? "Repository" : "Page link"}</FieldLabel>
<Input
                  id="source-repo"
                  value={repo}
                  required
                  onChange={(event) => setRepo(event.target.value)}
                  placeholder={
                    provider === "github"
                      ? "owner/repository"
                      : "Notion page URL or page ID"
                  }
                  autoFocus
                />
              </Field>
              {provider === "github" && <div className="source-selection-fields">
                <fieldset className="source-option-group">
                  <legend>Include from this repository</legend>
                  <label><Checkbox checked={githubIssues} onCheckedChange={(checked) => setGithubIssues(checked === true)} /> Issues</label>
                  <label><Checkbox checked={githubPulls} onCheckedChange={(checked) => setGithubPulls(checked === true)} /> Pull requests</label>
                  <label><Checkbox checked={githubReleases} onCheckedChange={(checked) => setGithubReleases(checked === true)} /> Releases</label>
                </fieldset>
                <Field>
                  <FieldLabel htmlFor="source-github-query">Code search <span className="optional">optional</span></FieldLabel>
                  <Input id="source-github-query" value={githubCodeQuery} onChange={(event) => setGithubCodeQuery(event.target.value)} placeholder="Search terms" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="source-github-paths">Files to include <span className="optional">optional, comma-separated</span></FieldLabel>
                  <Input id="source-github-paths" value={githubPaths} onChange={(event) => setGithubPaths(event.target.value)} placeholder="README.md, docs/guide.md" />
                  <small className="field-hint">Select text files in the repository. Folders and binary files are skipped.</small>
                </Field>
              </div>}
              {provider === "notion" && <p className="field-hint">Oron reads this page and its nested pages where access permits. Share the page with your Notion integration first.</p>}
              {(provider === "github" || provider === "notion") && <Field>
<FieldLabel htmlFor="source-token">Access token <span className="optional">optional</span></FieldLabel>
<Input
                  id="source-token"
                  type="password"
                  value={token}
                  onChange={(event) => setToken(event.target.value)}
                  placeholder="Only used to connect this source"
                  autoComplete="off"
                />
              </Field>}
            </>
          )}
          <Button variant="default" size="default"
            className={`primary-button${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || (provider === "note" ? !title.trim() || !content.trim() : provider === "github" || provider === "notion" ? !repo.trim() : provider === "gmail" ? !gmailQuery.trim() || !googleImportReady : !googleImportReady)}
          >
            {saving && <Spinner />} Add source
          </Button>
        </Form></Card>
      )}
      <div className="sources-workbench">
      <aside className="sources-connect">
{state.sources.length > 0 && <div className="source-browser"><h2>Browse your library</h2><Suspense fallback={<p className="text-xs text-muted-foreground" role="status">Loading source browser…</p>}><SourceBrowser sources={state.sources} /></Suspense></div>}
      <GoogleSources
        connected={googleImportReady}
        onAddSource={(nextProvider) => { setProvider(nextProvider); setOpen(true); }}
        onConnect={() => onNavigate("settings", "settings-connections")}
      />
      <VaultSync />
      </aside>
      <div className="sources-registry">
      <div className="section-head">
        <div>
          <h2>Connected sources</h2>
          <p>
            {state.sources.length} source{state.sources.length === 1 ? "" : "s"}{" "}
            available to chat and briefs.
          </p>
        </div>
        {state.sources.some((source) => source.provider !== "note") && <Button variant="outline" size="default" className={`secondary-button${syncingAll ? " is-busy" : ""}`} onClick={() => void syncAll()} disabled={syncingAll || busy !== null}>
          {syncingAll ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} {syncingAll ? `Syncing ${syncProgress || "library"}…` : "Sync all"}
        </Button>}
      </div>
      <div className="source-list">
        {state.sources.length === 0 && !open ? (
          <Empty
            icon={Archive}
            title="Give your conversations more context"
            text="Start with a note, a GitHub repository, or a Notion page. You choose which sources Oron uses in each chat."
            action={
              <Button variant="default" size="default" className="primary-button" onClick={() => setOpen(true)}>
                <Plus size={16} aria-hidden="true" /> Add source
              </Button>
            }
          />
        ) : (
          state.sources.map((source) => {
            const Icon = sourceIcon(source.provider);
            return (
              <article className="source-row" key={source.id} id={`source-${source.id}`} tabIndex={-1}>
                <IconStack className="h-12 w-11 shrink-0" aria-hidden="true"><Icon className="size-3" /></IconStack>
                <div className="source-detail">
                  <div>
                    <h2>{source.title}</h2>
                    <SourceStatus status={busy === source.id ? "syncing" : source.accessStatus === "revoked" ? "needs_auth" : source.status} label={source.accessStatus === "revoked" ? "Access revoked" : undefined} />
                  </div>
                  {source.url && (
                    <a
                      href={source.url}
                      target="_blank"
                      rel="noreferrer"
                      title={source.url}
                    >
                      <Link2 size={13} aria-hidden="true" />
                      <span>{shortUrl(source.url)}</span>
                    </a>
                  )}
                  <small>
                    {source.syncedAt || source.updatedAt
                      ? `Synced ${formatTime(source.syncedAt || source.updatedAt!)}`
                      : "Not synced yet"}
                  </small>
                  {(source.coverage || source.documentCount !== undefined || source.partial) && <small className="source-coverage">{source.documentCount !== undefined ? `${source.documentCount} saved items${source.coverage ? " · " : ""}` : ""}{source.coverage || ""}{source.partial ? " · Partial coverage" : ""}</small>}
                  {source.provider === "gmail" && <small className="source-coverage">Chat can search older and archived Gmail on demand. Selected-source mode uses this saved capture only.</small>}
                  {source.syncError && <small className="source-warning">{source.status === "stale" ? "Saved copy kept. " : ""}Latest refresh failed: {source.syncError}</small>}
                </div>
                <div className="row-actions">
                  <Button variant="outline" size="default"
                    className={`secondary-button${busy === source.id ? " is-busy" : ""}`}
                    onClick={() => void sync(source.id)}
                    disabled={busy === source.id || syncingAll}
                  >
                    {busy === source.id ? (
                      <Spinner size={15} />
                    ) : (
                      <RefreshCw size={15} aria-hidden="true" />
                    )}{" "}
                    Sync
                  </Button>
                  <Button variant="destructive-outline" size="icon"
                    className="icon-button destructive"
                    onClick={() => void remove(source.id)}
                    aria-label={`Remove ${source.title}`}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </Button>
                </div>
              </article>
            );
          })
        )}
      </div>
      </div>
      </div>
    </section>
  );
}
