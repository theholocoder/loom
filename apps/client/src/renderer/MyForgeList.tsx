import { MessagesSquare, Plus, RotateCw, Search, SlidersHorizontal } from 'lucide-react';
import { Fragment, useId, useRef, useState, type ReactNode } from 'react';
import { accountKey, FORGE_LIST_SORTS, type Either, type ForgeAccount, type ForgeAccountFailure, type ForgeListSort, type Project, type Session } from '../shared/api';
import { ErrorAlert } from './action';
import { useTopic } from './api';
import { useDates } from './dates';
import { useRead } from './forge-read';
import { useNow } from './now';
import { groupsOf, itemKey, projectOf, type ForgeItem } from './my-forge-items';
import { Popover, Select } from './Popover';
import { NoProjectAvatar, ProjectAvatar } from './ProjectAvatar';
import { ProjectGroup, type GroupedScreen } from './ProjectGroup';
import { useShownProjects } from './shown-projects';

export interface MyForgeListing<T extends ForgeItem> {
  accounts: ForgeAccount[];
  failures: ForgeAccountFailure[];
  items: T[];
}

export function MyForgeList<T extends ForgeItem>({
  screen,
  title,
  noun,
  load,
  sort,
  onSort,
  shown,
  tabs,
  filters,
  row,
  detail,
}: {
  screen: GroupedScreen;
  title: string;
  noun: { one: string; a: string; many: string };
  load: () => Promise<MyForgeListing<T>>;
  sort: ForgeListSort;
  onSort: (sort: ForgeListSort) => void;
  shown: (items: T[], search: string) => T[];
  tabs?: (items: T[], search: string) => ReactNode;
  filters: (listed: MyForgeListing<T> | undefined) => ReactNode;
  row: (item: T) => ReactNode;
  detail: (item: T) => ReactNode;
}) {
  const [search, setSearch] = useState('');
  const [generation, setGeneration] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string>();
  const refresh = () => setGeneration((n) => n + 1);
  const { value: listed, loading, error } = useRead(load, [generation]);
  const projects = useShownProjects() ?? [];
  const groupByProject = useTopic('settings')?.groupByProject ?? false;
  const items = listed ? shown(listed.items, search) : [];
  const selected = listed?.items.find((item) => itemKey(item) === selectedKey);

  const rows = (list: T[]) => (
    <ul>
      {list.map((item) => {
        const project = projectOf(item, projects);
        return (
          <li key={itemKey(item)}>
            <button type="button" className={itemKey(item) === selectedKey ? 'my-row on' : 'my-row'} aria-pressed={itemKey(item) === selectedKey} onClick={() => setSelectedKey(itemKey(item))}>
              {project ? (
                <span title={project.name}>
                  <ProjectAvatar project={project} size={AVATAR_SIZE} />
                </span>
              ) : (
                <NoProjectAvatar name={item.repository.split('/')[0]!} size={AVATAR_SIZE} />
              )}
              <span className="my-row-text">{row(item)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="dash my-list-page">
      <div className="row">
        <h1>{title}</h1>
      </div>
      <div className="dash-filters my-tools">
        <label className="my-search">
          <Search className="sm" aria-hidden />
          <input type="search" placeholder="Search" aria-label={`Search ${noun.many}`} value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <Select<ForgeListSort> label="Sort" variant="compact" value={sort} options={Object.entries(FORGE_LIST_SORTS).map(([value, label]) => ({ value: value as ForgeListSort, label }))} onChange={onSort} />
        {filters(listed)}
        <button className="icon-btn refresh" type="button" title="Refresh" aria-label="Refresh" aria-busy={loading || undefined} disabled={loading} onClick={refresh}>
          <RotateCw />
        </button>
      </div>
      <ErrorAlert error={error && `Couldn't read your ${noun.many}: ${error}`}>
        {' '}
        <button type="button" className="link" onClick={refresh}>
          Retry
        </button>
      </ErrorAlert>
      {listed?.failures.map((failure) => (
        <ErrorAlert key={accountKey({ ...failure, user: failure.user ?? '' })} error={`Couldn't read the ${noun.many} of ${failure.user ?? 'your account'} on ${failure.host}: ${failure.error}`}>
          {' '}
          <button type="button" className="link" onClick={refresh}>
            Retry
          </button>
        </ErrorAlert>
      ))}
      <div className="my-split">
        <div className="my-items">
          {listed && listed.items.length > 0 && tabs?.(listed.items, search)}
          {!listed ? (
            loading && (
              <p className="muted" role="status">
                Reading your {noun.many}…
              </p>
            )
          ) : listed.accounts.length === 0 && listed.failures.length === 0 ? (
            <div className="empty">
              <p>Loom found no GitHub or GitLab account signed in.</p>
              <p className="muted">
                Sign in with <code>gh auth login</code> or <code>glab auth login</code>, then refresh.
              </p>
            </div>
          ) : items.length === 0 ? (
            <p className="muted empty">{listed.items.length === 0 ? `No open ${noun.many}.` : `No ${noun.one} matches.`}</p>
          ) : groupByProject ? (
            groupsOf(items, projects).map((group) => (
              <ProjectGroup key={group.key} screen={screen} group={group.key} name={group.name} count={group.items.length}>
                {rows(group.items)}
              </ProjectGroup>
            ))
          ) : (
            rows(items)
          )}
        </div>
        <div className="my-detail">{selected ? <Fragment key={itemKey(selected)}>{detail(selected)}</Fragment> : <p className="muted empty">Select {noun.a} to see it here.</p>}</div>
      </div>
    </div>
  );
}

const AVATAR_SIZE = 24;

export interface ItemState {
  label: string;
  icon: ReactNode;
  tone: 'tone-passed' | 'tone-failed' | 'tone-pending' | 'muted';
}

export function ItemRow({ item, reference, state, about }: { item: ForgeItem; reference: string; state: ItemState; about: string[] }) {
  const dates = useDates();
  const now = useNow();
  return (
    <>
      <span className="my-row-line">
        <span className="my-row-title ellipsis" title={item.title}>
          {item.title}
        </span>
        <time className="time" dateTime={new Date(item.updatedAt).toISOString()} title={`Updated ${dates.full(item.updatedAt)}`}>
          {dates.agoShort(item.updatedAt, now)}
        </time>
      </span>
      <span className="my-row-line muted">
        <span className="ellipsis" title={`${item.repository}${reference} by ${item.author}`}>
          {item.repository.split('/').at(-1)}
          {reference} · {item.author}
        </span>
        <span className={`my-row-state ${state.tone}`} title={about.join(' · ')}>
          {state.icon}
          {state.label}
        </span>
      </span>
    </>
  );
}

export type SessionStart = { run: () => void } | { refused: string };

export function notAProject(item: ForgeItem): SessionStart {
  return { refused: `${item.repository} isn't a Project: add it to start a Session on this.` };
}

export function ItemActions({ sessions, start, onOpenSession, forge, onOpenForge, error }: { sessions: Session[]; start: SessionStart; onOpenSession: (session: Session) => void; forge: string; onOpenForge: () => void; error: string | undefined }) {
  const starts = 'run' in start;
  const opensFirst = !starts || sessions.some((session) => session.status !== 'archived');
  const openSession = <OpenSession sessions={sessions} primary={opensFirst} onOpenSession={onOpenSession} />;
  return (
    <footer className="mr-foot">
      {opensFirst && openSession}
      {starts && (
        <button type="button" className={opensFirst ? undefined : 'primary'} onClick={start.run}>
          <Plus className="sm" />
          Start Session
        </button>
      )}
      {!opensFirst && openSession}
      <button type="button" onClick={onOpenForge}>
        Open on {forge}
      </button>
      {!starts && <p className="muted no-start">{start.refused}</p>}
      <ErrorAlert error={error} />
    </footer>
  );
}

function OpenSession({ sessions, primary, onOpenSession }: { sessions: Session[]; primary: boolean; onOpenSession: (session: Session) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [only] = sessions;
  if (!only) return null;
  const className = primary ? 'primary' : undefined;
  if (sessions.length === 1) {
    return (
      <button type="button" className={className} onClick={() => onOpenSession(only)}>
        <MessagesSquare className="sm" />
        Open Session
      </button>
    );
  }
  return (
    <>
      <button ref={trigger} type="button" className={className} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MessagesSquare className="sm" />
        Open Session…
      </button>
      {open && (
        <Popover anchor={trigger} role="menu" label="Sessions linking it" onClose={() => setOpen(false)}>
          {sessions.map((session) => (
            <button
              key={session.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenSession(session);
              }}
            >
              {session.title}
              {session.status === 'archived' && <span className="muted"> · Archived</span>}
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}

export function toggled<T>(list: T[], value: T, on: boolean): T[] {
  return on ? [...list, value] : list.filter((item) => item !== value);
}

export function FiltersButton({ active, onClear, children }: { active: number; onClear: () => void; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} type="button" className="pick select select-compact" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <SlidersHorizontal className="sm" aria-hidden />
        <b>{active ? `Filters (${active})` : 'Filters'}</b>
      </button>
      {open && (
        <Popover anchor={trigger} role="dialog" label="Filters" className="my-filters" maxHeight={520} onClose={() => setOpen(false)}>
          {children}
          <button type="button" className="link" disabled={!active} onClick={onClear}>
            Clear filters
          </button>
        </Popover>
      )}
    </>
  );
}

export function PlaceFilters({ items, accounts, projects, hiddenGroups, hiddenAccounts, onChange }: { items: ForgeItem[] | undefined; accounts: ForgeAccount[]; projects: Project[]; hiddenGroups: string[]; hiddenAccounts: string[]; onChange: (part: { hiddenGroups?: string[]; hiddenAccounts?: string[] }) => void }) {
  const groups = groupsOf(items ?? [], projects);
  return (
    <>
      {groups.length > 0 && (
        <Checks<string>
          legend="Project"
          choices={Object.fromEntries(groups.map(({ key, name }) => [key, name]))}
          chosen={groups.map(({ key }) => key).filter((key) => !hiddenGroups.includes(key))}
          onToggle={(key, on) => onChange({ hiddenGroups: toggled(hiddenGroups, key, !on) })}
        />
      )}
      {accounts.length > 0 && (
        <Checks<string>
          legend="Forge account"
          choices={Object.fromEntries(accounts.map((account) => [accountKey(account), `${account.user} on ${account.host}`]))}
          chosen={accounts.map(accountKey).filter((key) => !hiddenAccounts.includes(key))}
          onToggle={(key, on) => onChange({ hiddenAccounts: toggled(hiddenAccounts, key, !on) })}
        />
      )}
    </>
  );
}

export function Checks<T extends string>({ legend, choices, chosen, onToggle }: { legend: string; choices: Record<T, string>; chosen: T[]; onToggle: (value: T, on: boolean) => void }) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      {(Object.entries(choices) as [T, string][]).map(([value, label]) => (
        <label key={value}>
          <input type="checkbox" checked={chosen.includes(value)} onChange={(event) => onToggle(value, event.target.checked)} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

const EITHER: Record<Either, string> = { any: 'Any', yes: 'Yes', no: 'No' };

export function EitherChoice({ legend, value, onChange }: { legend: string; value: Either; onChange: (value: Either) => void }) {
  const name = useId();
  return (
    <fieldset className="either">
      <legend>{legend}</legend>
      {(Object.entries(EITHER) as [Either, string][]).map(([choice, label]) => (
        <label key={choice}>
          <input type="radio" name={name} checked={value === choice} onChange={() => onChange(choice)} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

export function useView<V>(stored: V, save: (part: Partial<V>) => Promise<unknown>, what: string): [V, (part: Partial<V>) => void] {
  const [changed, setChanged] = useState<V>();
  const view = changed ?? stored;
  const change = (part: Partial<V>) => {
    setChanged({ ...view, ...part });
    save(part).catch((e: unknown) => console.error(`could not keep ${what}' sort and filters:`, e));
  };
  return [view, change];
}
