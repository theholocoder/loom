import { BookOpen, CalendarDays, Check, Clock, Coins, Gauge, type LucideIcon } from 'lucide-react';
import { useRef, type MouseEvent } from 'react';
import { SUBSCRIPTION_LIMIT_KEYS, type Project, type Session, type SubscriptionLimit, type SubscriptionLimitKey, type SubscriptionLimits, type UsageChipLimit } from '../shared/api';
import { DAY, HOUR, MINUTE } from '../shared/dates';
import { useApi, useTopic } from './api';
import { addToContextMenu, type ContextMenuItem } from './ContextMenu';
import { formatCost, formatDuration, formatTokens } from './Dashboard';
import { useDates } from './dates';
import { contextPercent } from './ModelPicker';
import { DetailsRow } from './DetailsRow';
import { GlanceChip, useChipAnchor } from './GlanceStrip';
import { useNow } from './now';
import { Popover } from './Popover';

const USAGE_MAX_HEIGHT = 520;

interface LimitKind {
  label: string;
  tag: string;
  span: number;
  Icon: LucideIcon;
}

const LIMIT_KINDS: Record<SubscriptionLimitKey, LimitKind> = {
  fiveHour: { label: '5-hour limit', tag: '5h', span: 5 * HOUR, Icon: Clock },
  weekly: { label: 'Weekly limit', tag: 'wk', span: 7 * DAY, Icon: CalendarDays },
  fableWeekly: { label: 'Fable weekly limit', tag: 'fable', span: 7 * DAY, Icon: CalendarDays },
};

interface LimitStanding {
  key: SubscriptionLimitKey;
  label: string;
  tag: string;
  used: number;
  left: number;
  timeLeft: number;
  resetsAt: number;
  runsOutAt?: number;
}

function standingsAt(reported: SubscriptionLimits, now: number): LimitStanding[] {
  return SUBSCRIPTION_LIMIT_KEYS.flatMap((key) => {
    const limit = reported[key];
    return limit && limit.resetsAt > now ? [standingOf(key, limit, now)] : [];
  });
}

