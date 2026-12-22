import type { QuestionField, Session, TranscriptItem } from '../../shared/api';
import type { NewItem } from './transcripts';

const MAX_LENGTH = 200;

export type AskCard = Extract<NewItem, { kind: 'question' | 'trust' | 'approval' }> | Extract<TranscriptItem, { kind: 'question' | 'trust' | 'approval' }>;

export function askedBy(card: AskCard): Pick<Session, 'waitingReason' | 'asks'> {
  const asks = oneLine(card.kind === 'approval' ? card.detail : card.kind === 'trust' ? card.message : questionText(card.message, card.fields[0]));
  return { waitingReason: card.kind === 'approval' ? 'approval' : 'question', asks: asks || undefined };
}

function questionText(message: string, first: QuestionField | undefined): string {
  const offersChoices = first?.type === 'select' || first?.type === 'multiselect' || first?.type === 'boolean';
  return (offersChoices && first.description) || message || first?.title || first?.key || '';
}

function oneLine(text: string): string {
  const line = text.slice(0, MAX_LENGTH * 2).replace(/\s+/g, ' ').trim();
  return line.length > MAX_LENGTH ? `${line.slice(0, MAX_LENGTH - 1).trimEnd()}…` : line;
}
