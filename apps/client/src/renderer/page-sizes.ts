import { Maximize, Monitor, Scan, Smartphone } from 'lucide-react';
import type { PageSize } from '../shared/browser';
import { useApi, useTopic } from './api';
import type { ContextMenuSection } from './ContextMenu';

const PHONE: PageSize = { width: 390, height: 844 };
const DESKTOP: PageSize = { width: 1280, height: 800 };

const same = (one: PageSize | undefined, other: PageSize | undefined) => one?.width === other?.width && one?.height === other?.height;
const named = (name: string, { width, height }: PageSize) => `${name}, ${width} × ${height}`;

export function usePageSizes(sessionId: number): ContextMenuSection {
  const api = useApi();
  const page = useTopic('browserPage', { sessionId });
  if (!page || page.problem) return [];
  const { size: current } = page;
  const choice = (label: string, icon: typeof Scan, size?: PageSize) => ({
    label,
    icon,
    chosen: same(size, current),
    run: () => void api.invoke('browser.resize', { id: sessionId, ...(size && { size }) }).catch((error: unknown) => console.warn('could not resize the page:', error)),
  });
  const custom = current && ![PHONE, DESKTOP].some((size) => same(size, current));
  return [choice('Fill the Panel', Maximize), choice(named('Phone', PHONE), Smartphone, PHONE), choice(named('Desktop', DESKTOP), Monitor, DESKTOP), ...(custom ? [choice(named('Custom', current), Scan, current)] : [])];
}
