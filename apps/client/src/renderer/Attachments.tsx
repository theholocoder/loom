import { FileText, Image } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isImage, previewKind, type Attachment, type PreviewKind } from '../shared/api';
import { useApi } from './api';
import { AttachmentViewer } from './AttachmentViewer';

export type PreviewContent = { image: string } | { text: string };

const TEXT_PREVIEW_CHARACTERS = 600;

type AttachmentContent = Blob | 'loading' | 'unavailable';

export function AttachmentList({ sessionId, attachments }: { sessionId: number; attachments: Attachment[] }) {
  return (
    <ul className="attachments" aria-label="Attachments">
      {attachments.map((attachment, index) => (
        <SentAttachment key={`${index}:${attachment.hash}`} sessionId={sessionId} attachment={attachment} />
      ))}
    </ul>
  );
}

function SentAttachment({ sessionId, attachment }: { sessionId: number; attachment: Attachment }) {
  return (
    <AttachmentChip {...attachment} content={useSentContent(sessionId, attachment)}>
      <span className="muted">{sizeLabel(attachment.size)}</span>
    </AttachmentChip>
  );
}

function useSentContent(sessionId: number, { name, mimeType, size, hash }: Attachment): AttachmentContent {
  const api = useApi();
  const previewable = previewKind({ name, mimeType, size }) !== undefined;
  const [content, setContent] = useState<AttachmentContent>(previewable ? 'loading' : 'unavailable');
  useEffect(() => {
    if (!previewable) return;
    let current = true;
    api.invoke('sessions.attachment', { id: sessionId, name, hash }).then(
      (data) => current && setContent(new Blob([new Uint8Array(data)], { type: mimeType })),
      () => current && setContent('unavailable'),
    );
    return () => {
      current = false;
    };
  }, [api, previewable, sessionId, name, mimeType, hash]);
  return content;
}

export function AttachmentChip({ name, mimeType, size, content, children }: Pick<Attachment, 'name' | 'mimeType' | 'size'> & { content: AttachmentContent; children: ReactNode }) {
  const [broken, setBroken] = useState(false);
  const kind = previewKind({ name, mimeType, size });
  const previewed = kind && content !== 'unavailable' && !broken;
  const details = (
    <>
      {isImage(mimeType) ? <Image className="sm" /> : <FileText className="sm" />}
      <span className="ellipsis">{name}</span>
      {children}
    </>
  );
  return (
    <li className={previewed ? 'chip previewed' : 'chip'} title={`${name} · ${sizeLabel(size)}`}>
      {previewed ? (
        <>
          {content === 'loading' ? <div className="preview" /> : <Preview name={name} kind={kind} content={content} onBroken={() => setBroken(true)} />}
          <div className="details">{details}</div>
        </>
      ) : (
        details
      )}
    </li>
  );
}

function Preview({ name, kind, content, onBroken }: { name: string; kind: PreviewKind; content: Blob; onBroken: () => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const shown = usePreviewContent(kind, content, onBroken);
  if (!shown) return <div className="preview" />;
  return (
    <>
      <button ref={trigger} className="preview" type="button" aria-label={`Open ${name}`} onClick={() => setOpen(true)}>
        {'image' in shown ? <img src={shown.image} alt={`Preview of ${name}`} draggable={false} onError={onBroken} /> : <pre>{shown.text.slice(0, TEXT_PREVIEW_CHARACTERS)}</pre>}
      </button>
      {open && (
        <AttachmentViewer
          name={name}
          content={shown}
          onClose={() => {
            setOpen(false);
            trigger.current?.focus();
          }}
        />
      )}
    </>
  );
}

function usePreviewContent(kind: PreviewKind, content: Blob, onBroken: () => void): PreviewContent | undefined {
  const [shown, setShown] = useState<PreviewContent>();
  const broken = useRef(onBroken);
  broken.current = onBroken;
  useEffect(() => {
    if (kind === 'image') {
      const image = URL.createObjectURL(content);
      setShown({ image });
      return () => URL.revokeObjectURL(image);
    }
    let current = true;
    readText(content).then(
      (text) => current && setShown({ text }),
      () => current && broken.current(),
    );
    return () => {
      current = false;
    };
  }, [kind, content]);
  return shown;
}

async function readText(content: Blob): Promise<string> {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(await content.arrayBuffer()));
  if (text.includes('\0')) throw new Error('Binary content is not text.');
  return text;
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
