import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useTheme } from './appearance';
import type { PreviewContent } from './Attachments';
import { FileView } from './FileDiffView';

const MAX_HIGHLIGHTED_CHARACTERS = 200_000;

export function AttachmentViewer({ name, content, onClose }: { name: string; content: PreviewContent; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  const closing = useRef(onClose);
  closing.current = onClose;
  useEffect(() => {
    close.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('.popover')) return;
      event.preventDefault();
      event.stopPropagation();
      closing.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
  return createPortal(
    <div
      className="scrim"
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
          <button ref={close} className="icon-btn" type="button" aria-label="Close" title="Close" onClick={onClose}>
            <X className="sm" />
          </button>
        </div>
        {'image' in content ? <img src={content.image} alt={name} draggable={false} /> : <AttachedText name={name} text={content.text} />}
      </div>
    </div>,
    document.body,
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
