"use client";

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Check, CircleAlert, GripVertical } from "lucide-react";

export type ExactFlowStep = { id: string; title: string; detail?: string; status: "complete" | "pending" | "error" };
type Offset = { x: number; y: number };

/** Dotted-editor canvas adapted from the supplied flowchart. Drag and arrow keys move its real milestones. */
export function ExactDecisionFlow({ steps }: { steps: ExactFlowStep[] }) {
  const canvas = useRef<HTMLDivElement>(null); const drag = useRef<{ id: string; x: number; y: number; base: Offset } | null>(null);
  const [width, setWidth] = useState(480); const [offsets, setOffsets] = useState<Record<string, Offset>>({}); const [selected, setSelected] = useState<string | null>(null);
  useLayoutEffect(() => { const element = canvas.current; if (!element) return; const observe = new ResizeObserver(() => setWidth(element.clientWidth)); observe.observe(element); setWidth(element.clientWidth); return () => observe.disconnect(); }, []);
  const baseY = (index: number) => 26 + index * 112; const height = Math.max(164, steps.length * 112 + 26); const nodeWidth = Math.min(356, width * .82);
  const position = (step: ExactFlowStep, index: number) => { const offset = offsets[step.id] ?? { x: 0, y: 0 }; return { x: width / 2 + offset.x, y: baseY(index) + offset.y }; };
  const bounded = (step: ExactFlowStep, base: Offset, dx: number, dy: number) => { const index = steps.findIndex((item) => item.id === step.id); return { x: Math.max(-width / 2 + nodeWidth / 2 + 8, Math.min(width / 2 - nodeWidth / 2 - 8, base.x + dx)), y: Math.max(-18, Math.min(height - 84 - baseY(index), base.y + dy)) }; };
  const move = (step: ExactFlowStep, dx: number, dy: number) => setOffsets((current) => ({ ...current, [step.id]: bounded(step, current[step.id] ?? { x: 0, y: 0 }, dx, dy) }));
  const onDown = (step: ExactFlowStep) => (event: PointerEvent<HTMLButtonElement>) => { const base = offsets[step.id] ?? { x: 0, y: 0 }; drag.current = { id: step.id, x: event.clientX, y: event.clientY, base }; event.currentTarget.setPointerCapture(event.pointerId); };
  const onMove = (step: ExactFlowStep) => (event: PointerEvent<HTMLButtonElement>) => { const current = drag.current; if (!current || current.id !== step.id) return; setOffsets((all) => ({ ...all, [step.id]: bounded(step, current.base, event.clientX - current.x, event.clientY - current.y) })); };
  const keys = (step: ExactFlowStep) => (event: KeyboardEvent<HTMLButtonElement>) => { const delta = event.shiftKey ? 16 : 8; const map: Record<string, [number, number]> = { ArrowLeft: [-delta, 0], ArrowRight: [delta, 0], ArrowUp: [0, -delta], ArrowDown: [0, delta] }; if (map[event.key]) { event.preventDefault(); move(step, ...map[event.key]); } if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setSelected((current) => current === step.id ? null : step.id); } };
  return <section ref={canvas} className="exact-flow" aria-label="Decision flow" style={{ height }}><svg className="exact-flow__wires" width={width} height={height} aria-hidden="true">{steps.slice(1).map((step, index) => { const a = position(steps[index], index); const b = position(step, index + 1); const lit = selected === steps[index].id || selected === step.id; return <path key={step.id} d={`M ${a.x} ${a.y + 76} C ${a.x} ${a.y + 94}, ${b.x} ${b.y - 18}, ${b.x} ${b.y}`} data-lit={lit || undefined} />; })}</svg>
    {steps.map((step, index) => { const point = position(step, index); return <div key={step.id} className="exact-flow__entry" style={{ width: nodeWidth, left: point.x, top: point.y }}><span className="exact-flow__kind">{index === 0 ? "Trigger" : "Step"}</span><button type="button" data-selected={selected === step.id || undefined} onPointerDown={onDown(step)} onPointerMove={onMove(step)} onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }} onKeyDown={keys(step)} aria-pressed={selected === step.id} aria-label={`${step.title}. Use arrow keys to move this node.`}><span>{step.status === "complete" ? <Check size={16} /> : step.status === "error" ? <CircleAlert size={16} /> : <GripVertical size={16} />}</span><span><strong>{step.title}</strong>{step.detail && <small>{step.detail}</small>}</span></button></div>; })}
  </section>;
}
