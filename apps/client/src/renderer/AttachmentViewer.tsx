import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { PreviewContent } from './Attachments';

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
    <div className="scrim" role="dialog" aria-modal="true" aria-label={name} onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="card attachment-viewer" tabIndex={-1}>
        <div className="card-head">
          <h3 className="ellipsis">{name}</h3>
          <button ref={close} className="icon-btn" type="button" aria-label="Close" title="Close" onClick={onClose}>
            <X className="sm" />
          </button>
        </div>
        {'image' in content ? <img src={content.image} alt={name} /> : <pre tabIndex={0}>{content.text}</pre>}
      </div>
    </div>,
    document.body,
  );
}
