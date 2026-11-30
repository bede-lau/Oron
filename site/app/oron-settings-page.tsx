"use client";
import Link from 'next/link';
import { Form } from "@/components/ui/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldLabel } from "@/components/ui/field";
import { Card } from "@/components/ui/card";
import OronModelMetrics from "./oron-model-metrics";
import OronHealth from "./oron-health";
import WellbeingJournal from "./oron-wellbeing-journal";
import SpendingLedgerPanel from "./oron-spending-ledger";
import StudentAccess from "./oron-student-access";
import HealthKitReview from "./oron-healthkit-review";
import OronCapabilities from "./oron-capabilities";
import OronInboxPanel from "./oron-inbox-panel";
import { ArrowDownToLine, Bell, Cpu, KeyRound, Link2, MessageCircle, Monitor, Moon, Palette, RefreshCw, ShieldCheck, Sun } from "lucide-react";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { BankSandbox } from "./oron-bank-sandbox";
import { GoogleConnection } from "./oron-connections";
import { PageIllustration } from "./oron-ui";
import { SourceStatus } from "@/components/oron/source-status";
import { RadioGroup, Radio } from "@/components/ui/radio-group";
import { type Theme, type AccentSet, type StateUpdater, type Navigate, type IntegrationCheck, type State, request, formatTime, StatusDot, Spinner } from "./oron-shared";


function ThemeChoice({
  theme,
  onTheme,
}: {
  theme: Theme;
  onTheme: (next: Theme) => void;
}) {
  const options: { id: Theme; label: string; icon: typeof Sun }[] = [
    { id: "system", label: "System", icon: Monitor },
    { id: "light", label: "Light", icon: Sun },
    { id: "dark", label: "Dark", icon: Moon },
  ];
  return (
    <div className="theme-choice" role="group" aria-label="Colour theme">
      {options.map(({ id, label, icon: Icon }) => (
        <Button variant="outline" size="default"
          type="button"
          key={id}
          aria-pressed={theme === id}
          className={theme === id ? "bg-accent" : ""}
          onClick={() => onTheme(id)}
        >
          <Icon size={14} aria-hidden="true" /> {label}
        </Button>
      ))}
    </div>
  );
}

function AccentChoice({
  accent,
  onAccent,
}: {
  accent: AccentSet;
  onAccent: (next: AccentSet) => void;
}) {
  const options: { id: AccentSet; label: string; detail: string }[] = [
    { id: "aurora", label: "Aurora", detail: "Violet · rose" },
    { id: "tide", label: "Tide", detail: "Teal · blue" },
    { id: "citrus", label: "Citrus", detail: "Amber · coral" },
    { id: "slate", label: "Slate", detail: "Mist · ink" },
  ];
  return (
    <RadioGroup className="palette-options" aria-label="Gradient colour set" value={accent} onValueChange={value => onAccent(value as AccentSet)}>{options.map(({id,label,detail}) => <label key={id} className="palette-option" data-palette={id}><Radio value={id} aria-label={label + " gradient colour set"} /><span className="accent-swatch" aria-hidden="true" /><strong>{label}</strong><small>{detail}</small></label>)}</RadioGroup>
  );
}

