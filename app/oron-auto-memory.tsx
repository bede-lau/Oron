"use client";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Check, Sparkles, Undo2 } from "lucide-react";
import type { MemoryConflict, MemoryEvidence, Source } from "./oron-shared";
import "./oron-auto-memory.css";

export type AutoMemoryControlsProps = {
  enabled: boolean;
  loading: boolean;
  busy: boolean;
  learning?: boolean;
  error?: string | null;
  status?: string | null;
  conflicts?: MemoryConflict[];
  sources?: Source[];
  resolvingConflictId?: string | null;
  resolvingDecision?: "keep" | "accept" | null;
  onToggle: (enabled: boolean) => void;
  onLearn: () => void;
  onResolve?: (id: string, decision: "keep" | "accept") => void;
};

function safeHttpsUrl(raw: string) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function evidenceName(evidence: MemoryEvidence, sources: Source[]) {
  const source = evidence.sourceId ? sources.find((item) => item.id === evidence.sourceId) : undefined;
  if (source?.title) return source.title;
  if (evidence.kind === "gmail") return "Gmail message";
  if (evidence.kind === "notion") return "Notion page";
  if (evidence.kind === "drive") return "Drive file";
  return "Chat message";
}

export function MemoryEvidenceDetails({ evidence, sources = [] }: { evidence: MemoryEvidence[]; sources?: Source[] }) {
  if (!evidence.length) return null;
  return (
    <details className="memory-evidence-details">
      <summary>Source evidence ({evidence.length})</summary>
      <ul>
        {evidence.map((item, index) => {
          const href = safeHttpsUrl(item.url);
          return (
            <li key={`${item.contentHash}-${item.observedAt}-${item.messageId || item.documentId || item.sourceId || "source"}-${index}`}>
              <p>“{item.quote}”</p>
              {href ? <a href={href} target="_blank" rel="noopener noreferrer">{evidenceName(item, sources)}</a> : <span>{evidenceName(item, sources)} · link unavailable</span>}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

export default function AutoMemoryControls({
  enabled,
  loading,
  busy,
  learning = false,
  error,
  status,
  conflicts = [],
  sources = [],
  resolvingConflictId,
  resolvingDecision,
  onToggle,
  onLearn,
  onResolve,
}: AutoMemoryControlsProps) {
  return (
    <Card className="memory-auto-controls p-4 gap-3 sm:p-5" aria-busy={loading || busy}>
      <div className="memory-auto-controls-copy">
        <div>
          <h2>Automatic memory</h2>
          <p>Learn useful facts and preferences from Gmail, Notion, Drive and your chats, with exact sources.</p>
        </div>
        <div className="memory-auto-toggle">
          <span>Enable automatic memory</span>
          <Switch
            checked={enabled}
            onCheckedChange={onToggle}
            disabled={loading || busy}
            aria-label="Enable automatic memory"
          />
        </div>
      </div>
      <div className="memory-auto-controls-footer">
        <div className="memory-auto-feedback">
          {loading ? (
            <span role="status">Loading automatic memory settings…</span>
          ) : status ? (
            <span role="status" aria-live="polite">{status}</span>
          ) : (
            <span aria-live="polite">{enabled ? "Automatic memory is on." : "Automatic memory is off."}</span>
          )}
          {error && <span className="memory-auto-error" role="alert">{error}</span>}
        </div>
        <Button
          variant="outline"
          size="sm"
          className="secondary-button"
          onClick={onLearn}
          disabled={loading || busy || !enabled}
          loading={learning}
          title={!enabled ? "Enable automatic memory to start learning." : undefined}
        >
          {!learning && <Sparkles size={15} aria-hidden="true" />}
          Learn now
        </Button>
      </div>
      {conflicts.length > 0 && (
        <section className="memory-conflict-review" aria-labelledby="memory-conflict-heading">
          <h3 id="memory-conflict-heading">Review suggested changes</h3>
          <ul>
            {conflicts.map((conflict) => {
              const resolving = resolvingConflictId === conflict.id;
              return (
                <li key={conflict.id}>
                  <h4>{conflict.title}</h4>
                  <dl>
                    <div><dt>Current memory</dt><dd>{conflict.current}</dd></div>
                    <div><dt>Suggested update</dt><dd>{conflict.candidate}</dd></div>
                  </dl>
                  <MemoryEvidenceDetails evidence={conflict.candidateEvidence} sources={sources} />
                  <div className="memory-conflict-actions">
                    <Button variant="outline" size="sm" onClick={() => onResolve?.(conflict.id, "keep")} disabled={busy || Boolean(resolvingConflictId)} loading={resolving && resolvingDecision === "keep"}>
                      {!(resolving && resolvingDecision === "keep") && <Undo2 size={14} aria-hidden="true" />} Keep current
                    </Button>
                    <Button variant="default" size="sm" className="primary-button" onClick={() => onResolve?.(conflict.id, "accept")} disabled={busy || Boolean(resolvingConflictId)} loading={resolving && resolvingDecision === "accept"}>
                      {!(resolving && resolvingDecision === "accept") && <Check size={14} aria-hidden="true" />} Accept update
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </Card>
  );
}
