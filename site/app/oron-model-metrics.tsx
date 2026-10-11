"use client";

import { useCallback, useEffect, useState } from "react";
import { Activity, CircleAlert, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { MetricsResponse, ModelMetrics } from "@/lib/oron/metrics";

type ViewState = { status: "loading" } | { status: "error" } | { status: "ready"; data: MetricsResponse };

function number(value: number | null, suffix = "") {
  return value === null ? "Unavailable" : `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(value)}${suffix}`;
}

function cost(value: number | null) {
  return value === null ? "Unavailable" : `$${value.toFixed(4)}`;
}

function date(value: string | null) {
  if (!value) return "Unavailable";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Unavailable" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(parsed);
}

function ModelRow({ model }: { model: ModelMetrics }) {
  const partialCoverage = [
    model.latencySamples > 0 && model.latencySamples < model.totalRequests ? `Latency recorded for ${model.latencySamples} of ${model.totalRequests} requests` : null,
    model.inputTokenSamples > 0 && model.inputTokenSamples < model.totalRequests ? `Input token usage for ${model.inputTokenSamples} of ${model.totalRequests} requests` : null,
    model.outputTokenSamples > 0 && model.outputTokenSamples < model.totalRequests ? `Output token usage for ${model.outputTokenSamples} of ${model.totalRequests} requests` : null,
    model.costSamples > 0 && model.costSamples < model.totalRequests ? `Cost recorded for ${model.costSamples} of ${model.totalRequests} requests` : null,
  ].filter(Boolean);
  return (
    <Card className="oron-model-metrics__model">
      <div className="oron-model-metrics__model-heading">
        <h3>{model.model}</h3>
        <span>{model.totalRequests} requests · {model.failedRequests} failed</span>
      </div>
      <dl className="oron-model-metrics__stats">
        <div><dt>Average latency</dt><dd>{number(model.avgLatencyMs, " ms")}</dd></div>
        <div><dt>95th percentile</dt><dd>{number(model.p95LatencyMs, " ms")}</dd></div>
        <div><dt>Input tokens</dt><dd>{number(model.inputTokens)}</dd></div>
        <div><dt>Output tokens</dt><dd>{number(model.outputTokens)}</dd></div>
        <div><dt>Recorded cost</dt><dd>{cost(model.costUsd)}</dd></div>
      </dl>
      {partialCoverage.length > 0 && <p className="oron-model-metrics__coverage-note">{partialCoverage.join(" · ")}</p>}
    </Card>
  );
}

/** A bounded view of the latest model outcomes recorded for the current owner. */
export default function OronModelMetrics() {
  const [view, setView] = useState<ViewState>({ status: "loading" });
  const [retryKey, setRetryKey] = useState(0);
  const retry = useCallback(() => {
    setView({ status: "loading" });
    setRetryKey((value) => value + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/metrics", { method: "GET", headers: { Accept: "application/json" }, signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Metrics request failed");
        return response.json() as Promise<MetricsResponse>;
      })
      .then((data) => {
        if (!controller.signal.aborted) setView({ status: "ready", data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setView({ status: "error" });
      });
    return () => controller.abort();
  }, [retryKey]);

  const data = view.status === "ready" ? view.data : null;
  return (
    <section className="oron-model-metrics" aria-labelledby="oron-model-metrics-title">
      <style>{`
        .oron-model-metrics { display: grid; gap: var(--s-4, 12px); }
        .oron-model-metrics__header { display:flex; align-items:flex-start; justify-content:space-between; gap:var(--s-4,12px); }
        .oron-model-metrics__title { display:flex; align-items:center; gap:var(--s-3,8px); }
        .oron-model-metrics__title h2 { margin:0; font-size:var(--fs-16,1rem); font-weight:var(--fw-semibold,600); }
        .oron-model-metrics__title svg { color:var(--text-2,#465651); }
        .oron-model-metrics__description,.oron-model-metrics__coverage { margin:4px 0 0; color:var(--text-2,#465651); font-size:var(--fs-13,.8125rem); }
        .oron-model-metrics__coverage { display:flex; flex-wrap:wrap; gap:4px 18px; }
        .oron-model-metrics__models { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr)); gap:var(--s-3,8px); }
        .oron-model-metrics__model { padding:var(--s-5,16px); gap:var(--s-4,12px); }
        .oron-model-metrics__model-heading { display:flex; flex-wrap:wrap; align-items:baseline; justify-content:space-between; gap:4px 12px; }
        .oron-model-metrics__model-heading h3 { margin:0; font-size:var(--fs-15,.9375rem); font-weight:var(--fw-semibold,600); overflow-wrap:anywhere; }
        .oron-model-metrics__model-heading span { color:var(--text-2,#465651); font-size:var(--fs-12,.75rem); }
        .oron-model-metrics__stats { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:var(--s-4,12px); margin:0; }
        .oron-model-metrics__stats div { min-width:0; }
        .oron-model-metrics__stats dt { color:var(--text-2,#465651); font-size:var(--fs-12,.75rem); }
        .oron-model-metrics__stats dd { margin:2px 0 0; font-size:var(--fs-14,.875rem); font-weight:var(--fw-medium,500); overflow-wrap:anywhere; }
        .oron-model-metrics__coverage-note { margin:0; color:var(--text-2,#465651); font-size:var(--fs-12,.75rem); }
        .oron-model-metrics__message { display:flex; align-items:center; gap:var(--s-3,8px); margin:0; color:var(--text-2,#465651); font-size:var(--fs-14,.875rem); }
        .oron-model-metrics__message[data-error="true"] { color:var(--destructive,#b42318); }
        @media (max-width:480px) { .oron-model-metrics__header { align-items:center; } .oron-model-metrics__stats { gap:var(--s-3,8px); } }
      `}</style>
      <div className="oron-model-metrics__header">
        <div>
          <div className="oron-model-metrics__title">
            <Activity size={17} aria-hidden="true" />
            <h2 id="oron-model-metrics-title">Usage and performance</h2>
          </div>
          <p className="oron-model-metrics__description">Recent model request totals, latency and recorded cost.</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={retry} disabled={view.status === "loading"} aria-label="Refresh model metrics">
          <RefreshCw size={15} aria-hidden="true" /> Refresh
        </Button>
      </div>

      {view.status === "loading" && <p className="oron-model-metrics__message" role="status">Loading model metrics…</p>}
      {view.status === "error" && <p className="oron-model-metrics__message" data-error="true" role="alert"><CircleAlert size={16} aria-hidden="true" />Could not load model metrics. Try again.</p>}
      {data && <>
        <p className="oron-model-metrics__coverage">
          <span>{data.sampleDescription}</span>
          <span>Coverage: {date(data.coverage.firstSeen)} – {date(data.coverage.lastSeen)}</span>
        </p>
        {data.models.length ? <div className="oron-model-metrics__models">{data.models.map((model) => <ModelRow key={model.model} model={model} />)}</div> : <p className="oron-model-metrics__message">No model outcomes are recorded in this sample yet.</p>}
      </>}
    </section>
  );
}
