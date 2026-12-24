import { FileText, Image } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isImage, previewKind, type AgentAttachment, type Attachment, type PreviewKind } from '../shared/api';
import { useApi } from './api';
import { useMachineRunning } from './machines';
import { AttachmentViewer, type PreviewContent, type ViewedAttachment } from './AttachmentViewer';

const TEXT_PREVIEW_CHARACTERS = 600;

type AttachmentContent = Blob | 'loading' | 'unavailable' | 'gone' | 'stopped';

const MISSING: Partial<Record<AttachmentContent & string, string>> = { gone: 'Image unavailable', stopped: 'Environment not running' };

export interface ShownImage {
  itemId: number;
  index: number;
  image: AgentAttachment;
}

export interface ImageSource {
  sessionId: number;
  running: boolean;
}

export const InlineImages = createContext<{ source: ImageSource; images: ShownImage[] } | undefined>(undefined);

interface Gallery {
  list: (attachment: ViewedAttachment) => () => void;
  open: (attachment: ViewedAttachment, trigger: HTMLButtonElement) => void;
}

const GalleryContext = createContext<Gallery | undefined>(undefined);

function useGallery(): Gallery {
  const gallery = useContext(GalleryContext);
  if (!gallery) throw new Error('An Attachment preview needs an AttachmentGallery.');
  return gallery;
}

export function AttachmentGallery({ ids, children }: { ids: string[]; children: ReactNode }) {
  const [listed, setListed] = useState<ReadonlyMap<string, ViewedAttachment>>(new Map());
  const [opened, setOpened] = useState<{ id: string; from: ViewedAttachment; trigger: HTMLButtonElement }>();
  const list = useCallback((attachment: ViewedAttachment) => {
    const { id } = attachment;
    setListed((before) => new Map(before).set(id, attachment));
    return () => {
      setListed((before) => new Map([...before].filter(([other]) => other !== id)));
      setOpened((before) => (before?.id === id ? undefined : before));
    };
  }, []);
  const gallery = useMemo<Gallery>(() => ({ list, open: (from, trigger) => setOpened({ id: from.id, from, trigger }) }), [list]);
  return (
    <GalleryContext value={gallery}>
      {children}
      {opened && (
        <AttachmentViewer
          attachments={ids.flatMap((id) => listed.get(id) ?? (id === opened.from.id ? opened.from : []))}
          id={opened.id}
          onShow={(id) => setOpened({ ...opened, id })}
          onClose={() => {
            setOpened(undefined);
            opened.trigger.focus();
          }}
        />
      )}
    </GalleryContext>
  );
}

export function shownImageId({ itemId, index }: ShownImage): string {
  return `${itemId}:${index}`;
}

export function AgentAttachmentList({ source, images }: { source: ImageSource; images: ShownImage[] }) {
  return (
    <ul className="attachments" aria-label="Attachments">
      {images.map((shown) => (
        <AgentAttachmentChip key={shownImageId(shown)} source={source} shown={shown} />
      ))}
    </ul>
  );
}

function AgentAttachmentChip({ source, shown }: { source: ImageSource; shown: ShownImage }) {
  const { image } = shown;
  return (
    <AttachmentChip {...image} id={shownImageId(shown)} content={useShownContent(source, shown)}>
      {image.caption && <span className="muted ellipsis">{image.caption}</span>}
    </AttachmentChip>
  );
}

export function InlineImage({ path, alt }: { path: string | undefined; alt: string }) {
  const shown = useContext(InlineImages);
  const found = path === undefined ? undefined : shown?.images.find(({ image }) => image.inline && image.path === path);
  if (!shown || !found) return <span className="muted">{alt}</span>;
  return <ShownInline source={shown.source} shown={found} />;
}

function ShownInline({ source, shown }: { source: ImageSource; shown: ShownImage }) {
  const content = useShownContent(source, shown);
  const [broken, setBroken] = useState(false);
  const { name, caption } = shown.image;
  const missing = broken ? MISSING.gone : typeof content === 'string' ? MISSING[content] : undefined;
  return (
    <span className="inline-image" title={caption ?? name}>
      {missing ? <span className="missing">{missing}</span> : content instanceof Blob ? <Preview id={shownImageId(shown)} name={name} kind="image" content={content} onBroken={() => setBroken(true)} /> : <span className="missing" />}
    </span>
  );
}

