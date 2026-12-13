import { Layers } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { LoomApi, Session } from '../shared/api';
import { leadInstructionsError } from '../shared/leads';
import { useTopic } from './api';
import { TextSetting } from './SettingControls';
import { useToast } from './Toast';

export const LeadIcon = Layers;

export const TAKEN_AT_NEXT_START = 'A Lead takes a change when Loom next starts its agent.';

export function LeadInstructionsSetting({ stored, placeholder, save }: { stored: string; placeholder: string; save: (api: LoomApi, instructions: string) => Promise<string> }) {
  return <TextSetting label="Lead instructions" stored={stored} multiline placeholder={placeholder} check={leadInstructionsError} save={save} />;
}

export function useStartedByLeads(open: (session: Session) => void) {
  const sessions = useTopic('sessions');
  const toast = useToast();
  const known = useRef<Set<number>>(undefined);
  useEffect(() => {
    if (!sessions) return;
    const before = known.current;
    known.current = new Set(sessions.map((s) => s.id));
    if (!before) return;
    const started = sessions.filter((s) => s.leadId !== undefined && !before.has(s.id));
    if (started.length === 0) return;
    const leads = new Set(started.map((s) => s.leadId));
    const lead = leads.size === 1 ? sessions.find((s) => s.id === started[0]!.leadId) : undefined;
    const who = lead ? `“${lead.title}”` : leads.size === 1 ? 'A Lead' : 'Leads';
    const only = started.length === 1 ? started[0] : undefined;
    toast.show({
      message: `${who} started ${only ? `“${only.title}”` : `${started.length} Sessions`}.`,
      ...(only && { action: { label: 'Open', run: () => open(only) } }),
    });
  }, [sessions]);
}
