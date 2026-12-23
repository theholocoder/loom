import { ChevronLeft, ChevronRight, X, type LucideIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTheme } from './appearance';
import { FileView } from './FileDiffView';
import { Scrim } from './page-cover';

export type PreviewContent = { image: string } | { text: string };

type Step = -1 | 1;

const STEP_KEYS: Partial<Record<string, Step>> = { ArrowLeft: -1, ArrowRight: 1 };

const MAX_HIGHLIGHTED_CHARACTERS = 200_000;

export interface ViewedAttachment {
  id: string;
  name: string;
  content: PreviewContent;
}

export function AttachmentViewer({ attachments, id, onShow, onClose }: { attachments: ViewedAttachment[]; id: string; onShow: (id: string) => void; onClose: () => void }) {
  const index = attachments.findIndex((attachment) => attachment.id === id);
  const viewed = attachments[index];
  if (!viewed) return null;
  const go = (step: Step) => {
    const next = attachments[index + step];
    if (next) onShow(next.id);
  };
  return <Viewer viewed={viewed} index={index} count={attachments.length} go={go} onClose={onClose} />;
}

function Viewer({ viewed: { id, name, content }, index, count, go, onClose }: { viewed: ViewedAttachment; index: number; count: number; go: (step: Step) => void; onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const latest = useRef({ go, onClose });
  latest.current = { go, onClose };
  useEffect(() => {
    closeButton.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      const step = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ? undefined : STEP_KEYS[event.key];
      if ((event.key !== 'Escape' && !step) || document.querySelector('.popover')) return;
      event.preventDefault();
      event.stopPropagation();
      if (step) latest.current.go(step);
      else latest.current.onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
  return createPortal(
    <Scrim
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onDragOver={(event) => event.stopPropagation()}
      onDrop={(event) => event.stopPropagation()}
    >
      <div className="card attachment-viewer" role="dialog" aria-modal="true" aria-label={name} tabIndex={-1}>
        <div className="card-head">
          <h3 className="ellipsis">{name}</h3>
          {count > 1 && (
            <span className="muted position" aria-live="polite">
              {index + 1} / {count}
            </span>
          )}
          <button ref={closeButton} className="icon-btn" type="button" aria-label="Close" title="Close" onClick={onClose}>
            <X className="sm" />
          </button>
        </div>
        {'image' in content ? <img key={id} src={content.image} alt={name} draggable={false} /> : <AttachedText key={id} name={name} text={content.text} />}
      </div>
      {count > 1 && (
        <>
          <StepButton label="Previous attachment" className="previous" icon={ChevronLeft} atEnd={index === 0} onClick={() => go(-1)} />
          <StepButton label="Next attachment" className="next" icon={ChevronRight} atEnd={index === count - 1} onClick={() => go(1)} />
        </>
      )}
    </Scrim>,
    document.body,
  );
}

function StepButton({ label, className, icon: Icon, atEnd, onClick }: { label: string; className: 'previous' | 'next'; icon: LucideIcon; atEnd: boolean; onClick: () => void }) {
  return (
    <button className={`viewer-step ${className}`} type="button" aria-label={label} title={label} aria-disabled={atEnd} onClick={onClick}>
      <Icon />
    </button>
  );
}

function AttachedText({ name, text }: { name: string; text: string }) {
  const theme = useTheme();
  return (
    <div className="attached-text" tabIndex={0}>
      {text.length > MAX_HIGHLIGHTED_CHARACTERS ? <pre>{text}</pre> : <FileView name={name} text={text} theme={theme} />}
    </div>
  );
}
