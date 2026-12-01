import { ChevronRight, FoldVertical, LoaderCircle, OctagonX, Square, type LucideIcon } from 'lucide-react';
import { useId, useState } from 'react';
import type { CompactionStatus, TranscriptItem } from '../shared/api';
import { formatTokens } from './Dashboard';
import { Markdown } from './Markdown';

type Compaction = Extract<TranscriptItem, { kind: 'compaction' }>;

const SUMMARY_ONLY_ABOVE = 'The agent now sees only a summary of the conversation above';

const LOOKS: Record<CompactionStatus, { Icon: LucideIcon; what: (item: Compaction) => string }> = {
  running: { Icon: LoaderCircle, what: () => 'Compacting the conversation…' },
  completed: { Icon: FoldVertical, what: (item) => (item.manual ? 'Compacted' : 'Auto-compacted') },
  failed: { Icon: OctagonX, what: (item) => (item.error ? `Compaction failed: ${item.error}` : 'Compaction failed') },
  cancelled: { Icon: Square, what: () => 'Compaction stopped' },
};

export function CompactionDivider({ item }: { item: Compaction }) {
  const [open, setOpen] = useState(false);
  const summaryId = useId();
  const { Icon, what } = LOOKS[item.status];
  const said = what(item);
  const tokens = tokensOf(item);
  const icon = <Icon className="sm" />;
  const pill = (
    <>
      {item.status === 'running' ? <span className="spin">{icon}</span> : icon}
      <span className="compaction-what">{said}</span>
      {tokens && (
        <>
          <span className="compaction-sep">·</span>
          <span className="compaction-tokens">{tokens}</span>
        </>
      )}
    </>
  );
  const title = item.status === 'completed' ? SUMMARY_ONLY_ABOVE : item.status === 'failed' ? said : undefined;
  return (
    <div className={`compaction ${item.status}`} data-item-id={item.id}>
      <div className="compaction-rule" role="separator" aria-label={tokens ? `${said}, ${tokens}` : said}>
        {item.summary ? (
          <button type="button" className="compaction-pill" title={title} aria-expanded={open} aria-controls={summaryId} onClick={() => setOpen(!open)}>
            {pill}
            <ChevronRight className={`sm chev${open ? ' open' : ''}`} />
          </button>
        ) : (
          <span className="compaction-pill" title={title}>
            {pill}
          </span>
        )}
      </div>
      {open && item.summary && (
        <div className="compaction-summary" id={summaryId}>
          <div className="tool-label">Summary the agent kept</div>
          <Markdown text={item.summary} />
        </div>
      )}
    </div>
  );
}

function tokensOf({ status, before, after }: Compaction): string | undefined {
  if (before === undefined) return undefined;
  if (status === 'running') return `${formatTokens(before)} tokens`;
  if (status !== 'completed') return undefined;
  return after === undefined ? `from ${formatTokens(before)} tokens` : `${formatTokens(before)} → ${formatTokens(after)} tokens`;
}
