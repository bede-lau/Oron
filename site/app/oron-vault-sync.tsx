"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Form } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { request } from "./oron-shared";

const endpoint = "/api/vault-sync/access";
type VaultStatus = { paired: boolean; lastSyncAt: number | null };

export default function VaultSync() {
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [fingerprint, setFingerprint] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const refresh = () => request<VaultStatus>(endpoint).then(setStatus);
  useEffect(() => {
    let live = true;
    void request<VaultStatus>(endpoint).then(value => { if (live) setStatus(value); })
      .catch(() => { if (live) setError("Couldn’t check vault sync."); });
    return () => { live = false; };
  }, []);

  async function change(method: "POST" | "DELETE") {
    setBusy(true);
    setError("");
    try {
      await request(endpoint, { method, ...(method === "POST" ? { body: JSON.stringify({ fingerprint: fingerprint.trim() }) } : {}) });
      setFingerprint("");
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t update vault sync.");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    void change("POST");
  }

  return (
    <section className="rounded-lg border p-4" aria-labelledby="vault-sync-title">
      <h2 id="vault-sync-title" className="font-semibold">2nd Brain vault</h2>
      <p className="my-2 text-sm text-muted-foreground" role="status">
        {status?.paired ? "A Mac is paired." : status ? "Pair your Mac to sync its Obsidian vault." : error ? "" : "Checking sync…"}
        {status?.lastSyncAt ? ` Last verified ${new Date(status.lastSyncAt).toLocaleString()}.` : ""}
      </p>
      {status && <Form onSubmit={submit} className="grid gap-2">
        <Field>
          <FieldLabel htmlFor="vault-sync-fingerprint">Mac pairing fingerprint</FieldLabel>
          <Input id="vault-sync-fingerprint" value={fingerprint} maxLength={64} spellCheck={false} autoComplete="off"
            onChange={event => setFingerprint(event.target.value)} />
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={busy || !/^[a-f0-9]{64}$/.test(fingerprint.trim())}>
            {status.paired ? "Replace pairing" : "Pair Mac"}
          </Button>
          {status.paired && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void change("DELETE")}>Disconnect Mac</Button>}
        </div>
      </Form>}
      {error && <p className="mt-2 text-sm text-destructive" role="alert">{error}</p>}
    </section>
  );
}
