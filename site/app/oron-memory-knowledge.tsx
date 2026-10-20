"use client";

import { ArrowUpRight, BookOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProviderBrandMark } from "@/components/oron/marks";
import type { Navigate, Source } from "./oron-shared";
import { indexedDocumentCount, sourceKnowledgeStatus, summarizeMemoryKnowledge } from "@/lib/oron/memory-knowledge";
import "./oron-memory-knowledge.css";

export default function MemoryKnowledge({
  sources,
  onBrowseWiki,
  onNavigate,
}: {
  sources: Source[];
  onBrowseWiki: () => void;
  onNavigate: Navigate;
}) {
  const summary = summarizeMemoryKnowledge(sources);

  return (
    <section className="memory-knowledge" aria-labelledby="memory-knowledge-title">
      <div className="memory-knowledge-heading">
        <div>
          <h2 id="memory-knowledge-title">Connected knowledge</h2>
          <p>Imported emails, files and notes. Captures may cover part of each app.</p>
        </div>
        <Button variant="outline" size="default" className="secondary-button" onClick={() => onNavigate("sources")}>
          Browse sources <ArrowUpRight size={15} aria-hidden="true" />
        </Button>
      </div>

      <div className="memory-knowledge-summary" role="status">
        <strong>{summary.available.length}</strong>
        <span>{summary.available.length === 1 ? "saved source available to Oron" : "saved sources available to Oron"}</span>
      </div>

      {summary.groups.length > 0 ? (
        <div className="memory-knowledge-groups">
          {summary.groups.map((group) => (
            <section className="memory-knowledge-group" key={group.provider} aria-label={group.label}>
              <h3><span className="memory-knowledge-provider-title"><ProviderBrandMark provider={group.provider} /><span>{group.label}</span></span><span>{group.sources.length} {group.sources.length === 1 ? "source" : "sources"}</span></h3>
              {group.provider === "gmail" && <p className="memory-knowledge-provider-note">Imported Gmail is a saved sample; chat can search older mail on demand.</p>}
              <ul>
                {group.sources.slice(0, 3).map((source) => {
                  const flags = sourceKnowledgeStatus(source);
                  const indexedCount = indexedDocumentCount(source);
                  return (
                    <li key={source.id}>
                      <div className="memory-knowledge-source">
                        <strong>{source.title}</strong>
                        <span className="memory-knowledge-source-meta">
                          {indexedCount !== undefined
                            ? `${indexedCount} indexed ${indexedCount === 1 ? "item" : "items"}`
                            : null}
                          {flags.map((flag) => <span className="memory-knowledge-flag" key={flag}>{flag}</span>)}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {group.sources.length > 3 && <Button variant="ghost" size="default" className="memory-knowledge-more" onClick={() => onNavigate("sources")}>
                + {group.sources.length - 3} more · Browse sources
              </Button>}
            </section>
          ))}
        </div>
      ) : (
        <p className="memory-knowledge-empty">No saved source records are available yet. Connect or import sources to see captured knowledge here.</p>
      )}

      {summary.attention.length > 0 && (
        <p className="memory-knowledge-attention">
          {summary.attention.length} {summary.attention.length === 1 ? "source needs" : "sources need"} attention in Sources.
        </p>
      )}

      <div className="memory-knowledge-wiki">
        <div>
          <BookOpen size={17} aria-hidden="true" />
          <span><strong>Knowledge wiki</strong><small>Source-backed notes to review.</small></span>
        </div>
        <Button variant="ghost" size="default" onClick={onBrowseWiki}>Open wiki</Button>
      </div>
    </section>
  );
}
