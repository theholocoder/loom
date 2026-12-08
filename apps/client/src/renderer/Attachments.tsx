import { FileText, Image } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { isImage, isPreviewable, type Attachment } from '../shared/api';
import { useApi } from './api';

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
  const previewable = isPreviewable({ mimeType, size });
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
  const previewed = isPreviewable({ mimeType, size }) && content !== 'unavailable' && !broken;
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
          <div className="preview">{content !== 'loading' && <Preview name={name} content={content} onBroken={() => setBroken(true)} />}</div>
          <div className="details">{details}</div>
        </>
      ) : (
        details
      )}
    </li>
  );
}

function Preview({ name, content, onBroken }: { name: string; content: Blob; onBroken: () => void }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const created = URL.createObjectURL(content);
    setUrl(created);
    return () => URL.revokeObjectURL(created);
  }, [content]);
  return url && <img src={url} alt={`Preview of ${name}`} draggable={false} onError={onBroken} />;
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
