import type { ReactNode } from "react";

export type AgentComposerFrameProps = {
  children: ReactNode;
  attachments?: ReactNode;
  controls?: ReactNode;
};

/** Visual composer shell. Input state, submission, attachments, and controls stay owned by the caller. */
export function AgentComposerFrame({ children, attachments, controls }: AgentComposerFrameProps) {
  return (
    <div className="agent-composer-frame" data-slot="agent-composer">
      {attachments ? <div className="agent-composer-frame__attachments">{attachments}</div> : null}
      <div className="agent-composer-frame__input">{children}</div>
      {controls ? <div className="agent-composer-frame__controls">{controls}</div> : null}
    </div>
  );
}
