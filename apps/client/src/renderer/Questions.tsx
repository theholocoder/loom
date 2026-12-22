import { MessageCircleQuestionMark, ShieldQuestionMark, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { fieldProblem, isBlank } from '../shared/answers';
import type { Answer, AnswerValue, AskingSubagent, QuestionField, QuestionState, TranscriptItem, TrustState } from '../shared/api';
import { ErrorAlert, useAction } from './action';
import { sessionDraft, useDraftPart, useDropDraftPart } from './drafts';

type Question = Extract<TranscriptItem, { kind: 'question' }>;
type Trust = Extract<TranscriptItem, { kind: 'trust' }>;

const QUESTION_STATES: Record<QuestionState, string | undefined> = { asked: undefined, answered: 'Answered', dismissed: 'Dismissed', expired: 'No longer asked' };
const TRUST_STATES: Record<TrustState, string | undefined> = { asked: undefined, trusted: 'Trusted', untrusted: 'Not trusted', expired: 'No longer asked' };

export function AskCard({
  label,
  icon,
  title,
  asked,
  chip,
  state,
  count,
  from,
  onKeyDown,
  children,
}: {
  label: string;
  icon: ReactNode;
  title: string;
  asked: boolean;
  chip?: string;
  state?: string;
  count?: string;
  from?: ReactNode;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLElement>) => void;
  children: ReactNode;
}) {
  const fromSession = from !== undefined;
  const own = asked && !fromSession;
  return (
    <div className="tools">
      <div
        className={`tool ask${asked ? ' question' : ''}`}
        role="group"
        aria-label={label}
        tabIndex={asked ? -1 : undefined}
        data-asked={own || undefined}
        data-sessions-ask={fromSession || undefined}
        onKeyDown={onKeyDown}
      >
        {from}
        <div className="tool-head">
          {icon}
          <span className="name grow">{title}</span>
          {chip && <span className="chip ask-chip">{chip}</span>}
          {state && <span className="chip">{state}</span>}
          {count && <span className="muted">{count}</span>}
        </div>
        <div className="tool-body">{children}</div>
      </div>
    </div>
  );
}

export function SubagentHint({ subagent }: { subagent?: AskingSubagent }) {
  return subagent ? <p className="muted ask-hint">{`From Subagent ${subagent.description}`}</p> : null;
}

type TextField = Extract<QuestionField, { type: 'text' }>;

export function QuestionCard({ item, label = 'Question', from }: { item: Question; label?: string; from?: ReactNode }) {
  const asked = item.state === 'asked';
  return (
    <AskCard label={label} icon={<MessageCircleQuestionMark className="sm" />} title={item.message || wordingOf(item, stepsOf(item.fields)[0], 0).title} asked={asked} state={QUESTION_STATES[item.state]} from={from}>
      <SubagentHint subagent={item.subagent} />
      {asked ? <p className="muted ask-hint">Answer below.</p> : item.answer && <AnswerSummary fields={item.fields} answer={item.answer} />}
    </AskCard>
  );
}

const flowPart = (itemId: number | undefined) => `question:${itemId}`;
const typedPart = (itemId: number) => `question-typed:${itemId}`;

export function useDropSettledQuestions(sessionId: number, items: TranscriptItem[]): void {
  const drop = useDropDraftPart();
  useEffect(() => {
    for (const item of items) {
      if (item.kind !== 'question' || item.state === 'asked') continue;
      drop(sessionDraft(sessionId), flowPart(item.id));
      drop(sessionDraft(sessionId), typedPart(item.id));
    }
  }, [sessionId, items]);
}

interface TypedAnswer {
  stepKey: string;
  text: string;
}

