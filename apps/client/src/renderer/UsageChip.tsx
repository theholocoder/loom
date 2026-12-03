import { Gauge, Hourglass } from 'lucide-react';
import { useRef } from 'react';
import type { Project, Session, SubscriptionLimit, SubscriptionLimits } from '../shared/api';
import { DAY, HOUR, MINUTE } from '../shared/dates';
import { useTopic } from './api';
import { formatCost, formatDuration, formatTokens } from './Dashboard';
import { useDates } from './dates';
import { contextPercent } from './ModelPicker';
import { useNow } from './now';
import { Popover } from './Popover';
import { ContextBar, workingMs } from './SessionDetails';

const USAGE_MAX_HEIGHT = 520;

type LimitKey = 'fiveHour' | 'weekly' | 'fableWeekly';
interface LimitKind {
  label: string;
  span: number;
}

const LIMIT_KINDS: Record<LimitKey, LimitKind> = {
  fiveHour: { label: '5-hour limit', span: 5 * HOUR },
  weekly: { label: 'Weekly limit', span: 7 * DAY },
  fableWeekly: { label: 'Fable weekly limit', span: 7 * DAY },
};

interface LimitStanding {
  label: string;
  used: number;
  left: number;
  timeLeft: number;
  resetsAt: number;
  runsOutAt?: number;
}

function standingsAt(reported: SubscriptionLimits, now: number): LimitStanding[] {
  return (Object.keys(LIMIT_KINDS) as LimitKey[]).flatMap((key) => {
    const limit = reported[key];
    return limit && limit.resetsAt > now ? [standingOf(LIMIT_KINDS[key], limit, now)] : [];
  });
}

function standingOf({ label, span }: LimitKind, { used, resetsAt }: SubscriptionLimit, now: number): LimitStanding {
  const remaining = resetsAt - now;
  const elapsed = span - remaining;
  const runsOutAt = used >= 1 ? now : used > 0 && elapsed > 0 ? now + ((1 - used) * elapsed) / used : undefined;
  return {
    label,
    used,
    left: Math.max(0, 1 - used),
    timeLeft: Math.min(1, Math.max(0, remaining / span)),
    resetsAt,
    ...(runsOutAt !== undefined && runsOutAt < resetsAt ? { runsOutAt } : {}),
  };
}

const tightness = (standing: LimitStanding) => (standing.left === 0 ? -Infinity : standing.left - standing.timeLeft);

function tightestOf(standings: LimitStanding[]): LimitStanding | undefined {
  return standings.reduce<LimitStanding | undefined>((tightest, standing) => (!tightest || tightness(standing) < tightness(tightest) ? standing : tightest), undefined);
}

const wholePercent = (fraction: number) => Math.round(fraction * 100);

function useStandings(session: Session, project: Project | undefined, now: number): LimitStanding[] {
  const reported = useTopic('subscriptionLimits');
  const environmentId = project?.checkout.environmentId;
  const ours = reported?.find((limits) => limits.agent === session.agent && limits.environmentId === environmentId);
  return ours ? standingsAt(ours, now) : [];
}

