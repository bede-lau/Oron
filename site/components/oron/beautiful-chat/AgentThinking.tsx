import type { CSSProperties } from "react";

const pulseDelay = ["0ms", "120ms", "240ms"] as const;

type PixelStyle = CSSProperties & {
  "--agent-thinking-delay": string;
};

export type AgentThinkingProps = {
  /** Short, concrete status supplied by the active agent operation. */
  label: string;
};

/** A quiet, factual live status shown only while an agent operation is pending. */
export function AgentThinking({ label }: AgentThinkingProps) {
  return (
    <div className="agent-thinking" role="status" aria-live="polite">
      <span className="agent-thinking__pulse" aria-hidden="true">
        {pulseDelay.map((delay, index) => (
          <span
            className="agent-thinking__dot"
            key={index}
            style={{
              "--agent-thinking-delay": delay,
            } as PixelStyle}
          />
        ))}
      </span>
      <span className="agent-thinking__label">{label}</span>
    </div>
  );
}
