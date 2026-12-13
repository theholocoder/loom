import { Layers } from 'lucide-react';
import type { LoomApi } from '../shared/api';
import { leadInstructionsError } from '../shared/leads';
import { TextSetting } from './SettingControls';

export const LeadIcon = Layers;

export const TAKEN_AT_NEXT_START = 'A Lead takes a change when Loom next starts its agent.';

export function LeadInstructionsSetting({ stored, placeholder, save }: { stored: string; placeholder: string; save: (api: LoomApi, instructions: string) => Promise<string> }) {
  return <TextSetting label="Lead instructions" stored={stored} multiline placeholder={placeholder} check={leadInstructionsError} save={save} />;
}
