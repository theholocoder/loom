import { File, MultiFileDiff, PatchDiff } from '@pierre/diffs/react';
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { DiffViewSettings } from '../shared/api';
import { THEMES, type Theme } from '../shared/appearance';
import type { LinePoint, LineRange, Side } from './diff-comments';

const SHIKI_THEMES: Record<Theme, string> = {
  midnight: 'github-dark',
  paper: 'rose-pine-dawn',
  nord: 'nord',
  mocha: 'catppuccin-mocha',
  daylight: 'github-light',
};

export interface Commenting {
  onStartComment: (range: LineRange) => void;
  draft?: { range: LineRange; at: Required<LinePoint>; form: ReactNode };
}

export interface LineNote {
  key: string;
  at: Required<LinePoint>;
  note: ReactNode;
}

type Annotation = { side: Side; lineNumber: number; metadata: string };
const DRAFT = 'draft';

export function FileDiffView({
  patch,
  theme,
  view: { wrap, sideBySide },
  commenting,
  notes = [],
}: {
  patch: string;
  theme: Theme;
  view: Pick<DiffViewSettings, 'wrap' | 'sideBySide'>;
  commenting?: Commenting;
  notes?: LineNote[];
}) {
  const commentable = commenting !== undefined;
  const onStartComment = useRef(commenting?.onStartComment);
  onStartComment.current = commenting?.onStartComment;
  const [selection, setSelection] = useState<LineRange | null>(null);
  const options = useMemo(
    () =>
      ({
        diffStyle: sideBySide ? 'split' : 'unified',
        overflow: wrap ? 'wrap' : 'scroll',
        lineDiffType: 'word',
        lineHoverHighlight: 'both',
        disableFileHeader: true,
        disableLineNumbers: false,
        theme: SHIKI_THEMES[theme],
        themeType: THEMES[theme].scheme,
        ...(commentable
          ? {
              enableGutterUtility: true,
              enableLineSelection: true,
              onLineSelected: setSelection,
              onGutterUtilityClick: (range: LineRange) => onStartComment.current?.(range),
            }
          : {}),
      }) as const,
    [theme, wrap, sideBySide, commentable],
  );
  const draft = commenting?.draft;
  const drafting = draft !== undefined;
  useEffect(() => {
    if (!drafting) setSelection(null);
  }, [drafting]);
  const wanted: Annotation[] = [
    ...notes.map(({ key, at }) => ({ side: at.side, lineNumber: at.lineNumber, metadata: key })),
    ...(draft ? [{ side: draft.at.side, lineNumber: draft.at.lineNumber, metadata: DRAFT }] : []),
  ];
  const signature = JSON.stringify(wanted);
  const annotations = useMemo(() => wanted, [signature]);
  const render = ({ metadata }: Annotation) => (metadata === DRAFT ? draft?.form : notes.find((n) => n.key === metadata)?.note);
  return (
    <PatchDiff<string>
      className="file-diff"
      patch={patch}
      options={options}
      lineAnnotations={annotations}
      renderAnnotation={render}
      {...(commentable ? { selectedLines: draft?.range ?? selection } : {})}
    />
  );
}

export function TextDiffView({ path, oldText, newText, theme }: { path: string; oldText: string; newText: string; theme: Theme }) {
  const options = useMemo(
    () =>
      ({
        diffStyle: 'unified',
        overflow: 'wrap',
        lineDiffType: 'word',
        disableFileHeader: true,
        theme: SHIKI_THEMES[theme],
        themeType: THEMES[theme].scheme,
      }) as const,
    [theme],
  );
  return <MultiFileDiff className="file-diff" oldFile={{ name: path, contents: oldText }} newFile={{ name: path, contents: newText }} options={options} />;
}

export function FileView({ name, text, theme }: { name: string; text: string; theme: Theme }) {
  const file = useMemo(() => ({ name, contents: text }), [name, text]);
  const options = useMemo(() => ({ overflow: 'wrap', disableFileHeader: true, theme: SHIKI_THEMES[theme], themeType: THEMES[theme].scheme }) as const, [theme]);
  return <File className="file-diff" file={file} options={options} />;
}

const FOCUS_FRAMES = 10;

export function useFocusOnceShown(field: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      const el = field.current;
      if (!el) return;
      el.focus();
      if (document.activeElement !== el && ++tries < FOCUS_FRAMES) frame = requestAnimationFrame(attempt);
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [field]);
}
