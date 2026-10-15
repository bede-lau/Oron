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
        <button className="agent-answer-actions__button" type="button" aria-label="Refine answer" title="Refine this text" onClick={onRefine}>
          <Sparkles aria-hidden="true" />
          <span>Refine</span>
        </button>
        <button className="agent-answer-actions__button" type="button" aria-label="Shorten answer" title="Shorten this text" onClick={onShorten}>
          <Minimize2 aria-hidden="true" />
          <span>Shorten</span>
        </button>
        <button className="agent-answer-actions__button" type="button" aria-label="Copy answer" title="Copy this text" onClick={onCopy}>
          <Copy aria-hidden="true" />
          <span>Copy</span>
        </button>
      </div>
    </div>
  );
}