export function QuestionCardInPlace({ sessionId, item, label, from, onAnswer }: { sessionId: number; item: Question; label: string; from: ReactNode; onAnswer: (itemId: number, answer: Answer | null) => Promise<void> }) {
  const [typed, setTyped] = useDraftPart<TypedAnswer>(sessionDraft(sessionId), typedPart(item.id));
  const typedFor = (key: string | undefined) => (typed && typed.stepKey === key ? typed.text : '');
  const items = useMemo(() => [item], [item]);
  useDropSettledQuestions(sessionId, items);
  const { panel, freeAnswer, stepKey, onTyped, onKeyDown } = useQuestionPanel(sessionId, item.state === 'asked' ? item : undefined, onAnswer, typedFor);
  if (!panel || stepKey === undefined) return <QuestionCard item={item} label={label} from={from} />;
  const text = typedFor(stepKey);
  const send = async () => {
    if (freeAnswer && text.trim() && (await freeAnswer.send(text.trim()))) setTyped(undefined);
  };
  return (
    <AskCard label={label} icon={<MessageCircleQuestionMark className="sm" />} title={panel.title} count={panel.count} asked from={from} onKeyDown={(event) => onKeyDown(event.nativeEvent, event.currentTarget)}>
      <SubagentHint subagent={item.subagent} />
      <form
        ref={panel.ref}
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {panel.body}
        {freeAnswer && (
          <input
            className="ask-free-answer"
            type="text"
            aria-label="Your answer"
            placeholder={freeAnswer.placeholder}
            value={text}
            onChange={(event) => {
              setTyped({ stepKey, text: event.target.value });
              onTyped(event.target.value);
            }}
          />
        )}
        {panel.buttons}
      </form>
    </AskCard>
  );
}

interface Step {
  main: QuestionField;
  free?: TextField;
}

function stepsOf(fields: QuestionField[]): Step[] {
  const steps: Step[] = [];
  for (const field of fields) {
    const owner =
      field.type === 'text' ? steps.find((s) => (s.main.type === 'select' || s.main.type === 'multiselect') && !s.free && `${s.main.key}_custom` === field.key) : undefined;
    if (owner && field.type === 'text') owner.free = field;
    else steps.push(field.type === 'text' ? { main: field, free: field } : { main: field });
  }
  return steps;
}

const fieldsOf = ({ main, free }: Step): QuestionField[] => (free && free !== main ? [main, free] : [main]);

function singleAnswer(step: Step): boolean {
  return step.main.type === 'select' || step.main.type === 'boolean' || step.main.type === 'text';
}

type Draft = Record<string, AnswerValue | undefined>;

function valueOf(field: QuestionField, value: AnswerValue | undefined): AnswerValue | undefined {
  return field.type === 'number' && typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
}

function stepProblem(step: Step, draft: Draft): string | undefined {
  for (const field of fieldsOf(step)) {
    const value = valueOf(field, draft[field.key]);
    if (isBlank(value)) continue;
    if (typeof value === 'number' && Number.isNaN(value)) return `"${field.title ?? field.key}" isn't a number.`;
    const problem = fieldProblem({ ...field, required: false }, value);
    if (problem) return problem;
  }
  return undefined;
}

function canLeave(step: Step, draft: Draft): boolean {
  const answered = fieldsOf(step).some((f) => !isBlank(draft[f.key]));
  return !stepProblem(step, draft) && (answered || !fieldsOf(step).some((f) => f.required));
}

function answerOf(fields: QuestionField[], draft: Draft): Answer {
  const answer: Answer = {};
  for (const field of fields) {
    const value = valueOf(field, draft[field.key]);
    if (!isBlank(value)) answer[field.key] = value;
  }
  return answer;
}

const isAnswered = (step: Step, draft: Draft) => fieldsOf(step).some((field) => !isBlank(draft[field.key]));

function answerShown(step: Step, draft: Draft): string {
  return fieldsOf(step)
    .flatMap((field) => {
      const value = draft[field.key];
      return isBlank(value) ? [] : [display(field, value)];
    })
    .join(', ');
}

const nameOf = ({ main }: Step) => main.title ?? main.key;
const hasChoices = ({ main }: Step) => main.type === 'select' || main.type === 'multiselect' || main.type === 'boolean';
const labelOf = (step: Step) => (hasChoices(step) || step.main.required ? nameOf(step) : `${nameOf(step)} (optional)`);

