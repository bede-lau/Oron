import { Copy, FilePenLine, Minimize2, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@/components/ui/tooltip";

export type AgentAnswerActionsProps = {
  onRefine: () => void;
  onShorten: () => void;
  onCopy: () => void;
  onCorrectMemory?: () => void;
};

/** SelectionActions' compact pill-bar shape with operations owned by the caller. */
export function AgentAnswerActions({ onRefine, onShorten, onCopy, onCorrectMemory }: AgentAnswerActionsProps) {
  return (
    <ButtonGroup className="agent-answer-actions__bar" aria-label="Answer actions">
      <Tooltip>
        <TooltipTrigger render={<Button className="agent-answer-actions__button" variant="ghost" size="icon-sm" aria-label="Refine answer" onClick={onRefine} />}>
          <Sparkles aria-hidden="true" />
        </TooltipTrigger>
        <TooltipPopup>Refine answer</TooltipPopup>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger render={<Button className="agent-answer-actions__button" variant="ghost" size="icon-sm" aria-label="Shorten answer" onClick={onShorten} />}>
          <Minimize2 aria-hidden="true" />
        </TooltipTrigger>
        <TooltipPopup>Shorten answer</TooltipPopup>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger render={<Button className="agent-answer-actions__button" variant="ghost" size="icon-sm" aria-label="Copy answer" onClick={onCopy} />}>
          <Copy aria-hidden="true" />
        </TooltipTrigger>
        <TooltipPopup>Copy answer</TooltipPopup>
      </Tooltip>
      {onCorrectMemory && <Tooltip>
        <TooltipTrigger render={<Button className="agent-answer-actions__button" variant="ghost" size="icon-sm" aria-label="Suggest a memory correction" onClick={onCorrectMemory} />}>
          <FilePenLine aria-hidden="true" />
        </TooltipTrigger>
        <TooltipPopup>Correct memory</TooltipPopup>
      </Tooltip>}
    </ButtonGroup>
  );
}
