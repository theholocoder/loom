import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { Project, Session } from '../shared/api';
import { useRemovedProjectIds } from './Archive';
import { inboxOrder, placedWhereItWas, projectOf, useSidebarCommand, type SidebarCommand } from './Inbox';
import { ProjectAvatar } from './ProjectAvatar';
import { CardStatus, cardStatusOf } from './SessionCardContent';
import { SessionHoverCard, useHoverCard, type HoverCardOpeners } from './SessionHoverCard';
import { useSessionMenu } from './SessionMenu';
import { useDraftedSessionIds } from './Sessions';
import { emptySidebarList, sidebarItem, sidebarList, useSidebarKeys } from './sidebar-keys';
import { useToast } from './Toast';
import { UnreadDot } from './UnreadDot';

export interface RailSessionsProps {
  sessions: Session[];
  projectsWithRemoved: Project[];
  groupByProject: boolean;
  selectedId: number | undefined;
  onSelect: (session: Session) => void;
  focusAtUnfold: RefObject<HTMLElement | undefined>;
  command: SidebarCommand | undefined;
  onCommandDone: () => void;
}

export function RailSessions({ sessions, projectsWithRemoved, groupByProject, selectedId, onSelect, focusAtUnfold, command, onCommandDone }: RailSessionsProps) {
  const keys = useSidebarKeys();
  useLayoutEffect(() => {
    const rail = keys.current!;
    return () => {
      const focused = document.activeElement;
      focusAtUnfold.current = focused instanceof HTMLElement && rail.contains(focused) ? focused : undefined;
    };
  }, []);
  const commandDialog = useSidebarCommand(sessions, command, onCommandDone);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const inbox = inboxOrder(sessions.map(placedWhereItWas), projectsWithRemoved, groupByProject).map((s) => byId.get(s.id)!);
  const open = selectedId === undefined ? undefined : byId.get(selectedId);
  const openApart = open && !inbox.includes(open) ? open : undefined;
  const drafted = useDraftedSessionIds();
  const removedIds = useRemovedProjectIds();
  const scroller = useRef<HTMLDivElement>(null);
  const { card, close, onScroll, openers } = useHoverCard(scroller);
  const carded = card && byId.get(card.sessionId);
  const avatar = (session: Session) => (
    <RailSession key={session.id} session={session} project={projectOf(session.projectId, projectsWithRemoved)} selected={session.id === selectedId} onSelect={onSelect} cardOpeners={openers(session.id)} onCloseCard={close} />
  );
  return (
    <div ref={keys} className="side-lists">
      {commandDialog}
      <div className="rail-sessions" {...sidebarList('Rail')}>
        {inbox.length > 0 && (
          <div role="list" aria-label="Inbox" className="rail-inbox" ref={scroller} onScroll={onScroll}>
            {inbox.map(avatar)}
          </div>
        )}
        {openApart && (
          <div role="list" aria-label="Open Session" className="rail-open">
            {avatar(openApart)}
          </div>
        )}
        {inbox.length === 0 && !openApart && (
          <div className="sr-only" {...emptySidebarList}>
            Nothing needs you right now.
          </div>
        )}
      </div>
      {card && carded && (
        <SessionHoverCard
          anchor={card.anchor}
          session={carded}
          project={projectOf(carded.projectId, projectsWithRemoved)}
          projectRemoved={removedIds.has(carded.projectId)}
          drafted={carded.id !== selectedId && drafted.has(carded.id)}
        />
      )}
    </div>
  );
}

interface RailSessionProps {
  session: Session;
  project: Project;
  selected: boolean;
  onSelect: (session: Session) => void;
  cardOpeners: HoverCardOpeners;
  onCloseCard: () => void;
}

function RailSession({ session, project, selected, onSelect, cardOpeners, onCloseCard }: RailSessionProps) {
  const toast = useToast();
  const menu = useSessionMenu(session, (message) => toast.show({ message, failed: true }));
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) button.current?.scrollIntoView?.({ block: 'nearest' });
  }, [selected]);
  return (
    <div role="listitem">
      <button
        ref={button}
        type="button"
        className="rail-session"
        {...sidebarItem(`session-${session.id}`)}
        aria-label={session.title}
        aria-description={`${cardStatusOf(session).label}, ${project.name}`}
        aria-current={selected ? 'true' : undefined}
        {...cardOpeners}
        onClick={() => {
          onCloseCard();
          onSelect(session);
        }}
        onContextMenu={(event) => {
          onCloseCard();
          menu.onContextMenu(event);
        }}
      >
        <span className="av-badged">
          <ProjectAvatar project={project} size={26} />
          <span className="av-status">
            <CardStatus session={session} />
          </span>
          {session.unread && <UnreadDot />}
        </span>
      </button>
      {menu.dialogs}
    </div>
  );
}
