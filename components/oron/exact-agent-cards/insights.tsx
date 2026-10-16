"use client";

import { useId, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

export type ExactInsight = { id: string; title: string; detail: string; value?: string; unit?: string; series?: { label: string; value: number }[]; chart?: "line" | "bars" };

function linePath(series: { label: string; value: number }[]) {
  const values = series.map((point) => point.value); const low = Math.min(...values); const high = Math.max(...values); const span = high - low || 1;
  return values.map((value, index) => `${(index / Math.max(values.length - 1, 1)) * 228 + 6},${76 - ((value - low) / span) * 60}`).join(" ");
}

/** Adaptation of the supplied comparison insight. Its chart contains only caller-provided values. */
function CompareCard({ item }: { item: ExactInsight }) {
  const [point, setPoint] = useState<number | null>(null);
  const series = item.series ?? [];
  const points = useMemo(() => series.length > 1 ? linePath(series) : "", [series]);
  const active = point === null ? series.at(-1) : series[point];
  const valueSummary = series.map((entry) => `${entry.label}: ${entry.value}`).join(", ");
  if (!series.length) return <div className="exact-compare exact-compare--value"><div className="exact-compare__headline"><span>{item.title}</span>{item.value && <strong>{item.value}<small>{item.unit}</small></strong>}</div>{!item.value && <small>No measured value is available.</small>}</div>;
  const maximum = Math.max(...series.map((entry) => entry.value), 1);
  return <div className="exact-compare"><div className="exact-compare__headline"><span>{item.title}</span>{item.value && <strong>{item.value}<small>{item.unit}</small></strong>}</div>
    <div className="exact-compare__plot" onPointerMove={item.chart === "line" ? (event) => { if (event.pointerType !== "mouse") return; const rect = event.currentTarget.getBoundingClientRect(); setPoint(Math.round(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * (series.length - 1))); } : undefined} onPointerLeave={() => setPoint(null)}>
      {item.chart === "bars" ? <div className="exact-compare__bars" role="img" aria-label={`${item.title} by category: ${valueSummary}`}>{series.map((entry) => <span key={entry.label} title={`${entry.label}: ${entry.value}`}><i style={{ height: `${Math.max(4, (entry.value / maximum) * 100)}%` }} /><b>{entry.label}</b></span>)}</div> : series.length > 1 ? <svg viewBox="0 0 240 86" preserveAspectRatio="none" aria-label={`${item.title} trend: ${valueSummary}`} role="img"><path d="M6 76H234" /><polyline points={points} />{point !== null && <><line x1={(point / (series.length - 1)) * 228 + 6} x2={(point / (series.length - 1)) * 228 + 6} y1="10" y2="76" /><circle cx={(point / (series.length - 1)) * 228 + 6} cy={Number(points.split(" ")[point]?.split(",")[1])} r="3" /></>}</svg> : <div className="exact-compare__single"><strong>{series[0].value}</strong><span>{series[0].label}</span></div>}
      {active && <span className="exact-compare__tooltip" aria-hidden="true"><b>{active.value}</b> {active.label}</span>}
    </div>
    <ul className="sr-only">{series.map((entry) => <li key={entry.label}>{entry.label}: {entry.value}</li>)}</ul>
    {series.length > 1 && item.chart !== "bars" && <div className="exact-compare__axis" aria-hidden="true"><span>{series[0].label}</span><span>{series.at(-1)?.label}</span></div>}
  </div>;
}

/** The supplied insights carousel composition, without autoplay or sample market claims. */
export function ExactInsights({ items }: { items: ExactInsight[] }) {
  const [page, setPage] = useState(0);
  const articleId = useId();
  if (!items.length) return <section className="exact-insights exact-insights--empty" aria-label="Insights">No insights are available yet.</section>;
  const item = items[Math.min(page, items.length - 1)];
  const move = (direction: -1 | 1) => setPage((current) => (current + direction + items.length) % items.length);
  return <section className="exact-insights" aria-label="Insights" aria-roledescription="carousel"><header><span><strong>Insights</strong><small>{page + 1} of {items.length}</small></span><span><button type="button" aria-label="Previous insight" aria-controls={articleId} onClick={() => move(-1)}><ChevronLeft size={16} /></button><button type="button" aria-label="Next insight" aria-controls={articleId} onClick={() => move(1)}><ChevronRight size={16} /></button></span></header>
    <p className="sr-only" role="status">Insight {page + 1} of {items.length}: {item.title}</p><article id={articleId} key={item.id}><p>{item.detail}</p><CompareCard item={item} /></article>
  </section>;
}
