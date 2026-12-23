import { ChevronRight } from 'lucide-react';
import { createContext, useContext, useState, type ReactNode } from 'react';
import { sidebarItem } from './sidebar-keys';
import { UnreadDot } from './UnreadDot';

export type GroupedScreen = 'inbox' | 'issues' | 'merge-requests';

export interface FoldedGroups {
  isFolded(screen: GroupedScreen, group: string): boolean;
  setFolded(screen: GroupedScreen, group: string, folded: boolean): void;
}

export function useFoldedGroupsStore(): FoldedGroups {
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const keyOf = (screen: GroupedScreen, group: string) => `${screen} ${group}`;
  return {
    isFolded: (screen, group) => folded.has(keyOf(screen, group)),
    setFolded: (screen, group, fold) =>
      setFolded((was) => {
        const key = keyOf(screen, group);
        if (was.has(key) === fold) return was;
        const next = new Set(was);
        if (fold) next.add(key);
        else next.delete(key);
        return next;
      }),
  };
}

const FoldedGroupsContext = createContext<FoldedGroups | undefined>(undefined);

export const FoldedGroupsProvider = FoldedGroupsContext.Provider;

export function ProjectGroup({ screen, group, name, count, unread = false, children }: { screen: GroupedScreen; group: string; name: string; count: number; unread?: boolean; children: ReactNode }) {
  const groups = useContext(FoldedGroupsContext);
  if (!groups) throw new Error('ProjectGroup needs a FoldedGroupsProvider: the App gives one.');
  const folded = groups.isFolded(screen, group);
  return (
    <section className="project-group" aria-label={name}>
      <h2>
        <button type="button" {...sidebarItem(`group-${group}`)} aria-expanded={!folded} onClick={() => groups.setFolded(screen, group, !folded)}>
          <ChevronRight className={`sm chev${folded ? '' : ' open'}`} aria-hidden="true" />
          <span className="grow ellipsis">{name}</span>
          {folded && unread && <UnreadDot />}
          {folded && <span>{count}</span>}
        </button>
      </h2>
      {!folded && children}
    </section>
  );
}