function wordingOf(item: Question, step: Step | undefined, at: number): { title: string; notes: string[] } {
  if (!step) return { title: item.message || 'Question', notes: [] };
  const { description } = step.main;
  const message = at === 0 ? item.message : '';
  if (hasChoices(step) && description) return { title: description, notes: message && message !== description ? [message] : [] };
  const label = labelOf(step);
  const title = message || label;
  return { title, notes: [label, description ?? ''].filter((note) => note && note !== title) };
}

interface Flow {
  at: number;
  draft: Draft;
  fieldClears: number;
}

const freshFlow = (item: Question | undefined): Flow => ({
  at: 0,
  fieldClears: 0,
  draft: Object.fromEntries((item?.fields ?? []).map((f) => [f.key, f.type === 'number' && f.default !== undefined ? String(f.default) : f.default])),
});

interface FreeAnswer {
  placeholder: string;
  send(text: string): Promise<boolean>;
}

export interface QuestionPanel {
  ref: (root: HTMLElement | null) => void;
  title: string;
  count?: string;
  body: ReactNode;
  buttons: ReactNode;
}

export function QuestionHead({ panel }: { panel: QuestionPanel }) {
  return (
    <>
      <div className="ask-head">
        <MessageCircleQuestionMark className="sm" />
        <h3 className="grow">{panel.title}</h3>
        {panel.count && <span className="muted">{panel.count}</span>}
      </div>
      <div className="ask-body">{panel.body}</div>
    </>
  );
}

const TEXT_ENTRY = 'input:not([type="radio"], [type="checkbox"]), textarea, select, [contenteditable="true"]';

function digitOf(event: KeyboardEvent): number | undefined {
  // By physical key: AZERTY's unshifted 1 types &.
  const digit = /^Digit([1-9])$/.exec(event.code)?.[1] ?? /^[1-9]$/.exec(event.key)?.[0];
  return digit === undefined ? undefined : Number(digit);
}

function answerByKey(event: KeyboardEvent, panel: HTMLElement, answered: boolean): void {
  const { target } = event;
  if (!(target instanceof Element) || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === 'Enter') {
    if (event.repeat && target.matches('.ask-buttons button')) event.preventDefault();
    if (!panel.contains(target) || !target.matches('.ask-step input')) return;
    event.preventDefault();
    if (answered && !event.repeat && !event.shiftKey) panel.querySelector<HTMLButtonElement>('.ask-buttons .primary')?.click();
    return;
  }
  const digit = digitOf(event);
  if (digit === undefined || event.repeat || target.matches(TEXT_ENTRY)) return;
  const choice = panel.querySelectorAll<HTMLInputElement>('.ask-choice input')[digit - 1];
  if (!choice) return;
  event.preventDefault();
  choice.focus();
  choice.click();
}

