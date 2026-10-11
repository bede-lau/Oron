import { Copy, Minimize2, Sparkles } from "lucide-react";

export type AgentAnswerActionsProps = {
  onRefine: () => void;
  onShorten: () => void;
  onCopy: () => void;
};

/** SelectionActions' compact pill-bar shape with operations owned by the caller. */
export function AgentAnswerActions({ onRefine, onShorten, onCopy }: AgentAnswerActionsProps) {
  return (
    <div className="agent-answer-actions" role="group" aria-label="Answer actions">
      <div className="agent-answer-actions__bar">
      <button className="agent-answer-actions__button" type="button" aria-label="Refine" title="Refine this text" onClick={onRefine}>
          <Sparkles aria-hidden="true" />
          <span>Refine</span>
        </button>
      <button className="agent-answer-actions__button" type="button" aria-label="Shorten" title="Shorten this text" onClick={onShorten}>
          <Minimize2 aria-hidden="true" />
          <span>Shorten</span>
        </button>
        <span className="agent-answer-actions__divider" aria-hidden="true" />
      <button className="agent-answer-actions__button" type="button" aria-label="Copy" title="Copy this text" onClick={onCopy}>
          <Copy aria-hidden="true" />
          <span>Copy</span>
        </button>
      </div>
    </div>
  );
}
