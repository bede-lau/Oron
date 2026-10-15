import { ExternalLink, FileText } from "lucide-react";

export type AgentSource = {
  title: string;
  url: string;
  domain?: string;
};

export function AgentSourceCards({ sources }: { sources: AgentSource[] }) {
  if (sources.length === 0) return null;

  return (
    <section className="agent-source-shelf" aria-label={`Sources (${sources.length})`}>
      <div className="agent-source-shelf__header">
        <span>Sources</span>
        <span className="agent-source-shelf__count">{sources.length}</span>
      </div>
      <ul className="agent-source-cards">
        {sources.map((source, index) => {
        let domain = source.domain;
        if (!domain) {
          try {
            domain = new URL(source.url).hostname.replace(/^www\./, "");
          } catch {
            domain = undefined;
          }
        }

        return (
          <li className="agent-source-card" key={`${source.url}-${index}`}>
            <a
              className="agent-source-card__link"
              href={source.url}
              target="_blank"
              rel="noreferrer"
              aria-label={domain ? `${source.title} (${domain}), opens in a new tab` : `${source.title}, opens in a new tab`}
            >
              <span className="agent-source-card__bar">
                <FileText className="agent-source-card__icon" aria-hidden="true" />
                <span className="agent-source-card__title" title={source.title}>{source.title}</span>
                <ExternalLink className="agent-source-card__external" aria-hidden="true" />
              </span>
              {domain ? (
                <span className="agent-source-card__footer">
                  <span className="agent-source-card__source-chip">{domain}</span>
                </span>
              ) : null}
            </a>
          </li>
        );
        })}
      </ul>
    </section>
  );
}
