"use client";

import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { Check, CircleAlert, GripVertical, RotateCcw } from "lucide-react";

export type ExactFlowStep = { id: string; title: string; detail?: string; status: "complete" | "pending" | "error" };
type Offset = { x: number; y: number };
type DragState = { id: string; x: number; y: number; base: Offset };

const statusLabel = (status: ExactFlowStep["status"]) => status === "complete" ? "Complete" : status === "error" ? "Needs attention" : "Pending";

/** A recorded path that can be inspected without making the record itself ambiguous. */
export function ExactDecisionFlow({ steps, flowKey }: { steps: ExactFlowStep[]; flowKey?: string }) {
  const canvas = useRef<HTMLDivElement>(null);
  const instructionsId = useId();
  const drag = useRef<DragState | null>(null);
  const [width, setWidth] = useState(480);
  const [offsetState, setOffsetState] = useState<{ key?: string; values: Record<string, Offset> }>({ values: {} });
  const [selectedState, setSelectedState] = useState<{ key?: string; value: string | null }>({ value: null });
  const [announcementState, setAnnouncementState] = useState<{ key?: string; text: string }>({ text: "" });
  const baseY = (index: number) => 26 + index * 112;
  const graphHeight = Math.max(164, steps.length * 112 + 26);
  const nodeWidth = Math.max(1, Math.min(356, width * .82));
  const offsets = offsetState.key === flowKey ? offsetState.values : {};
  const selected = selectedState.key === flowKey && steps.some((step) => step.id === selectedState.value) ? selectedState.value : null;
  const announcement = announcementState.key === flowKey ? announcementState.text : "";
  const bounded = (step: ExactFlowStep, base: Offset, dx: number, dy: number) => {
    const index = steps.findIndex((item) => item.id === step.id);
    const maxX = Math.max(0, width / 2 - nodeWidth / 2 - 8);
    return { x: Math.max(-maxX, Math.min(maxX, base.x + dx)), y: 0 };
  };
  const position = (step: ExactFlowStep, index: number) => {
    const rawOffset = offsets[step.id] ?? { x: 0, y: 0 };
    const offset = bounded(step, { x: 0, y: 0 }, rawOffset.x, rawOffset.y);
    return { x: width / 2 + offset.x, y: baseY(index) + offset.y };
  };

  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const updateWidth = () => setWidth(element.clientWidth);
    const observe = new ResizeObserver(updateWidth);
    observe.observe(element);
    updateWidth();
    return () => observe.disconnect();
  }, []);
  const move = (step: ExactFlowStep, dx: number, dy: number) => setOffsetState((current) => {
    const currentOffsets = current.key === flowKey ? current.values : {};
    return { key: flowKey, values: { ...currentOffsets, [step.id]: bounded(step, currentOffsets[step.id] ?? { x: 0, y: 0 }, dx, dy) } };
  });
  const moveWithAnnouncement = (step: ExactFlowStep, dx: number, dy: number) => {
    move(step, dx, dy);
    setAnnouncementState({ key: flowKey, text: `${step.title} moved ${dx ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up"}.` });
  };
  const onDown = (step: ExactFlowStep) => (event: PointerEvent<HTMLButtonElement>) => {
    const base = offsets[step.id] ?? { x: 0, y: 0 };
    drag.current = { id: step.id, x: event.clientX, y: event.clientY, base };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onMove = (step: ExactFlowStep) => (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.id !== step.id) return;
    setOffsetState((all) => {
      const currentOffsets = all.key === flowKey ? all.values : {};
      return { key: flowKey, values: { ...currentOffsets, [step.id]: bounded(step, current.base, event.clientX - current.x, event.clientY - current.y) } };
    });
  };
  const finishDrag = (step: ExactFlowStep) => {
    if (drag.current?.id === step.id) {
      drag.current = null;
      setAnnouncementState({ key: flowKey, text: `${step.title} position updated.` });
    }
  };
  const keys = (step: ExactFlowStep) => (event: KeyboardEvent<HTMLButtonElement>) => {
    const delta = event.shiftKey ? 16 : 8;
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      setAnnouncementState({ key: flowKey, text: `${step.title} stays in its recorded lane.` });
      return;
    }
    const map: Record<string, [number, number]> = { ArrowLeft: [-delta, 0], ArrowRight: [delta, 0] };
    if (!map[event.key]) return;
    event.preventDefault();
    moveWithAnnouncement(step, ...map[event.key]);
  };
  const reset = () => { setOffsetState({ key: flowKey, values: {} }); setAnnouncementState({ key: flowKey, text: "Flow layout reset." }); };
  const selectedStep = steps.find((step) => step.id === selected);
  const hasOffsets = Object.values(offsets).some((offset) => offset.x !== 0 || offset.y !== 0);

  return <section className="exact-flow" aria-label="Decision flow">
    <p className="sr-only" aria-live="polite">{announcement}</p>
    <div ref={canvas} className="exact-flow__canvas" style={{ height: graphHeight }}>
      <p className="sr-only" id={instructionsId}>Select a recorded step for its full details. Use the separate drag handle and arrow keys to move a card visually.</p>
      <svg className="exact-flow__wires" width={width} height={graphHeight} aria-hidden="true">{steps.slice(1).map((step, index) => {
      const a = position(steps[index], index);
      const b = position(step, index + 1);
      const lit = selected === steps[index].id || selected === step.id;
      return <path key={step.id} d={`M ${a.x} ${a.y + 78} C ${a.x} ${a.y + 95}, ${b.x} ${b.y - 18}, ${b.x} ${b.y}`} data-lit={lit || undefined} />;
      })}</svg>
      {steps.map((step, index) => {
      const point = position(step, index);
      const isSelected = selected === step.id;
      return <div key={step.id} className="exact-flow__entry" style={{ width: nodeWidth, left: point.x, top: point.y }}>
        <span className="exact-flow__kind">{index === 0 ? "Trigger" : "Step"}</span>
        <button type="button" className="exact-flow__node" data-selected={isSelected || undefined} aria-pressed={isSelected} aria-describedby={instructionsId} onClick={() => setSelectedState((current) => ({ key: flowKey, value: current.key === flowKey && current.value === step.id ? null : step.id }))}>
          <span aria-hidden="true">{step.status === "complete" ? <Check size={16} /> : step.status === "error" ? <CircleAlert size={16} /> : <GripVertical size={16} />}</span>
          <span><strong>{step.title}</strong>{step.detail && <small>{step.detail}</small>}<span className="sr-only">Status: {statusLabel(step.status)}.</span></span>
        </button>
        <button type="button" className="exact-flow__drag" aria-label={`Move ${step.title}`} aria-describedby={instructionsId} onPointerDown={onDown(step)} onPointerMove={onMove(step)} onPointerUp={() => finishDrag(step)} onPointerCancel={() => finishDrag(step)} onLostPointerCapture={() => finishDrag(step)} onKeyDown={keys(step)}><GripVertical size={16} aria-hidden="true" /></button>
      </div>;
      })}
      {hasOffsets && <button type="button" className="exact-flow__reset" onClick={reset}><RotateCcw size={14} aria-hidden="true" />Reset layout</button>}
    </div>
    {selectedStep && <div className="exact-flow__selection" role="status"><strong>{selectedStep.title}</strong><span>{statusLabel(selectedStep.status)}</span>{selectedStep.detail && <p>{selectedStep.detail}</p>}</div>}
  </section>;
}