export function useQuestionPanel(
  sessionId: number,
  item: Question | undefined,
  onAnswer: (itemId: number, answer: Answer | null) => Promise<void>,
  typedFor: (stepKey: string) => string,
): { panel?: QuestionPanel; freeAnswer?: FreeAnswer; stepKey?: string; onTyped: (text: string) => void; onKeyDown: (event: KeyboardEvent, within?: HTMLElement | null) => void } {
  const [kept, keep] = useDraftPart<Flow>(sessionDraft(sessionId), flowPart(item?.id));
  const { busy, error, setError, run } = useAction();
  useEffect(() => setError(undefined), [item?.id]);
  const root = useRef<HTMLElement>(null);
  const ref = useCallback((element: HTMLElement | null) => void (root.current = element), []);
  const flow = kept ?? freshFlow(item);
  const steps = item ? stepsOf(item.fields) : [];
  const step = steps[flow.at];
  const shownStep = useRef({ itemId: item?.id, at: flow.at });
  useEffect(() => {
    const was = shownStep.current;
    shownStep.current = { itemId: item?.id, at: flow.at };
    if (!item || was.itemId !== item.id || was.at === flow.at) return;
    const panel = root.current?.closest<HTMLElement>('[tabindex="-1"]');
    const focused = document.activeElement;
    if (!panel || !step) return;
    if (!hasChoices(step)) return panel.querySelector<HTMLElement>('.ask-step input[type="number"], [role="textbox"], .ask-free-answer')?.focus();
    const elsewhere = focused && focused !== document.body && !panel.contains(focused);
    if (elsewhere || focused?.matches('button:enabled')) return;
    const wentBack = flow.at < was.at;
    ((wentBack && panel.querySelector<HTMLElement>('.ask-choice input:checked')) || panel).focus();
  }, [item?.id, flow.at]);
  if (!item) return { onTyped: () => {}, onKeyDown: () => {} };
  const last = flow.at + 1 >= steps.length;

  const respond = (answer: Answer | null, onRefused?: () => void) =>
    run(async () => {
      try {
        await onAnswer(item.id, answer);
      } catch (refusal) {
        if (shownStep.current.itemId !== item.id) return;
        onRefused?.();
        throw refusal;
      }
    });
  const showStep = (at: number, draft = flow.draft, fieldClears = flow.fieldClears) => {
    setError(undefined);
    keep({ at, draft, fieldClears });
  };
  const leaveStep = (draft: Draft, { fromField = false } = {}) => {
    if (!last) return showStep(flow.at + 1, draft);
    keep({ ...flow, draft });
    void respond(answerOf(item.fields, draft), fromField ? () => keep({ ...flow, draft, fieldClears: flow.fieldClears + 1 }) : undefined);
  };
  const edit = (values: Draft) => showStep(flow.at, { ...flow.draft, ...values });
  const replacesChoice = !!step?.free && step.main !== step.free && singleAnswer(step);
  const pickOverField = (values: Draft) => showStep(flow.at, { ...flow.draft, ...values }, replacesChoice ? flow.fieldClears + 1 : flow.fieldClears);

  const problem = step && stepProblem(step, flow.draft);
  const stepKey = `${item.id}:${flow.at}:${flow.fieldClears}`;
  const takesTyped = !!step?.free && !busy && typedFor(stepKey).trim() !== '';
  const goBackTo = (at: number) =>
    takesTyped && step?.free ? showStep(at, { ...flow.draft, [step.free.key]: typedFor(stepKey).trim() }, flow.fieldClears + 1) : showStep(at);
  const { title, notes } = wordingOf(item, step, flow.at);
  const answered = steps.filter((each) => isAnswered(each, flow.draft) || (each === step && takesTyped)).length;
  const sendLabel = steps.length < 2 ? 'Answer' : answered === 0 ? 'Send no answers' : `Send ${answered} ${answered === 1 ? 'answer' : 'answers'}`;
  const recap = last ? steps.slice(0, flow.at).flatMap((each, at) => (isAnswered(each, flow.draft) ? [{ at, name: nameOf(each), answer: answerShown(each, flow.draft) }] : [])) : [];
  const panel: QuestionPanel = {
    ref,
    title,
    count: steps.length > 1 ? `${flow.at + 1} of ${steps.length}` : undefined,
    body: (
      <>
        {notes.map((note) => (
          <p key={note} className="muted ask-note">
            {note}
          </p>
        ))}
        {step && <StepBody step={step} draft={flow.draft} disabled={busy} onEdit={edit} onPick={pickOverField} />}
      </>
    ),
    buttons: (
      <div className="ask-foot">
        {problem && (
          <p className="ask-problem" role="status">
            {problem}
          </p>
        )}
        <ErrorAlert error={error} />
        <div className="ask-buttons">
          <button type="button" disabled={busy} onClick={(event) => event.detail < 2 && void respond(null)}>
            Dismiss
          </button>
          <div className="ask-recap" role={recap.length ? 'group' : undefined} aria-label={recap.length ? 'Your earlier answers' : undefined}>
            {recap.map(({ at, name, answer }) => (
              <span key={at} className="ask-recap-answer">
                <span className="muted">{`${name}: `}</span>
                <button type="button" className="link" aria-label={`Change ${name}: ${answer}`} title={answer} disabled={busy} onClick={() => goBackTo(at)}>
                  {answer}
                </button>
              </span>
            ))}
          </div>
          {flow.at > 0 && (
            <button type="button" disabled={busy} onClick={() => goBackTo(flow.at - 1)}>
              Back
            </button>
          )}
          <button
            className="primary"
            type={takesTyped ? 'submit' : 'button'}
            disabled={busy || (!takesTyped && step && !canLeave(step, flow.draft))}
            onClick={(event) => {
              const doubleClicked = event.detail > 1;
              if (doubleClicked) event.preventDefault();
              else if (!takesTyped) leaveStep(flow.draft);
            }}
          >
            {last ? sendLabel : 'Next'}
          </button>
        </div>
      </div>
    ),
  };
  const free = step?.free;
  const freeAnswer: FreeAnswer | undefined =
    free && !busy
      ? {
          placeholder: `${free.description ?? (step.main === free ? 'Type your answer' : 'Type your own answer')}…`,
          send: async (text) => {
            const wrong = fieldProblem({ ...free, required: false }, text);
            if (wrong) {
              setError(wrong);
              return false;
            }
            const draft = { ...flow.draft, [free.key]: text, ...(replacesChoice ? { [step.main.key]: undefined } : {}) };
            if (canLeave(step, draft)) leaveStep(draft, { fromField: true });
            else showStep(flow.at, draft, flow.fieldClears + 1);
            return true;
          },
        }
      : undefined;
  const onTyped = (text: string) => {
    if (replacesChoice && text.trim() && !isBlank(flow.draft[step.main.key])) edit({ [step.main.key]: undefined });
  };
  const onKeyDown = (event: KeyboardEvent, within: HTMLElement | null = root.current) => within && answerByKey(event, within, !!step && isAnswered(step, flow.draft));
  return { panel, freeAnswer, stepKey, onTyped, onKeyDown };
}

