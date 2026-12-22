import { CircleCheckBig, CirclePause, MessageCircleQuestionMark, MessageSquareWarning, OctagonX, Pause, ShieldAlert, TriangleAlert, type LucideIcon } from 'lucide-react';
import type { WaitingReason } from '../shared/api';

export const WAITING = {
  finished: { label: 'Finished', icon: CircleCheckBig },
  stopped: { label: 'Stopped', icon: Pause },
  question: { label: 'Asked a question', beforeDetail: 'Asked', icon: MessageCircleQuestionMark },
  approval: { label: 'Needs approval', icon: ShieldAlert },
  stuck: { label: 'Stuck', icon: TriangleAlert },
  error: { label: 'Error', icon: OctagonX },
  interrupted: { label: 'Interrupted', icon: CirclePause },
  feedback: { label: 'Feedback', icon: MessageSquareWarning },
} satisfies Record<Exclude<WaitingReason, 'unsaved-work'>, { label: string; beforeDetail?: string; icon: LucideIcon }>;