export function UsageChip({ session, project, open, onToggle }: { session: Session; project: Project | undefined; open: boolean; onToggle: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const dates = useDates();
  const now = Math.max(useNow(), Date.now());
  const standings = useStandings(session, project, now);
  const { context } = session;
  const percent = context ? contextPercent(context) : undefined;
  const tightest = tightestOf(standings);
  const contextLabel = context ? `Context ${percent}% used` : 'Context not reported yet';
  const label = tightest ? `${contextLabel} · ${tightest.label} ${wholePercent(tightest.left)}% left` : contextLabel;
  const tip = [
    context ? `Context ${percent}%: ${formatTokens(context.used)} of ${formatTokens(context.size)} tokens` : 'Context not reported yet',
    sessionUsageText(session, now),
    ...standings.map((standing) => `${standing.label}: ${wholePercent(standing.used)}% used, resets ${dates.upcoming(standing.resetsAt, now)}`),
  ].join('\n');
  return (
    <span className="g-chip">
      <button ref={trigger} type="button" title={tip} aria-label={label} aria-description={tip} aria-haspopup="dialog" aria-expanded={open} onClick={onToggle}>
        <Gauge className="sm" />
        <span className="meter" aria-hidden="true">
          <span style={{ width: `${percent ?? 0}%` }} />
        </span>
        <span className="tech">{percent === undefined ? '–' : `${percent}%`}</span>
        {tightest && (
          <span className="g-limit">
            <Hourglass className="sm" />
            <LimitMeter standing={tightest} decorative />
            <span className={`tech ${paceClass(tightest)}`}>{wholePercent(tightest.left)}%</span>
          </span>
        )}
      </button>
      {open && (
        <Popover anchor={trigger} role="dialog" label="Usage" className="details usage" maxHeight={USAGE_MAX_HEIGHT} onClose={onToggle}>
          <h4 tabIndex={-1} data-autofocus>
            <Gauge className="sm" />
            Usage
          </h4>
          <section className="details-group" aria-label="Context">
            {context ? <ContextBar used={context.used} size={context.size} /> : <span className="muted">Context not reported yet</span>}
            <div className="muted usage-line">{sessionUsageText(session, now)}</div>
          </section>
          {standings.length > 0 && (
            <section className="details-group limits" aria-label="Subscription limits">
              {standings.map((standing) => (
                <LimitRow key={standing.label} standing={standing} now={now} />
              ))}
            </section>
          )}
        </Popover>
      )}
    </span>
  );
}

function sessionUsageText(session: Session, now: number): string {
  const { usage } = session;
  return `${formatTokens(usage?.tokens ?? 0)} tokens · ${formatCost(usage?.reportedCost ?? 0, !!usage?.costUnknown)} so far · ${formatDuration(workingMs(session, now))} working`;
}

function LimitRow({ standing, now }: { standing: LimitStanding; now: number }) {
  const dates = useDates();
  return (
    <section className="limit" aria-label={standing.label}>
      <div className="limit-top">
        <span>{standing.label}</span>
        <span className={`tech ${paceClass(standing)}`}>{wholePercent(standing.used)}% used</span>
      </div>
      <LimitMeter standing={standing} />
      <div className="limit-sub">
        <span className={paceClass(standing)}>{paceText(standing, dates.upcoming(standing.runsOutAt ?? now, now))}</span>
        <span className="muted">
          Resets {dates.upcoming(standing.resetsAt, now)} · in {untilText(standing.resetsAt - now)}
        </span>
      </div>
    </section>
  );
}

function paceText(standing: LimitStanding, runsOut: string): string {
  if (standing.left === 0) return 'Used up';
  return standing.runsOutAt === undefined ? 'On pace' : `Runs out ~${runsOut}`;
}

function untilText(ms: number): string {
  if (ms < DAY) return formatDuration(Math.max(1, Math.round(ms / MINUTE)) * MINUTE);
  const hours = Math.round(ms / HOUR);
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days}d ${hours % 24}h` : `${days}d`;
}

function LimitMeter({ standing, decorative }: { standing: LimitStanding; decorative?: boolean }) {
  const left = wholePercent(standing.left);
  const timeLeft = wholePercent(standing.timeLeft);
  const described = `${left}% left, ${timeLeft}% of the time left`;
  const meter = decorative
    ? { 'aria-hidden': true }
    : { role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': left, 'aria-valuetext': described, title: described };
  return (
    <span className={`limit-meter ${paceClass(standing)}`} {...meter}>
      <span className="fill" style={{ width: `${left}%` }} />
      <span className="tick" style={{ left: `${timeLeft}%` }} />
    </span>
  );
}

function paceClass(standing: LimitStanding): string {
  if (standing.left < 0.1) return 'limit-out';
  return standing.runsOutAt === undefined ? '' : 'limit-hot';
}