function standingOf(key: SubscriptionLimitKey, { used, resetsAt }: SubscriptionLimit, now: number): LimitStanding {
  const { label, tag, span } = LIMIT_KINDS[key];
  const remaining = resetsAt - now;
  const elapsed = span - remaining;
  const runsOutAt = used >= 1 ? now : used > 0 && elapsed > 0 ? now + ((1 - used) * elapsed) / used : undefined;
  return {
    key,
    label,
    tag,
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

function shownLimit(standings: LimitStanding[], chosen: UsageChipLimit): LimitStanding | undefined {
  return (chosen === 'auto' ? undefined : standings.find((standing) => standing.key === chosen)) ?? tightestOf(standings);
}

const LIMIT_CHOICES: { choice: UsageChipLimit; label: string }[] = [
  { choice: 'auto', label: 'Closest to running out' },
  ...SUBSCRIPTION_LIMIT_KEYS.map((key) => ({ choice: key, label: LIMIT_KINDS[key].label })),
];

function useStandings(session: Session, project: Project | undefined, now: number): LimitStanding[] {
  const reported = useTopic('subscriptionLimits');
  const environmentId = project?.checkout.environmentId;
  const ours = reported?.find((limits) => limits.agent === session.agent && limits.environmentId === environmentId);
  return ours ? standingsAt(ours, now) : [];
}

export function UsageChip({ session, project, open, onToggle }: { session: Session; project: Project | undefined; open: boolean; onToggle: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const anchor = useChipAnchor('usage', trigger);
  const dates = useDates();
  const now = Math.max(useNow(), Date.now());
  const standings = useStandings(session, project, now);
  const { context } = session;
  const percent = context ? contextPercent(context) : undefined;
  const api = useApi();
  const chosen = useTopic('settings')?.usageChipLimit ?? 'auto';
  const shown = shownLimit(standings, chosen);
  const contextLabel = context ? `Context ${percent}% used` : 'Context not reported yet';
  const label = shown ? `${contextLabel} · ${shown.label} ${wholePercent(shown.left)}% left` : contextLabel;
  const tip = [
    context ? `Context ${percent}%: ${formatTokens(context.used)} of ${formatTokens(context.size)} tokens` : 'Context not reported yet',
    sessionUsageText(session, now),
    ...standings.map((standing) => `${standing.label}: ${wholePercent(standing.left)}% left, resets ${dates.upcoming(standing.resetsAt, now)}`),
  ].join('\n');
  const choose = (limit: UsageChipLimit) => {
    api.invoke('settings.set', { usageChipLimit: limit }).catch((error: unknown) => console.error('could not pick the limit the usage chip shows:', error));
  };
  const onContextMenu = (event: MouseEvent) => {
    if (standings.length === 0) return;
    const items: ContextMenuItem[] = LIMIT_CHOICES.map(({ choice, label: name }) => ({
      label: name,
      ...(choice === chosen ? { icon: Check } : {}),
      disabled: choice !== 'auto' && !standings.some((standing) => standing.key === choice),
      run: () => choose(choice),
    }));
    addToContextMenu(event, items);
  };
  return (
    <GlanceChip id="usage" onContextMenu={onContextMenu}>
      <button ref={trigger} type="button" title={tip} aria-label={label} aria-description={tip} aria-haspopup="dialog" aria-expanded={open} onClick={onToggle}>
        <Gauge className="sm" />
        <span className="meter" aria-hidden="true">
          <span style={{ width: `${percent ?? 0}%` }} />
        </span>
        <span className="tech">{percent === undefined ? '–' : `${percent}%`}</span>
        {shown && (
          <span className="g-limit">
            <span className="limit-tag">{shown.tag}</span>
            <LimitMeter standing={shown} decorative />
            <span className={`tech ${paceClass(shown)}`}>{wholePercent(shown.left)}%</span>
          </span>
        )}
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" label="Usage" className="details" maxHeight={USAGE_MAX_HEIGHT} onClose={onToggle}>
          <h4 tabIndex={-1} data-autofocus>
            <Gauge className="sm" />
            Usage
          </h4>
          <ul className="details-list">
            <ContextRow context={context} />
            {standings.map((standing) => (
              <LimitRow key={standing.key} standing={standing} now={now} />
            ))}
            <TokensRow session={session} now={now} />
          </ul>
        </Popover>
      )}
    </GlanceChip>
  );
}

function ContextRow({ context }: { context: Session['context'] }) {
  if (!context) return <DetailsRow label="Context" Icon={BookOpen} title="Context" facts="Not reported yet" />;
  const { used, size } = context;
  const percent = contextPercent(context);
  return (
    <DetailsRow label="Context" Icon={BookOpen} title="Context" facts={`${formatTokens(used)} of ${formatTokens(size)} tokens`}>
      <div className="details-gauge">
        <span className="tech">{percent}% used</span>
        <span className="meter" role="meter" aria-label="Context used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} title={`${wholeNumber.format(used)} of ${wholeNumber.format(size)} tokens`}>
          <span style={{ width: `${percent}%` }} />
        </span>
      </div>
    </DetailsRow>
  );
}

function TokensRow({ session, now }: { session: Session; now: number }) {
  const subagents = useTopic('subagents', { sessionId: session.id }) ?? [];
  const subagentTokens = subagents.reduce((sum, subagent) => sum + (subagent.tokens ?? 0), 0);
  const facts = [...(subagentTokens > 0 ? [`${formatTokens(subagentTokens)} by Subagents`] : []), ...costAndTime(session, now)];
  return <DetailsRow label="Tokens" Icon={Coins} title={tokensText(session)} facts={facts.join(' · ')} />;
}

function sessionUsageText(session: Session, now: number): string {
  return [tokensText(session), ...costAndTime(session, now)].join(' · ');
}

function tokensText(session: Session): string {
  return `${formatTokens(session.usage?.tokens ?? 0)} tokens`;
}

function costAndTime(session: Session, now: number): string[] {
  const { reportedCost = 0, costUnknown = false } = session.usage ?? {};
  const cost = reportedCost > 0 || !costUnknown ? [`${formatCost(reportedCost, costUnknown)} so far`] : [];
  return [...cost, `${formatDuration(workingMs(session, now))} working`];
}

function LimitRow({ standing, now }: { standing: LimitStanding; now: number }) {
  const dates = useDates();
  return (
    <DetailsRow
      label={standing.label}
      Icon={LIMIT_KINDS[standing.key].Icon}
      title={standing.label}
      facts={
        <>
          <span className={paceClass(standing)}>{paceText(standing, dates.upcoming(standing.runsOutAt ?? now, now))}</span>
          {' · '}
          <span title={`in ${untilText(standing.resetsAt - now)}`}>resets {dates.upcoming(standing.resetsAt, now)}</span>
        </>
      }
    >
      <div className="details-gauge">
        <span className={`tech ${paceClass(standing)}`}>{wholePercent(standing.left)}% left</span>
        <LimitMeter standing={standing} />
      </div>
    </DetailsRow>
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

const wholeNumber = new Intl.NumberFormat('en');

function workingMs(session: Session, now: number): number {
  const since = session.status === 'working' ? session.usage?.workingSince : undefined;
  return (session.usage?.workingMs ?? 0) + (since === undefined ? 0 : Math.max(0, now - since));
}
