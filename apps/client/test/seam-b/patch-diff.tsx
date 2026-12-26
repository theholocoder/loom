import type { SelectedLineRange } from '@pierre/diffs';
import type { ReactNode } from 'react';

type DiffProps = {
  patch: string;
  options: { onGutterUtilityClick?: (range: SelectedLineRange) => void } & Record<string, unknown>;
  lineAnnotations?: Array<{ side: string; lineNumber: number; metadata?: string }>;
  selectedLines?: SelectedLineRange | null;
  renderAnnotation?: (annotation: { side: string; lineNumber: number; metadata?: string }) => ReactNode;
};

export const drawn = new Map<string, DiffProps>();

// The library draws in a shadow DOM and highlights asynchronously; the tests
// stop at the data Loom hands it, and at what it calls back with.
export function PatchDiff(props: DiffProps) {
  drawn.set(props.patch, props);
  return (
    <div>
      <pre data-testid="patch-diff" data-options={JSON.stringify(props.options)} data-selected={JSON.stringify(props.selectedLines ?? null)}>
        {props.patch}
      </pre>
      {props.lineAnnotations?.map((a) => <div key={`${a.side}:${a.lineNumber}:${a.metadata}`}>{props.renderAnnotation?.(a)}</div>)}
    </div>
  );
}