function StepBody({ step, draft, disabled, onEdit, onPick }: { step: Step; draft: Draft; disabled: boolean; onEdit: (values: Draft) => void; onPick: (values: Draft) => void }) {
  const id = useId();
  const { main, free } = step;
  const value = draft[main.key];
  const own = free && free !== main ? draft[free.key] : undefined;
  const title = nameOf(step);
  let body: ReactNode;
  switch (main.type) {
    case 'select':
    case 'boolean': {
      const options = main.type === 'select' ? main.options : [{ value: true, label: 'Yes' }, { value: false, label: 'No' }];
      body = (
        <div className="ask-choices" role="radiogroup" aria-label={title}>
          {options.map((option, index) => (
            <Choice
              key={String(option.value)}
              digit={index + 1}
              type="radio"
              group={id}
              label={option.label}
              description={'description' in option ? option.description : undefined}
              checked={value === option.value}
              disabled={disabled}
              onPick={() => onPick({ [main.key]: option.value, ...(free ? { [free.key]: undefined } : {}) })}
            />
          ))}
        </div>
      );
      break;
    }
    case 'multiselect': {
      const chosen = Array.isArray(value) ? value : [];
      body = (
        <div className="ask-choices" role="group" aria-label={title}>
          {main.options.map((option, index) => (
            <Choice
              key={option.value}
              digit={index + 1}
              type="checkbox"
              group={id}
              label={option.label}
              description={option.description}
              checked={chosen.includes(option.value)}
              disabled={disabled}
              onPick={() => onEdit({ [main.key]: chosen.includes(option.value) ? chosen.filter((v) => v !== option.value) : [...chosen, option.value] })}
            />
          ))}
        </div>
      );
      break;
    }
    case 'number':
      body = (
        <input
          id={id}
          aria-label={title}
          type="number"
          step={main.integer ? 1 : 'any'}
          min={main.minimum}
          max={main.maximum}
          value={typeof value === 'string' ? value : ''}
          disabled={disabled}
          onChange={(e) => onEdit({ [main.key]: e.target.value })}
        />
      );
      break;
    case 'text':
      body = typeof value === 'string' && value.trim() ? <YourAnswer text={value} disabled={disabled} onRemove={() => onEdit({ [main.key]: undefined })} /> : null;
      break;
  }
  return (
    <div className="ask-step">
      {body}
      {free && free !== main && typeof own === 'string' && own.trim() && <YourAnswer text={own} disabled={disabled} onRemove={() => onEdit({ [free.key]: undefined })} />}
    </div>
  );
}

