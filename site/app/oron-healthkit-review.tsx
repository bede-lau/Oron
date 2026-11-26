"use client";

import { useEffect, useRef, useState } from 'react';
import { Footprints } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { readStepSnapshot, weeklyStepsReport, type HealthImportView, type StepSnapshot } from '@/lib/oron/healthkit-snapshot';
import { request } from './oron-shared';

function StepTotals({ snapshot }: { snapshot: StepSnapshot }) {
  const report = weeklyStepsReport(snapshot);
  return <>
    <p>Apple Health export · {snapshot.timeZone} · Created <time dateTime={snapshot.generatedAt}>{snapshot.generatedAt.replace('T', ' ').replace('Z', ' UTC')}</time></p>
    {report && <details><summary>Weekly step overview</summary><p>{report}</p></details>}
    <ul>{snapshot.days.map(day => <li key={day.date}><time dateTime={day.date}>{day.date}</time> · {day.steps === null ? 'No visible data' : day.steps.toLocaleString() + ' steps'}</li>)}</ul>
  </>;
}

export default function HealthKitReview({endpoint = '/api/healthkit'}: {endpoint?: '/api/healthkit' | '/api/student-workspace/healthkit'} = {}) {
  const [view, setView] = useState<HealthImportView | null>(null);
  const [preview, setPreview] = useState<StepSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const fileRequest = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    request<HealthImportView>(endpoint, {signal: controller.signal}).then(result => {
      if (!controller.signal.aborted) setView(result);
    }).catch(() => { if (!controller.signal.aborted) setError('Couldn’t load Apple Health settings.'); });
    return () => controller.abort();
  }, [loadAttempt,endpoint]);

  async function chooseFile(file?: File) {
    const selected = ++fileRequest.current;
    setPreview(null); setError(''); setNotice('');
    if (!file) return;
    try {
      if (file.size === 0 || file.size > 4096) throw new Error();
      const snapshot = readStepSnapshot(JSON.parse(await file.text()));
      if (selected === fileRequest.current) setPreview(snapshot);
    } catch {
      if (selected === fileRequest.current) setError('Choose the JSON file saved by the Oron Health iPhone app.');
    }
  }

  async function update(operation: 'enable' | 'disconnect' | 'delete' | 'import') {
    if (busy || !view || (operation === 'import' && !preview)) return;
    if (operation === 'disconnect' && !window.confirm('Disconnect Apple Health imports and delete your saved Oron totals?')) return;
    if (operation === 'delete' && !window.confirm('Delete the saved step totals from Oron?')) return;
    ++fileRequest.current;
    setBusy(true); setError(''); setNotice('');
    try {
      const body = {operation, revision: view.revision, ...(operation === 'import' ? {reviewed: true, snapshot: preview} : {})};
      const next = await request<HealthImportView>(endpoint, {method: 'POST', body: JSON.stringify(body)});
      setView(next); setPreview(null);
      setNotice(({enable: 'Imports enabled.', disconnect: 'Imports disconnected and saved totals removed.', delete: 'Saved totals removed.', import: 'Reviewed totals saved.'})[operation]);
    } catch (cause) {
      setPreview(null);
      setError(cause instanceof Error ? cause.message : 'Couldn’t update your Health import.');
      try { setView(await request<HealthImportView>(endpoint)); }
      catch { setView(null); }
    } finally { setBusy(false); }
  }

  return <Card render={<section />} className="settings-card" aria-labelledby="healthkit-title">
    <div className="settings-title"><Footprints size={19} aria-hidden="true"/><div>
      <h2 id="healthkit-title">Apple Health</h2>
      <p>Import daily step totals you reviewed on your iPhone. Oron keeps one encrypted snapshot.</p>
    </div></div>
    {error && <p role="alert">{error}</p>}
    {!view && (error ? <Button variant="outline" onClick={() => {
      setError(''); setLoadAttempt(previous => previous + 1);
    }}>Retry Apple Health settings</Button> : <p role="status">Loading Apple Health settings…</p>)}
    {notice && <p role="status">{notice}</p>}
    <details><summary>Where do I get the step file?</summary>
      <ol>
        <li>On your iPhone, open the Oron Health pilot app and choose <strong>Read steps for review</strong>.</li>
        <li>Choose which step data to share, review the dates, then tap <strong>Save these totals on my iPhone</strong>.</li>
        <li>In these settings, enable imports and choose the file in <strong>On My iPhone → Oron Health → Reviewed exports</strong>. Check the preview before saving it in Oron.</li>
      </ol>
    </details>
    {view && (view.enabled ? <>
      <label htmlFor="healthkit-file">Choose your reviewed Oron Health JSON file</label>
      <input id="healthkit-file" type="file" accept="application/json,.json" disabled={busy} onChange={event => {
        const file = event.target.files?.[0]; event.target.value = ''; void chooseFile(file);
      }}/>
      {preview && <section aria-label="Review step totals"><h3>Review step totals</h3>
        <StepTotals snapshot={preview}/>
        <p>Confirm to replace any saved totals with these days.</p>
        <div className="settings-actions">
          <Button disabled={busy} onClick={() => void update('import')}>Save these totals in Oron</Button>
          <Button disabled={busy} variant="ghost" onClick={() => setPreview(null)}>Discard preview</Button>
        </div>
      </section>}
      {view.snapshot && <section aria-label="Saved step totals"><h3>Saved step totals</h3>
        <StepTotals snapshot={view.snapshot}/>
        <Button disabled={busy} variant="outline" onClick={() => void update('delete')}>Delete saved totals</Button>
      </section>}
      <Button disabled={busy} variant="outline" onClick={() => void update('disconnect')}>Disconnect and delete imports</Button>
    </> : <Button disabled={busy} onClick={() => void update('enable')}>Enable reviewed step imports</Button>)}
  </Card>;
}