function useContent({ sessionId, file, mimeType, missing, failed, read }: { sessionId: number; file: string; mimeType: string; missing?: AttachmentContent; failed: AttachmentContent; read: () => Promise<Uint8Array> }): AttachmentContent {
  const reconnecting = !!useMachineRunning(sessionId)?.reconnecting;
  const key = `${sessionId}:${file}:${mimeType}`;
  const [loaded, setLoaded] = useState<{ key: string; content: AttachmentContent }>();
  const shown = loaded?.key === key ? loaded.content : 'loading';
  const settled = missing !== undefined || shown instanceof Blob;
  useEffect(() => {
    if (settled || reconnecting) return;
    let current = true;
    setLoaded({ key, content: 'loading' });
    read().then(
      (data) => current && setLoaded({ key, content: new Blob([new Uint8Array(data)], { type: mimeType }) }),
      () => current && setLoaded({ key, content: failed }),
    );
    return () => {
      current = false;
    };
  }, [key, settled, reconnecting]);
  if (missing !== undefined) return missing;
  return reconnecting && !settled ? 'loading' : shown;
}

function useShownContent({ sessionId, running }: ImageSource, { itemId, index, image }: ShownImage): AttachmentContent {
  const api = useApi();
  const missing = image.kept || running ? undefined : 'stopped';
  return useContent({ sessionId, file: `${itemId}:${index}`, mimeType: image.mimeType, missing, failed: 'gone', read: () => api.invoke('sessions.agentImage', { id: sessionId, itemId, index }) });
}

export function AttachmentList({ sessionId, attachments, label = 'Attachments' }: { sessionId: number; attachments: Attachment[]; label?: string }) {
  const ids = attachments.map(({ hash }, index) => `${index}:${hash}`);
  return (
    <AttachmentGallery ids={ids}>
      <ul className="attachments" aria-label={label}>
        {attachments.map((attachment, index) => (
          <SentAttachment key={ids[index]} id={ids[index]!} sessionId={sessionId} attachment={attachment} />
        ))}
      </ul>
    </AttachmentGallery>
  );
}

function SentAttachment({ id, sessionId, attachment }: { id: string; sessionId: number; attachment: Attachment }) {
  return (
    <AttachmentChip {...attachment} id={id} content={useSentContent(sessionId, attachment)}>
      <span className="muted">{sizeLabel(attachment.size)}</span>
    </AttachmentChip>
  );
}

function useSentContent(sessionId: number, { name, mimeType, size, hash }: Attachment): AttachmentContent {
  const api = useApi();
  const missing = previewKind({ name, mimeType, size }) === undefined ? 'unavailable' : undefined;
  return useContent({ sessionId, file: `${hash}:${name}`, mimeType, missing, failed: 'unavailable', read: () => api.invoke('sessions.attachment', { id: sessionId, name, hash }) });
}

export function AttachmentChip({ id, name, mimeType, size, content, children }: Pick<Attachment, 'name' | 'mimeType' | 'size'> & { id: string; content: AttachmentContent; children: ReactNode }) {
  const [broken, setBroken] = useState(false);
  const kind = previewKind({ name, mimeType, size });
  const missing = typeof content === 'string' ? MISSING[content] : undefined;
  const previewed = kind && content !== 'unavailable' && (!broken || missing);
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
          {missing ? (
            <div className="preview missing">{missing}</div>
          ) : content instanceof Blob && !broken ? (
            <Preview listed id={id} name={name} kind={kind} content={content} onBroken={() => setBroken(true)} />
          ) : (
            <div className="preview" />
          )}
          <div className="details">{details}</div>
        </>
      ) : (
        details
      )}
    </li>
  );
}

function Preview({ id, listed = false, name, kind, content, onBroken }: { id: string; listed?: boolean; name: string; kind: PreviewKind; content: Blob; onBroken: () => void }) {
  const { list, open } = useGallery();
  const shown = usePreviewContent(kind, content, onBroken);
  useEffect(() => (listed && shown ? list({ id, name, content: shown }) : undefined), [list, listed, id, name, shown]);
  if (!shown) return <div className="preview" />;
  return (
    <button className="preview" type="button" aria-label={`Open ${name}`} onClick={(event) => open({ id, name, content: shown }, event.currentTarget)}>
      {'image' in shown ? <img src={shown.image} alt={`Preview of ${name}`} draggable={false} onError={onBroken} /> : <pre>{shown.text.slice(0, TEXT_PREVIEW_CHARACTERS)}</pre>}
    </button>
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

export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
