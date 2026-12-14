import { useEffect } from 'react';
import type { Session } from '../shared/api';
import { useTopic } from './api';
import { useToast } from './Toast';

export function useAgentRecoveredToasts(open: (session: Session) => void) {
  const recovery = useTopic('agentRecovered');
  const sessions = useTopic('sessions');
  const toast = useToast();
  useEffect(() => {
    if (!recovery) return;
    const session = sessions?.find((s) => s.id === recovery.sessionId);
    if (!session) return;
    toast.show({ message: `${recovery.agent} had moved: Loom found it again and started “${session.title}”.`, action: { label: 'Open', run: () => open(session) } });
  }, [recovery]);
}
