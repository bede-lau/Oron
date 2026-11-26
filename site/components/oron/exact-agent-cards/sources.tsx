"use client";

import { useId, useState } from "react";
import { ChevronDown, ExternalLink, FileText } from "lucide-react";
import { GoogleMark } from "@/components/oron/marks";

export type ExactSource = { title: string; url: string };
const domain = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };
function SourceMark({ url }: { url: string }) {
  const host = domain(url).toLowerCase();
  if (["docs.google.com", "drive.google.com", "mail.google.com", "gmail.com"].includes(host)) return <span className="exact-source-mark"><GoogleMark /></span>;
  if (["notion.so", "notion.site"].includes(host)) return <span className="exact-source-mark"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M5 4.5 17.5 3l2 16.5L7 21 5 4.5Z" /><path d="M8.5 8.5 15 17M8.5 8.5v7M15 10v7" /></svg></span>;
  if (["github.com", "api.github.com"].includes(host)) return <span className="exact-source-mark"><svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.1.68-.22.68-.48v-1.7c-2.77.6-3.35-1.17-3.35-1.17-.45-1.15-1.1-1.45-1.1-1.45-.9-.62.07-.61.07-.61 1 .07 1.52 1.02 1.52 1.02.88 1.51 2.31 1.07 2.87.82.09-.64.35-1.08.63-1.33-2.21-.25-4.54-1.1-4.54-4.93 0-1.09.39-1.99 1.03-2.69-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.03A9.55 9.55 0 0 1 12 6.8c.85 0 1.7.11 2.5.34 1.91-1.3 2.75-1.03 2.75-1.03.55 1.38.2 2.4.1 2.65.64.7 1.03 1.6 1.03 2.69 0 3.84-2.33 4.68-4.55 4.93.36.31.67.9.67 1.82v2.69c0 .26.18.58.69.48A10 10 0 0 0 12 2Z" /></svg></span>;
  return <span className="exact-source-mark"><FileText size={13} aria-hidden="true" /></span>;
}

/** Supplied streaming-text disclosure: overlapping source marks and a compact source drawer. */
export function ExactSources({ sources }: { sources: ExactSource[] }) {
  const [open, setOpen] = useState(false);
  const drawerId = useId();
  if (!sources.length) return null;
  const single=sources.length===1?sources[0]:null;
  const ride=single && ["Open Uber with the reviewed route","Open Uber to enter the route"].includes(single.title) &&
    /^https:\/\/m\.uber\.com\/looking(?:\?|$)/.test(single.url);
  const groceries=single?.title==="Open reviewed Hodmedod’s basket" &&
    /^https:\/\/hodmedods\.co\.uk\/buy\/[1-9]\d{0,19}:[1-6](?:,[1-9]\d{0,19}:[1-6]){0,3}\?continue_to=%2Fcart$/.test(single.url);
  if(single && (ride||groceries)){
    return <a href={single.url} target="_blank" rel="noreferrer noopener" className="exact-sources__row">{single.title} <ExternalLink size={14} aria-hidden="true"/></a>;
  }
  return <section className="exact-sources" aria-label="Sources">
    <button type="button" className="exact-sources__toggle" aria-expanded={open} aria-controls={drawerId} onClick={() => setOpen(!open)}>
      <span className="exact-sources__avatars" aria-hidden="true">{sources.slice(0, 3).map((source) => <SourceMark key={source.url} url={source.url} />)}</span>
      <span>{sources.length} {sources.length === 1 ? "source" : "sources"}</span><ChevronDown size={14} className={open ? "exact-rotate" : ""} aria-hidden="true" />
    </button>
    <div className={`exact-expand ${open ? "exact-expand--open" : ""}`}><div id={drawerId} className="exact-sources__drawer" aria-hidden={!open} inert={!open}>
      {sources.map((source) => <a key={source.url} href={source.url} target="_blank" rel="noreferrer noopener" className="exact-sources__row">
        <SourceMark url={source.url} /><span>{source.title}</span><small>{domain(source.url)}</small><ExternalLink size={13} aria-hidden="true" />
      </a>)}
    </div></div>
  </section>;
}