export default function Settings({
  state,
  active = true,
  onState,
  onError,
  onNotice,
  theme,
  onTheme,
  accent,
  onAccent,
  onNavigate,
}: {
  state: State;
  active?: boolean;
  onState: StateUpdater;
  onError: (e: string) => void;
  onNotice: (s: string) => void;
  theme: Theme;
  onTheme: (next: Theme) => void;
  accent: AccentSet;
  onAccent: (next: AccentSet) => void;
  onNavigate: Navigate;
}) {
  const [journalOpen, setJournalOpen] = useState(false);
  const [telegramToken, setTelegramToken] = useState("");
  const [githubToken, setGithubToken] = useState("");
  const [notionToken, setNotionToken] = useState("");
  const [link, setLink] = useState<{
    code: string;
    username?: string;
    expiresAt: number;
  } | null>(null);
  const [linkExpired, setLinkExpired] = useState(false);
  const telegramInFlight = useRef(false);
  const mounted = useRef(true);
  const [saving, setSaving] = useState(false);
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [checkingIntegrations, setCheckingIntegrations] = useState(false);
  const [integrationHealth, setIntegrationHealth] = useState<{ checkedAt: string; integrations: IntegrationCheck[] } | null>(null);
  const briefConfigured = state.brief?.enabled === true && state.brief.triggerReady === true && state.brief.deliveryReady === true;
  const dirty = !!telegramToken || !!githubToken || !!notionToken;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await request<{ ok: true }>("/api/settings", {
        method: "POST",
        body: JSON.stringify({
          telegramToken: telegramToken || undefined,
          githubToken: githubToken || undefined,
          notionToken: notionToken || undefined,
        }),
      });
      const refreshed = await request<State>("/api/state");
      onState((current) => ({ ...current, settings: refreshed.settings, status: refreshed.status }));
      setTelegramToken("");
      setGithubToken("");
      setNotionToken("");
      onNotice("Settings updated.");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Settings could not be saved.");
    } finally {
      setSaving(false);
    }
  };
  const saveCapabilities = useCallback(async (patch: Record<string, unknown>) => {
    await request<{ ok: true }>("/api/settings", { method: "POST", body: JSON.stringify(patch) });
    const refreshed = await request<State>("/api/state");
    onState((current) => ({ ...current, settings: refreshed.settings, status: refreshed.status }));
  }, [onState]);
  const linkTelegram = async () => {
    if (telegramInFlight.current) return;
    telegramInFlight.current = true;
    setTelegramBusy(true);
    try {
      const nextLink = await request<NonNullable<typeof link>>("/api/telegram/link", { method: "POST" });
      if (!mounted.current) return;
      setLinkExpired(false);
      setLink(nextLink);
    } catch (e) {
      if (mounted.current) onError(e instanceof Error ? e.message : "Telegram could not be linked.");
    } finally {
      telegramInFlight.current = false;
      if (mounted.current) setTelegramBusy(false);
    }
  };
  const enableInstantTelegram = async () => {
    if (telegramInFlight.current || !state.settings.hasTelegramToken) return;
    telegramInFlight.current = true;
    setTelegramBusy(true);
    try {
      const status = await request<{ active: boolean }>("/api/telegram/webhook-register", { method: "POST", body: "{}" });
      if (!status.active) throw new Error("Telegram did not confirm the instant-reply relay.");
      const refreshed = await request<State>("/api/state");
      if (!mounted.current) return;
      onState((current) => ({ ...current, settings: refreshed.settings, status: refreshed.status }));
      onNotice("Instant Telegram replies are enabled.");
    } catch (e) {
      if (mounted.current) onError(e instanceof Error ? e.message : "Instant Telegram replies could not be enabled.");
    } finally {
      telegramInFlight.current = false;
      if (mounted.current) setTelegramBusy(false);
    }
  };
  const poll = useCallback(async (automatic = false, signal?: AbortSignal) => {
    if (telegramInFlight.current || signal?.aborted || !mounted.current) return false;
    telegramInFlight.current = true;
    setTelegramBusy(true);
    try {
      const result = await request<{ processed: number }>(
        "/api/telegram/poll",
        { method: "POST", signal },
      );
      const refreshed = await request<State>("/api/state", { signal });
      if (!mounted.current || signal?.aborted) return false;
      onState((current) => ({ ...current, settings: refreshed.settings, status: refreshed.status }));
      if (refreshed.settings.telegramLinked) setLink(null);
      if (!automatic || refreshed.settings.telegramLinked) onNotice(
        refreshed.settings.telegramLinked
          ? "Telegram is linked."
          : result.processed
            ? "Telegram updated, but the link is still waiting."
            : "No new Telegram link found yet.",
      );
      return true;
    } catch (e) {
      if (!automatic && mounted.current && !signal?.aborted) onError(e instanceof Error ? e.message : "Unable to check Telegram.");
      return false;
    } finally {
      telegramInFlight.current = false;
      if (mounted.current) setTelegramBusy(false);
    }
  }, [onState, onNotice, onError]);
  useEffect(() => {
    if (!link || state.settings.telegramLinked) return;
    let disposed = false;
    let checking = false;
    let timer: number | undefined;
    const controller = new AbortController();
    const clearCheck = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
    };
    const expiryTimer = window.setTimeout(() => {
      clearCheck();
      controller.abort();
      setLinkExpired(true);
    }, Math.max(0, link.expiresAt - Date.now()));
    const canCheck = () => !disposed && Date.now() < link.expiresAt &&
      document.visibilityState === "visible" && state.settings.hasTelegramToken &&
      state.settings.telegramMode === "private-polling";
    const checkLink = async () => {
      timer = undefined;
      if (!canCheck() || checking) return;
      checking = true;
      const ok = await poll(true, controller.signal);
      checking = false;
      if (canCheck()) timer = window.setTimeout(() => void checkLink(), Math.min(ok ? 5_000 : 30_000, link.expiresAt - Date.now()));
    };
    const onVisibilityChange = () => {
      clearCheck();
      if (Date.now() >= link.expiresAt) {
        controller.abort();
        setLinkExpired(true);
        return;
      }
      if (canCheck()) void checkLink();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    if (canCheck()) void checkLink();
    return () => {
      disposed = true;
      clearCheck();
      window.clearTimeout(expiryTimer);
      controller.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [link, state.settings.telegramLinked, state.settings.hasTelegramToken, state.settings.telegramMode, poll]);
  const checkConnections = async () => {
    if (checkingIntegrations) return;
    setCheckingIntegrations(true);
    try {
      setIntegrationHealth(await request("/api/integrations/check?verifyGoogleRefresh=1", { method: "POST", body: "{}" }));
      const refreshed = await request<State>("/api/state");
      onState((current) => ({ ...current, sources: refreshed.sources, settings: refreshed.settings }));
    } catch (e) {
      onError(e instanceof Error ? e.message : "Connections could not be checked.");
    } finally {
      setCheckingIntegrations(false);
    }
  };
  const download = async () => {
    setExporting(true);
    try {
      const response = await fetch("/api/export");
      if (!response.ok) throw new Error("Export could not be created.");
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = "oron-export.md";
      anchor.click();
      URL.revokeObjectURL(href);
    } catch (e) {
      onError(e instanceof Error ? e.message : "Export could not be created.");
    } finally {
      setExporting(false);
    }
  };
  return (
    <section className="page settings-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">Control and connections</p>
          <h1>Settings</h1>
          <p>Connections and tokens stay server-side and can be changed here.</p>
        </div>
        <Button variant="outline" size="default" className="secondary-button" onClick={() => void download()} disabled={exporting}>
          {exporting ? <Spinner /> : <ArrowDownToLine size={16} aria-hidden="true" />} {exporting ? "Exporting…" : "Export data"}
        </Button>
      <PageIllustration page="settings" /></header>
      <div className="settings-workbench">
      <div className="settings-jump" role="group" aria-label="Settings sections">
        {["Appearance", "Delivery", "Connections", "Automation", "Models"].map((label) => <Button variant="ghost" size="default" key={label} type="button" onClick={() => {
          const heading = document.getElementById(`settings-${label.toLowerCase()}`);
          heading?.scrollIntoView({ block: "start", behavior: "instant" });
          heading?.focus({ preventScroll: true });
        }}>{label}</Button>)}
      </div>
      <Form onSubmit={save} className="settings-form">
        <div className="settings-group settings-appearance-group">
          <h2 id="settings-appearance" tabIndex={-1}>Appearance</h2>
          <Card render={<section />} className="settings-card">
            <div className="settings-title">
              <Palette size={19} aria-hidden="true" />
              <div>
                <h2>Theme</h2>
                <p>
                  System follows your device. Your choice is remembered on this
                  browser only.
                </p>
              </div>
            </div>
            <ThemeChoice theme={theme} onTheme={onTheme} />
          </Card>
          <Card render={<section />} className="settings-card accent-card">
            <div className="settings-title">
              <Palette size={19} aria-hidden="true" />
              <div>
                <h2>Gradient colour set</h2>
                <p>Choose a quiet gradient for the Oron mark and interface accents.</p>
              </div>
            </div>
            <AccentChoice accent={accent} onAccent={onAccent} />
          </Card>
        </div>

        <div className="settings-group settings-delivery-group">
          <h2 id="settings-delivery" tabIndex={-1}>Delivery</h2>
          <Card render={<section />} className="settings-card">
            <div className="settings-title">
              <Bell size={19} aria-hidden="true" />
              <div>
                <h2>Morning brief</h2>
                <p>
                  {briefConfigured ? `Delivery is configured for ${state.brief?.briefTime || state.settings.briefTime} (${state.brief?.timeZone || state.settings.timeZone || "Europe/London"}).` : state.brief?.enabled ? "Schedule is saved, but scheduler or Telegram delivery setup is incomplete." : "The brief is currently on demand. Configure its time, time zone and delivery state."}
                </p>
              </div>
            </div>
            <Button type="button" variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("brief")}>Manage brief delivery</Button>
          </Card>
          <Card render={<section />} className="settings-card">
            <div className="settings-title">
              <MessageCircle size={19} aria-hidden="true" />
              <div>
                <h2>Telegram</h2>
                <p>
                  {state.settings.telegramLinked
                    ? `Linked${state.settings.telegramUsername ? ` as ${state.settings.telegramUsername}` : ""}`
                    : "Reach Oron from your phone by linking a bot."}
                </p>
              </div>
              <StatusDot
                active={state.settings.telegramLinked}
                label={state.settings.telegramLinked ? "Linked" : "Not linked"}
              />
            </div>
            {state.settings.telegramMode === "webhook" ? <p className="field-hint">Instant relay registered. Replies work while Oron is closed.</p> : state.settings.hasTelegramToken && <p className="field-hint">{state.settings.telegramRelayConfigured ? "Enable instant replies to keep Telegram responsive when Oron is closed." : "Checks messages while this app is open. Closed-app replies use scheduled updates."}</p>}
            {!state.settings.telegramLinked && (
              <div className="telegram-link">
                {link && !linkExpired ? (
                  <>
                    <p>
                      Open Telegram before the link expires{" "}
                      {formatTime(link.expiresAt)}. If the link does not open,
                      send <strong>/start {link.code}</strong> to{" "}
                      {link.username
                        ? `@${link.username.replace(/^@/, "")}`
                        : "your Oron bot"}
                      .
                    </p>
                    {link.username ? (
                      <a
                        className="secondary-button"
                        href={`https://t.me/${encodeURIComponent(link.username.replace(/^@/, ""))}?start=${encodeURIComponent(link.code)}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Link2 size={15} aria-hidden="true" /> Open Telegram
                      </a>
                    ) : (
                      <code>/start {link.code}</code>
                    )}
                    <Button variant="outline" size="default"
                      type="button"
                      className="secondary-button"
                      onClick={() => void poll()}
                      disabled={telegramBusy}
                    >
                      {telegramBusy ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />} Check link
                    </Button>
                    {state.settings.hasTelegramToken && state.settings.telegramMode === "private-polling" && <p className="field-hint" role="status">Waiting for Telegram. Oron checks automatically while this app is visible.</p>}
                  </>
                ) : (
                  <>
                  {linkExpired && <p role="status">This link expired. Get a new link, then press Start in Telegram.</p>}
                  <Button variant="outline" size="default"
                    type="button"
                    className="secondary-button"
                    onClick={() => void linkTelegram()}
                    disabled={telegramBusy || !state.settings.hasTelegramToken}
                  >
                    <Link2 size={15} aria-hidden="true" /> {linkExpired ? "Get new link" : "Get link code"}
                  </Button>
                  </>
              )}
              {!state.settings.hasTelegramToken && <p>Save your bot token below to create a link code.</p>}
              </div>
            )}
            <Field>
<FieldLabel>Bot token{" "}
              <span className="optional">
                {state.settings.hasTelegramToken
                  ? "configured — leave blank to keep"
                  : "required to enable"}
              </span></FieldLabel>
<Input
                type="password"
                value={telegramToken}
                onChange={(event) => setTelegramToken(event.target.value)}
                placeholder="Telegram bot token"
                autoComplete="new-password"
              />
            </Field>
            {state.settings.hasTelegramToken && state.settings.telegramRelayConfigured && <Button variant="outline" size="default" type="button" className="secondary-button" onClick={() => void enableInstantTelegram()} disabled={telegramBusy}>
              {telegramBusy ? <Spinner /> : <MessageCircle size={15} aria-hidden="true" />} {state.settings.telegramMode === "webhook" ? "Refresh instant replies" : "Enable instant replies"}
            </Button>}
          </Card>
          <OronInboxPanel telegramLinked={state.settings.telegramLinked} />
        </div>

        <div className="settings-group settings-connections-group">
          <h2 id="settings-connections" tabIndex={-1}>Connections</h2>
          <Card render={<section />} className="settings-card">
            <div className="settings-title"><Monitor size={19} aria-hidden="true" /><div><h2>Browser and combined tasks</h2><p>Pair your browser, review form fields, and continue tasks after approving their actions.</p></div></div>
            <div className="theme-choice"><Link href="/browser">Browser companion</Link><Link href="/compositions">Combined tasks</Link></div>
          </Card>
          <BankSandbox />
          <Card className="settings-card integration-health-card">
            <div className="settings-title">
              <ShieldCheck size={19} aria-hidden="true" />
              <div>
                <h2>Integration health</h2>
                <p>Check credentials and read access across Oron’s connected services.</p>
              </div>
              <Button variant="outline" size="default" className="secondary-button" type="button" onClick={() => void checkConnections()} disabled={checkingIntegrations}>
                {checkingIntegrations ? <Spinner /> : <RefreshCw size={15} aria-hidden="true" />}
                {checkingIntegrations ? "Checking…" : "Check all"}
              </Button>
            </div>
            {integrationHealth && <div className="integration-health-list" aria-live="polite">
              {integrationHealth.integrations.map((integration) => <div className="integration-health-row" key={integration.provider}>
                <div><strong>{integration.provider === "github" ? "GitHub" : integration.provider === "notion" ? "Notion" : integration.provider === "google" ? "Google" : "Telegram"}</strong><small>{integration.detail}</small></div>
                <SourceStatus status={integration.status === "needs_attention" ? "error" : integration.status === "not_connected" ? "idle" : "connected"} />
              </div>)}
              <small className="integration-health-time">Checked {formatTime(integrationHealth.checkedAt)}</small>
            </div>}
          </Card>
          <GoogleConnection
            settings={state.settings}
            onRefresh={async () => {
          const refreshed = await request<State>("/api/state");
          onState((current) => ({ ...current, sources: refreshed.sources, settings: refreshed.settings }));
        }}
            onError={onError}
          />
          <Card render={<section />} className="settings-card">
            <div className="settings-title">
              <KeyRound size={19} aria-hidden="true" />
              <div>
                <h2>Source access</h2>
                <p>Optional direct connections for GitHub and Notion.</p>
              </div>
            </div>
            <Field>
<FieldLabel>GitHub token</FieldLabel>
<Input
                type="password"
                value={githubToken}
                onChange={(event) => setGithubToken(event.target.value)}
                placeholder="Leave blank to keep current access"
                autoComplete="new-password"
              />
            </Field>
            <Field>
<FieldLabel>Notion token</FieldLabel>
<Input
                type="password"
                value={notionToken}
                onChange={(event) => setNotionToken(event.target.value)}
                placeholder="Leave blank to keep current access"
                autoComplete="new-password"
              />
            </Field>
          </Card>
        </div>

        <div className="settings-group settings-automation-group">
          <h2 id="settings-automation" tabIndex={-1}>Automation</h2>
          <OronCapabilities skillImprovementEnabled={state.settings.skillImprovementEnabled === true} onSaveSettings={saveCapabilities} />
        </div>

        <div className="settings-group settings-models-group">
          <h2 id="settings-models" tabIndex={-1}>Models</h2>
          <Card render={<section />} className="settings-card model-card">
            <div className="settings-title">
              <Cpu size={19} aria-hidden="true" />
              <div>
                <h2>Routing</h2>
                <p>Set by your workspace policy and shown here for reference.</p>
              </div>
            </div>
            <dl>
              <div>
                <dt>Fast tasks</dt>
                <dd>{state.settings.models.fast}</dd>
              </div>
              <div>
                <dt>Default</dt>
                <dd>{state.settings.models.default}</dd>
              </div>
            </dl>
          </Card>
          <OronModelMetrics />
          <OronHealth />
        </div>

        {dirty && <div className="settings-actions">
          <small>You have unsaved changes.</small>
          <Button variant="default" size="default"
            className={`primary-button save-settings${saving ? " is-busy" : ""}`}
            type="submit"
            disabled={saving || !dirty}
          >
            {saving && <Spinner />} Save settings
          </Button>
        </div>}
      </Form>
      {active && <div className="settings-group">
        <StudentAccess />
        {journalOpen ? <>
          <Button type="button" variant="ghost" onClick={()=>setJournalOpen(false)}>Close private journal</Button>
          <SpendingLedgerPanel />
          <WellbeingJournal />
          <HealthKitReview />
        </> : <Button type="button" variant="outline" onClick={()=>setJournalOpen(true)}>Open private wellbeing journal</Button>}
      </div>}
      <p className="settings-attribution">Place-name data: <a href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames</a>. Latest city feature modified 28 October 2026. Licensed under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a></p>
      </div>
    </section>
  );
}
