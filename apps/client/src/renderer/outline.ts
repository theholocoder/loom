import type { TranscriptItem } from '../shared/api';
import { startedByNotifications } from '../shared/nested-sessions';
import { plainText } from '../shared/plain-text';
import { withoutReplyQuote } from '../shared/quotes';
import { answerOf, turnsOf, workedMsOf } from './turns';

type Prompt = Extract<TranscriptItem, { kind: 'user' }>;

export interface PromptedTurn {
  prompt: Prompt;
  items: TranscriptItem[];
}

export interface OutlinedTurn {
  itemId: number;
  at?: number;
  asked: string;
  answered: string;
  workedMs?: number;
}

export function promptedTurns(items: TranscriptItem[]): PromptedTurn[] {
  return turnsOf(items).flatMap((turn) => {
    const [first] = turn;
    return first?.kind === 'user' && !startedByNotifications(first) ? [{ prompt: first, items: turn }] : [];
  });
}

export function outlined({ prompt, items }: PromptedTurn): OutlinedTurn {
  const answer = answerOf(items);
  const said = answer.find((item) => item.kind === 'agent' && item.text.trim() !== '');
  return {
    itemId: prompt.id,
    at: prompt.at,
    asked: askedIn(prompt),
    answered: said?.kind === 'agent' ? firstLine(said.text) : '',
    workedMs: workedMsOf(items, answer),
  };
}

function askedIn({ text, attachments, userCommands }: Prompt): string {
  if (text.trim()) return firstLine(withoutReplyQuote(text));
  if (attachments?.length) return attachments.map((file) => file.name).join(', ');
  return userCommands?.length === 1 ? '1 command result' : `${userCommands?.length ?? 0} command results`;
}

function firstLine(markdown: string): string {
  const lineOf = (text: string) => text.split('\n').find((line) => line.trim() !== '')?.trim();
  return lineOf(plainText(markdown)) ?? lineOf(markdown) ?? '';
}