function Choice({ digit, type, group, label, description, checked, disabled, onPick }: { digit: number; type: 'radio' | 'checkbox'; group: string; label: string; description?: string; checked: boolean; disabled: boolean; onPick: () => void }) {
  const describedBy = useId();
  return (
    <label className={`ask-choice${checked ? ' checked' : ''}`}>
      <input
        type={type}
        name={group}
        aria-label={label}
        aria-describedby={description ? describedBy : undefined}
        checked={checked}
        disabled={disabled}
        onChange={onPick}
      />
      <span className="ask-choice-text">
        <span className="ask-choice-label">{label}</span>
        {description && (
          <span className="muted" id={describedBy}>
            {description}
          </span>
        )}
      </span>
      {digit <= 9 && <kbd aria-hidden="true">{digit}</kbd>}
    </label>
  );
}

function YourAnswer({ text, disabled, onRemove }: { text: string; disabled: boolean; onRemove: () => void }) {
  return (
    <p className="ask-hint ask-own">
      <span className="muted">Your answer: </span>
      <b>{text}</b>
      <button type="button" className="icon-btn" aria-label="Remove your answer" title="Remove your answer" disabled={disabled} onClick={onRemove}>
        <X className="sm" />
      </button>
    </p>
  );
}

function AnswerSummary({ fields, answer }: { fields: QuestionField[]; answer: Answer }) {
  const shown = fields.filter((f) => answer[f.key] !== undefined);
  return (
    <dl className="ask-answer">
      {shown.map((field) => (
        <div key={field.key}>
          <dt>{field.title ?? field.key}</dt>
          <dd>{display(field, answer[field.key]!)}</dd>
        </div>
      ))}
    </dl>
  );
}

function display(field: QuestionField, value: AnswerValue): string {
  const label = (v: string) => (field.type === 'select' || field.type === 'multiselect' ? (field.options.find((o) => o.value === v)?.label ?? v) : v);
  if (Array.isArray(value)) return value.map(label).join(', ');
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return typeof value === 'string' ? label(value) : String(value);
}

export function TrustCard({ item, project, onTrust }: { item: Trust; project?: string; onTrust: (trusted: boolean) => Promise<void> }) {
  const asked = item.state === 'asked';
  const { busy, error, run } = useAction();
  const answer = (trusted: boolean) => run(() => onTrust(trusted));
  return (
    <AskCard label="Trust request" icon={<ShieldQuestionMark className="sm" />} title="Trust this Project?" asked={asked} state={TRUST_STATES[item.state]}>
      {item.message && <p className="ask-message">{item.message}</p>}
      {asked && (
        <>
          <p className="muted ask-hint">{`Loom remembers your answer for ${project ?? 'this Project'}: its other Sessions won't ask again.`}</p>
          <ErrorAlert error={error} />
          <div className="opts">
            <button className="primary" type="button" disabled={busy} onClick={() => void answer(true)}>
              Trust
            </button>
            <button type="button" disabled={busy} onClick={() => void answer(false)}>
              Don't trust
            </button>
          </div>
        </>
      )}
    </AskCard>
  );
}
