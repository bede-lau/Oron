import type { CSSProperties } from "react";

// Retained from Beautiful UI's LoadingState: a chevron wave over a 3×3 grid.
const chevron = Array.from({ length: 9 }, (_, i) => {
  const r = Math.floor(i / 3), c = i % 3;
  return (c + Math.abs(r - 1)) * 90;
});

// The upstream Orbit variant walks the perimeter clockwise; these delays are
// exposed per pixel so Oron's CSS can keep that source pattern available too.
const ORBIT_ORDER = [0, 1, 2, 5, 8, 7, 6, 3];
const orbit = Array.from({ length: 9 }, (_, i) => {
  const k = ORBIT_ORDER.indexOf(i);
  return k === -1 ? null : k * 110;
});

type PixelStyle = CSSProperties & {
  "--agent-thinking-chevron-delay": string;
  "--agent-thinking-orbit-delay": string;
};

export type AgentThinkingProps = {
  /** Short, concrete status supplied by the active agent operation. */
  label: string;
};

/** A quiet live status, shown only while an agent operation is pending. */
export function AgentThinking({ label }: AgentThinkingProps) {
  return (
    <div className="agent-thinking" role="status" aria-live="polite">
      <span className="agent-thinking__grid" aria-hidden="true">
        {chevron.map((delay, index) => (
          <span
            className="agent-thinking__dot"
            key={index}
            style={{
              "--agent-thinking-chevron-delay": `${delay}ms`,
              "--agent-thinking-orbit-delay": orbit[index] === null ? "0ms" : `${orbit[index]}ms`,
            } as PixelStyle}
          />
        ))}
      </span>
      <span className="agent-thinking__label">{label}</span>
    </div>
  );
}
