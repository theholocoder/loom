// The usage dashboard: tokens, reported cost and outcomes across this
// machine's Sessions and the agents' use outside Loom over 7, 30 or 90 days,
// as main computes them.
import { Coins, DatabaseZap, GitMerge, Info, Receipt, Timer, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { mergeRequestRef, USAGE_RANGES, type Project, type Session, type SessionOutcome, type TopSession, type UsageCost, type UsageDashboard, type UsageRange, type UsagePlace } from '../shared/api';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { useDates } from './dates';
import { RemovedTag } from './Archive';
import { ModelName } from './ModelPicker';
import { projectColor } from './ProjectAvatar';
import { ErrorAlert } from './action';

const OUTCOME_LABEL: Record<SessionOutcome, string> = { merged: 'Merged', closed: 'Closed', archived: 'Archived', open: 'Open' };

const MEASURES = ['Tokens', 'Cost'] as const;
type Measure = (typeof MEASURES)[number];

export function Dashboard({ onOpenSession }: { onOpenSession: (session: Session) => void }) {
  const api = useApi();
  const projectsTopic = useTopic('projects');
  const projects = projectsTopic ?? [];
  const sessions = useTopic('sessions') ?? [];
  const stored = useTopic('settings')?.dashboardRange ?? 7;
  const [picked, setPicked] = useState<UsageRange>();
  const days = picked ?? stored;
  const pickRange = (range: UsageRange) => {
    setPicked(range);
    api.invoke('settings.setDashboardRange', { days: range }).catch((error: unknown) => console.error('could not keep the range the Dashboard shows:', error));
  };
  const [measure, setMeasure] = useState<Measure>('Tokens');
  const [data, setData] = useState<UsageDashboard>();
  const [error, setError] = useState<string>();
  const usage = useTopic('usage');
  const revision = usage?.revision ?? 0;
  // Worked out again whenever a Session's status changes, as runs end and Sessions are archived.
  const changed = sessions.reduce((latest, s) => Math.max(latest, s.updatedAt), 0);
  const offDashboard = projectsTopic
    ?.filter((p) => p.offDashboard)
    .map((p) => p.id)
    .join();

  useEffect(() => {
    api.invoke('usage.read').catch(() => {});
  }, [api]);

  useEffect(() => {
    if (offDashboard === undefined) return;
    let current = true;
    setError(undefined);
    api.invoke('usage.dashboard', { days }).then(
      (value) => current && setData(value),
      (e: unknown) => current && setError((e as Error).message),
    );
    return () => {
      current = false;
    };
  }, [api, days, changed, revision, offDashboard]);

  const colorOf = (place: UsagePlace) => (place.color ? projectColor({ color: place.color }) : 'var(--muted)');
  const shown = data?.days === days ? data : undefined;

  return (
    <div className="dash dashboard">
      <div className="row">
        <h1>Dashboard</h1>
        <span className="grow" />
        <span className="muted" style={{ fontSize: 12 }} role="status">
          {usage?.counting ? 'Counting usage from the agents’ records…' : 'Loom’s Sessions and your own runs of the agents, on this machine'}
        </span>
      </div>
      <div className="dash-filters">
        <Choices label="Range" options={USAGE_RANGES} value={days} labelOf={(range) => `${range} days`} onChange={pickRange} />
      </div>
      <ErrorAlert error={error} />
      {shown && <Content data={shown} projects={projects} sessions={sessions} colorOf={colorOf} measure={measure} onMeasure={setMeasure} onOpenSession={onOpenSession} />}
    </div>
  );
}

function Content({
  data,
  projects,
  sessions,
  colorOf,
  measure,
  onMeasure,
  onOpenSession,
}: {
  data: UsageDashboard;
  projects: Project[];
  sessions: Session[];
  colorOf: (place: UsagePlace) => string;
  measure: Measure;
  onMeasure: (measure: Measure) => void;
  onOpenSession: (session: Session) => void;
}) {
  const { mix } = data;
  const perProject = byProject(data, new Set(projects.filter((p) => p.offDashboard).map((p) => p.id)));
  const mixParts = [
    { label: 'cache read', value: mix.cacheRead, color: 'var(--accent)' },
    { label: 'input', value: mix.input, color: 'color-mix(in srgb, var(--accent) 65%, var(--panel))' },
    { label: 'cache write', value: mix.cacheWrite, color: 'color-mix(in srgb, var(--accent) 45%, var(--panel))' },
    { label: 'output', value: mix.output, color: 'color-mix(in srgb, var(--accent) 30%, var(--panel))' },
    { label: 'reasoning', value: mix.reasoning, color: 'color-mix(in srgb, var(--accent) 18%, var(--panel))' },
  ];
  const outcomes = [
    { label: 'Merged', value: data.outcomes.merged, color: 'var(--ok)' },
    { label: 'Closed', value: data.outcomes.closed, color: 'var(--muted)' },
    { label: 'Archived, no Merge request', value: data.outcomes.archived, color: 'var(--muted)' },
    { label: 'Open', value: data.outcomes.open, color: 'var(--work)' },
    { label: 'Stuck at least once', value: data.outcomes.stuck, color: 'var(--err)' },
  ];
  return (
    <>
      <div className="tiles">
        <Tile icon={Coins} label="Tokens" value={formatTokens(data.tokens)} detail={`Over the last ${data.days} days`} />
        <Tile icon={Receipt} label="Cost" value={dollars(totalCost(data.cost))} detail={costSummary(data)} info={costDetail(data.cost)} />
        <Tile icon={GitMerge} label="Sessions merged" value={String(data.mergeRequestsMerged)} detail={`${data.outcomes.open} ${data.outcomes.open === 1 ? 'Session' : 'Sessions'} still open`} />
        <Tile
          icon={DatabaseZap}
          label="Cache hit rate"
          value={data.cacheHitRate === undefined ? '—' : percent(data.cacheHitRate)}
          detail="Cache reads out of all prompt tokens"
        />
        <Tile icon={Timer} label="Median agent run" value={formatDuration(data.medianRunMs)} detail="Per run, from the prompt to the reply" />
      </div>
      <div className="cards">
        <section className="card wide" aria-labelledby="dash-per-day">
          <div className="card-head">
            <h3 id="dash-per-day">Tokens per day</h3>
            <div className="legend">
              {perProject.perPlace.map((place) => (
                <span key={place.key} title={place.title}>
                  <span className="sw" style={{ background: colorOf(place) }} />
                  {place.label}
                  {place.removed && <RemovedTag />}
                </span>
              ))}
            </div>
          </div>
          {data.tokens === 0 ? <div className="empty">No usage recorded in the last {data.days} days.</div> : <DayChart data={perProject} colorOf={colorOf} />}
        </section>
        <section className="card" aria-labelledby="dash-per-project">
          <div className="card-head">
            <h3 id="dash-per-project">Tokens per Project</h3>
          </div>
          <Bars label="Tokens per Project" rows={perProject.perPlace.map((p) => ({ key: p.key, label: p.label, title: p.title, removed: p.removed, value: p.tokens, color: colorOf(p) }))} format={formatTokens} />
        </section>
        <section className="card" aria-labelledby="dash-per-model">
          <div className="card-head">
            <h3 id="dash-per-model">{measure} per model</h3>
            <span className="grow" />
            <Choices label="Show" options={MEASURES} value={measure} labelOf={String} onChange={onMeasure} />
          </div>
          {measure === 'Tokens' ? (
            <Bars label="Tokens per model" rows={data.perModel.map((m) => ({ ...modelRow(m), value: m.tokens }))} format={formatTokens} />
          ) : (
            <Bars label="Cost per model" rows={data.perModel.map((m) => ({ ...modelRow(m), value: totalCost(m.cost), text: formatCost(totalCost(m.cost), m.cost.unknownTokens > 0) })).sort((a, b) => b.value - a.value)} format={dollars} />
          )}
        </section>
        <section className="card" aria-labelledby="dash-mix">
          <div className="card-head">
            <h3 id="dash-mix">Token mix</h3>
          </div>
          {data.tokens > 0 && (
            <div className="share" aria-hidden>
              {mixParts.map((part) => (part.value > 0 ? <div key={part.label} style={{ flex: part.value, background: part.color }} /> : null))}
            </div>
          )}
          <div className="legend wrap">
            {mixParts.map((part) => (
              <span key={part.label}>
                <span className="sw" style={{ background: part.color }} />
                <span title={`${part.value.toLocaleString()} tokens`}>
                  {part.label} {percent(data.tokens ? part.value / data.tokens : 0)}
                </span>
              </span>
            ))}
          </div>
          <p className="muted" style={{ fontSize: 12.5, margin: '10px 0 0' }}>
            Cache hit rate {data.cacheHitRate === undefined ? '—' : percent(data.cacheHitRate)}
          </p>
        </section>
        <section className="card" aria-labelledby="dash-outcomes">
          <div className="card-head">
            <h3 id="dash-outcomes">Session outcomes</h3>
            <span className="muted" style={{ fontSize: 12 }}>
              of Loom’s Sessions started
            </span>
          </div>
          <Bars label="Session outcomes" rows={outcomes} format={String} />
        </section>
        <section className="card wide" aria-labelledby="dash-top">
          <div className="card-head">
            <h3 id="dash-top">Top Sessions by tokens</h3>
          </div>
          {data.topSessions.length === 0 ? (
            <div className="empty">
              {projects.some((p) => p.offDashboard) ? `No Sessions of the Projects shown on the Dashboard used tokens in the last ${data.days} days.` : `No Sessions used tokens in the last ${data.days} days.`}
            </div>
          ) : (
            <div className="table-scroll">
              <table className="data" aria-labelledby="dash-top">
                <thead>
                  <tr>
                    <th>Session</th>
                    <th>Project</th>
                    <th>Issue / Merge request</th>
                    <th>Model</th>
                    <th className="n">Tokens</th>
                    <th className="n">Cost</th>
                    <th className="n">Working time</th>
                    <th>Outcome</th>
                  </tr>
                </thead>
                <tbody>
                  {data.topSessions.map((top) => {
                    const found = sessions.find((s) => s.id === top.sessionId);
                    return (
                      <tr
                        key={top.sessionId}
                        className={found ? 'click' : undefined}
                        tabIndex={found ? 0 : undefined}
                        title={found ? 'Open this Session' : undefined}
                        onClick={found ? () => onOpenSession(found) : undefined}
                        onKeyDown={found ? (e) => e.key === 'Enter' && onOpenSession(found) : undefined}
                      >
                        <td>{top.title}</td>
                        <td>
                          {top.project}
                          {top.projectRemoved && <RemovedTag />}
                        </td>
                        <td>{references(top, projects)}</td>
                        <td>
                          <ModelName id={top.model} name={top.modelName} />
                        </td>
                        <td className="n">{formatTokens(top.tokens)}</td>
                        <td className="n">
                          <CostCell cost={top.cost} />
                        </td>
                        <td className="n">{formatDuration(top.workingMs)}</td>
                        <td>{OUTCOME_LABEL[top.outcome]}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

/** One of a few options, as a radio group: one tab stop, arrows to move. */
function Choices<T>({ label, options, value, labelOf, onChange }: { label: string; options: readonly T[]; value: T; labelOf: (option: T) => string; onChange: (option: T) => void }) {
  const group = useRef<HTMLSpanElement>(null);
  const step = (by: number) => {
    const next = options[(options.indexOf(value) + by + options.length) % options.length]!;
    onChange(next);
    group.current?.querySelectorAll('button')[options.indexOf(next)]?.focus();
  };
  return (
    <span
      ref={group}
      className="seg"
      role="radiogroup"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        step(e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1);
      }}
    >
      {options.map((option) => (
        <button key={labelOf(option)} type="button" role="radio" aria-checked={option === value} tabIndex={option === value ? 0 : -1} className={option === value ? 'on' : ''} onClick={() => onChange(option)}>
          {labelOf(option)}
        </button>
      ))}
    </span>
  );
}

function Tile({ icon: Icon, label, value, detail, info }: { icon: LucideIcon; label: string; value: string; detail: string | string[]; info?: string }) {
  const id = `tile-${label.replaceAll(' ', '-').toLowerCase()}`;
  return (
    <div className="tile" role="group" aria-labelledby={id}>
      <div className="k">
        <Icon className="sm" aria-hidden />
        <span id={id}>{label}</span>
        {info && (
          <span className="tile-info" title={info} aria-label={info} role="img">
            <Info className="sm" aria-hidden />
          </span>
        )}
      </div>
      <div className="v">{value}</div>
      <div className="d">
        {[detail].flat().map((line) => (
          <div key={line}>{line}</div>
        ))}
      </div>
    </div>
  );
}

function Bars({ label, rows, format }: { label: string; rows: Array<{ key?: string; label: string; title?: string; removed?: boolean; value: number; text?: string; color: string; tech?: boolean }>; format: (value: number) => string }) {
  if (!rows.length) return <div className="empty">Nothing yet.</div>;
  const max = Math.max(...rows.map((r) => r.value), Number.MIN_VALUE);
  return (
    <ul className="hbars" aria-label={label}>
      {rows.map((row) => (
        <li key={row.key ?? row.label} className="hbar">
          <span className={row.tech ? 'ellipsis tech' : 'ellipsis'} title={row.title ?? row.label}>
            {row.label}
            {row.removed && <RemovedTag />}
          </span>
          <span className="track" aria-hidden>
            {row.value > 0 && <span className="fill" style={{ width: `${(row.value / max) * 100}%`, background: row.color }} />}
          </span>
          <span className="val">{row.text ?? format(row.value)}</span>
        </li>
      ))}
    </ul>
  );
}

type ShownPlace = UsagePlace & { title?: string };

/** `data` with the use outside Projects, and in those kept off the Dashboard (`off`), together as "Other projects". */
function byProject(data: UsageDashboard, off: ReadonlySet<number>): Omit<UsageDashboard, 'perPlace'> & { perPlace: ShownPlace[] } {
  const isOther = (place: UsagePlace) => place.projectId === undefined || off.has(place.projectId);
  const others = data.perPlace.filter(isOther);
  if (!others.length) return data;
  const otherKeys = new Set(others.map((p) => p.key));
  const title = others.map((p) => `${p.folder ?? p.label}: ${formatTokens(p.tokens)}`).join('\n');
  return {
    ...data,
    perPlace: [...data.perPlace.filter((p) => !isOther(p)), { key: OTHER_PROJECTS, label: 'Other projects', title, tokens: others.reduce((sum, p) => sum + p.tokens, 0) }],
    perDay: data.perDay.map((day) => {
      const byPlace: Record<string, number> = {};
      for (const [key, tokens] of Object.entries(day.byPlace)) {
        const shown = otherKeys.has(key) ? OTHER_PROJECTS : key;
        byPlace[shown] = (byPlace[shown] ?? 0) + tokens;
      }
      return { ...day, byPlace };
    }),
  };
}

const OTHER_PROJECTS = 'other-projects';

/** Tokens per day as bars stacked by Project, with a tooltip per day. */
function DayChart({ data, colorOf }: { data: UsageDashboard; colorOf: (place: UsagePlace) => string }) {
  const dates = useDates();
  const W = 820;
  const H = 230;
  const L = 46;
  const B = 24;
  const T = 8;
  const n = data.perDay.length;
  const bw = (W - L) / n;
  const barW = Math.max(2, bw * 0.68);
  const max = Math.max(...data.perDay.map((d) => d.tokens), 1) * 1.08;
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const base = H - B;
  const step = Math.ceil(n / 8);
  const order = data.perPlace;
  return (
    <div className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Tokens per day by Project">
        {[0, 1, 2, 3].map((t) => {
          const v = (max / 3) * t;
          return (
            <g key={t}>
              <line className="grid" x1={L} x2={W} y1={y(v)} y2={y(v)} />
              <text x={L - 6} y={y(v) + 4} textAnchor="end">
                {formatTokens(v)}
              </text>
            </g>
          );
        })}
        {data.perDay.map((day, i) => {
          const x = L + i * bw + (bw - barW) / 2;
          let acc = 0;
          const segments = order
            .filter(({ key }) => (day.byPlace[key] ?? 0) > 0)
            .map((place) => {
              const v = day.byPlace[place.key]!;
              const top = y(acc + v);
              const height = y(acc) - top;
              acc += v;
              return <rect key={place.key} x={x} y={top} width={barW} height={Math.max(0, height - 1)} rx={1.5} fill={colorOf(place)} />;
            });
          const labelled = i % step === (n - 1) % step;
          return (
            <g key={day.day}>
              {segments}
              {labelled && (
                <text x={x + barW / 2} y={H - 8} textAnchor="middle">
                  {dates.calendarDay(day.day)}
                </text>
              )}
              <rect className="hit" x={L + i * bw} y={T} width={bw} height={base - T}>
                <title>{`${dates.calendarDay(day.day)}: ${formatTokens(day.tokens)} tokens${order
                  .filter(({ key }) => day.byPlace[key])
                  .map(({ key, label }) => `\n${label}: ${formatTokens(day.byPlace[key]!)}`)
                  .join('')}`}</title>
              </rect>
            </g>
          );
        })}
        <line className="grid" x1={L} x2={W} y1={base} y2={base} />
      </svg>
    </div>
  );
}

/** The issue and Merge request a Top Session links to, as their Forge writes them. */
function references(top: TopSession, projects: Project[]): string {
  const kind = projects.find((p) => p.id === top.projectId)?.forge.kind;
  const refs = [top.issue && `#${top.issue.number}`, top.mergeRequest && mergeRequestRef(kind, top.mergeRequest.number)].filter(Boolean);
  return refs.length ? refs.join(' · ') : '—';
}

/** A token count, short: 950, 12k, 1.2M, 3.4B. */
export function formatTokens(n: number): string {
  // Each unit from where its rounding would reach it: 999,600 is 1.0M, not 1000k.
  if (n >= 999.95e6) return `${(n / 1e9).toFixed(1)}B`;
  if (n >= 999.5e3) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 999.5) return `${Math.round(n / 1e3)}k`;
  return String(Math.round(n));
}

/** A cost in USD; with `unknown`, some of it isn't known: Unknown, or what is known + unknown. */
export function formatCost(usd: number, unknown = false): string {
  if (!unknown) return `$${usd.toFixed(2)}`;
  return usd > 0 ? `$${usd.toFixed(2)} + unknown` : 'Unknown';
}

function CostCell({ cost }: { cost: UsageCost }) {
  const billed = billedCost(cost);
  return (
    <>
      {billed}
      {cost.apiEquivalent > 0 && (
        <span className="included" title="At API prices, included in your subscription">
          {billed && ' '}≈ {dollars(cost.apiEquivalent)} included
        </span>
      )}
    </>
  );
}

function modelRow(model: UsageDashboard['perModel'][number]) {
  return { key: model.model, label: model.name ?? model.model, title: model.model, color: 'var(--accent)', tech: !model.name };
}

function totalCost(cost: UsageCost): number {
  return cost.reported + cost.estimated + cost.apiEquivalent;
}

function billedCost(cost: UsageCost): string | undefined {
  const billed = cost.reported + cost.estimated;
  if (billed === 0 && cost.unknownTokens === 0) return cost.apiEquivalent > 0 ? undefined : dollars(0);
  if (billed === 0) return 'Unknown';
  return `${cost.estimated > 0 ? '≈ ' : ''}${dollars(billed)}${cost.unknownTokens > 0 ? ' + unknown' : ''}`;
}

function costDetail(cost: UsageCost): string {
  return [
    'An estimate: what agents reported, plus what they report no cost for at Model prices.',
    cost.unknownTokens > 0 && `${formatTokens(cost.unknownTokens)} tokens of unknown cost left out, as their model has no price.`,
  ]
    .filter(Boolean)
    .join(' ');
}

function costSummary(data: UsageDashboard): string[] {
  const sessions = data.sessionsStarted + data.outsideConversationsStarted;
  const lines = [`${sessions} ${sessions === 1 ? 'session' : 'sessions'}`];
  if (data.cost.apiEquivalent > 0) lines.push(`${data.plans.join(' and ')} covers ${dollars(data.cost.apiEquivalent)}`);
  return lines;
}

function dollars(usd: number): string {
  return `$${usd.toFixed(2)}`;
}

/** A duration, short: <1s, 30s, 6m 40s, 22m, 1h 12m; a dash for none. */
export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return '—';
  const seconds = Math.round(ms / 1000);
  // Some time, too little to round to a second, isn't none.
  if (seconds === 0 && ms > 0) return '<1s';
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

/** A share as a whole percent: one above none that rounds to 0% shows as <1%, and one short of all that rounds to 100% as >99%. */
function percent(fraction: number): string {
  const rounded = Math.round(fraction * 100);
  if (rounded === 0 && fraction > 0) return '<1%';
  if (rounded === 100 && fraction < 1) return '>99%';
  return `${rounded}%`;
}
