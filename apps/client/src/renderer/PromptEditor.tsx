// The prompt box's text: a CodeMirror editor over the prompt's Markdown,
// showing it as it reads (bold bold, struck through struck), continuing a list on
// Shift+Enter. What it holds is the Markdown as typed, sent as it is.
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { insertNewlineContinueMarkupCommand, markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Annotation, Compartment, Transaction, EditorSelection, EditorState, Prec, StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, keymap, placeholder as placeholderText, WidgetType, type DecorationSet } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { Bot, FileText, Folder, Paperclip, Sparkles, SquareSlash, type LucideIcon } from 'lucide-react';
import { createElement, useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { promptTokens, type KnownTokens, type PromptToken, type PromptTokenKind } from './prompt-tokens';

/** What the composer does to the prompt box's text. */
export interface PromptHandle {
  focus(): void;
  hasFocus(): boolean;
  /** The selection, as offsets in the prompt. */
  selection(): { start: number; end: number };
  /** Puts `text` in place of `from` to `to`, the caret after it, as typing would: undo takes it back. */
  replace(from: number, to: number, text: string): void;
  /** Puts `text` in place of the selection, as `replace` does. */
  replaceSelection(text: string): void;
}

/** A change made to follow `value`, not typed: not reported back. */
const fromOutside = Annotation.define<boolean>();

/** CodeMirror's own keys, but for those Loom has for itself: Ctrl+I shows the Session's details, Escape leaves the prompt. */
const editingKeys = defaultKeymap.filter(({ key }) => key !== 'Mod-i' && key !== 'Escape');

/** How the prompt's Markdown shows as it is typed. */
const markdownLooks = HighlightStyle.define([
  { tag: tags.strong, class: 'md-strong' },
  { tag: tags.emphasis, class: 'md-em' },
  { tag: tags.strikethrough, class: 'md-strike' },
  { tag: tags.heading, class: 'md-heading' },
  { tag: tags.monospace, class: 'md-code' },
  { tag: [tags.link, tags.url], class: 'md-link' },
  { tag: tags.quote, class: 'md-quote' },
  { tag: [tags.processingInstruction, tags.contentSeparator, tags.labelName], class: 'md-mark' },
]);

const PILL_ICONS: Record<PromptTokenKind, LucideIcon> = { skill: Sparkles, command: SquareSlash, subagent: Bot, file: FileText, folder: Folder, attachment: Paperclip };
/** Each pill's icon, as markup: the widget is plain DOM. */
const pillIcons = Object.fromEntries(Object.entries(PILL_ICONS).map(([kind, icon]) => [kind, renderToStaticMarkup(createElement(icon, { className: 'sm', 'aria-hidden': true }))])) as Record<PromptTokenKind, string>;

/** A skill, command, Subagent, file, folder or attachment named in the prompt, shown as a pill: its icon and name. */
class Pill extends WidgetType {
  constructor(readonly token: PromptToken) {
    super();
  }
  override eq(other: Pill) {
    return other.token.kind === this.token.kind && other.token.text === this.token.text;
  }
  toDOM() {
    const pill = document.createElement('span');
    pill.className = 'prompt-pill';
    pill.dataset.kind = this.token.kind;
    pill.title = this.token.text;
    pill.innerHTML = pillIcons[this.token.kind];
    pill.append(this.token.label);
    return pill;
  }
}

const setKnown = StateEffect.define<KnownTokens>();

/** The pills, each one piece: the caret steps over it, and Backspace or Delete takes it whole. */
function pills(known: KnownTokens): Extension {
  const knownField = StateField.define<KnownTokens>({
    create: () => known,
    update: (value, transaction) => transaction.effects.reduce((was, effect) => (effect.is(setKnown) ? effect.value : was), value),
  });
  /** The pills in the prompt; the word the menu completes is one only if it already was, its text unchanged, so that Backspace still takes it whole. */
  const decorate = (state: EditorState, before?: DecorationSet) => {
    const { completing } = state.field(knownField);
    const wasPill = (token: PromptToken) => {
      let was = false;
      before?.between(token.from, token.to, (from, to, { spec }) => {
        if (from === token.from && to === token.to && (spec.widget as Pill).token.text === token.text) was = true;
      });
      return was;
    };
    const tokens = promptTokens(state.doc.toString(), state.field(knownField)).filter((token) => token.from !== completing || wasPill(token));
    return Decoration.set(tokens.map((token) => Decoration.replace({ widget: new Pill(token) }).range(token.from, token.to)));
  };
  const field = StateField.define<DecorationSet>({
    create: (state) => decorate(state),
    update: (value, transaction) => (transaction.docChanged || transaction.effects.some((effect) => effect.is(setKnown)) ? decorate(transaction.state, value.map(transaction.changes)) : value),
    provide: (self) => [EditorView.decorations.from(self), EditorView.atomicRanges.of((view) => view.state.field(self))],
  });
  return [knownField, field];
}

/**
 * The prompt's text, following `value` and reporting each change to it.
 * `caret` is where the caret goes when `value` changes from outside, as
 * when the prompt is cleared or a draft comes back. `onKeyDown` and
 * `onPaste` see each key and paste first, and have it to themselves by
 * preventing its default.
 */
export function PromptEditor({
  ref,
  value,
  caret,
  label,
  placeholder,
  disabled,
  known,
  controls,
  activeDescendant,
  onChange,
  onCaret,
  onKeyDown,
  onPaste,
  onFocus,
  onBlur,
}: {
  ref: Ref<PromptHandle>;
  value: string;
  caret: number;
  label: string;
  placeholder: string;
  disabled: boolean;
  /** What the pills are known from: a change to it should be a new object. */
  known: KnownTokens;
  controls?: string;
  activeDescendant?: string;
  onChange: (value: string, caret: number) => void;
  onCaret: (caret: number) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onPaste: (event: ClipboardEvent) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(null);
  const handlers = useRef({ onChange, onCaret, onKeyDown, onPaste, onFocus, onBlur });
  handlers.current = { onChange, onCaret, onKeyDown, onPaste, onFocus, onBlur };
  const editable = useRef(new Compartment()).current;
  const attributes = useRef(new Compartment()).current;
  const placeholderSlot = useRef(new Compartment()).current;
  const contentAttributes = () =>
    EditorView.contentAttributes.of({
      'aria-label': label,
      'aria-placeholder': placeholder,
      ...(disabled ? { 'aria-disabled': 'true' } : {}),
      ...(controls ? { 'aria-controls': controls } : {}),
      ...(activeDescendant ? { 'aria-activedescendant': activeDescendant } : {}),
    });
  const editability = () => [EditorView.editable.of(!disabled), EditorState.readOnly.of(disabled)];

  useLayoutEffect(() => {
    const created = new EditorView({
      parent: parent.current!,
      state: EditorState.create({
        doc: value,
        selection: EditorSelection.cursor(Math.min(caret, value.length)),
        extensions: [
          Prec.highest(
            EditorView.domEventHandlers({
              keydown: (event) => {
                handlers.current.onKeyDown(event);
                return event.defaultPrevented;
              },
              paste: (event) => {
                handlers.current.onPaste(event);
                return event.defaultPrevented;
              },
              // Files dropped are attached by the composer, not put in as text.
              drop: (event) => !!event.dataTransfer?.files.length,
              focus: () => handlers.current.onFocus(),
              blur: () => handlers.current.onBlur(),
            }),
          ),
          Prec.high(keymap.of([{ key: 'Shift-Enter', run: insertNewlineContinueMarkupCommand({ nonTightLists: false }) }])),
          history(),
          keymap.of([...editingKeys, ...historyKeymap]),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(markdownLooks),
          pills(known),
          EditorView.lineWrapping,
          editable.of(editability()),
          attributes.of(contentAttributes()),
          placeholderSlot.of(placeholderText(placeholder)),
          EditorView.updateListener.of((update) => {
            if (update.transactions.some((transaction) => transaction.annotation(fromOutside))) return;
            const head = update.state.selection.main.head;
            if (update.docChanged) handlers.current.onChange(update.state.doc.toString(), head);
            else if (update.selectionSet) handlers.current.onCaret(head);
          }),
        ],
      }),
    });
    view.current = created;
    return () => {
      created.destroy();
      view.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const current = view.current!;
    if (current.state.doc.toString() === value) return;
    current.dispatch({
      changes: { from: 0, to: current.state.doc.length, insert: value },
      selection: EditorSelection.cursor(Math.min(caret, value.length)),
      annotations: [fromOutside.of(true), Transaction.addToHistory.of(false)],
    });
  }, [value]);

  useEffect(() => {
    view.current!.dispatch({ effects: [editable.reconfigure(editability()), attributes.reconfigure(contentAttributes()), placeholderSlot.reconfigure(placeholderText(placeholder))] });
  }, [disabled, label, placeholder, controls, activeDescendant]);

  useEffect(() => {
    view.current!.dispatch({ effects: setKnown.of(known) });
  }, [known]);

  useImperativeHandle(ref, () => handle(view), []);

  return <div ref={parent} className={`prompt${disabled ? ' disabled' : ''}`} />;
}

function handle(view: { current: EditorView | null }): PromptHandle {
  const replace = (from: number, to: number, text: string) => {
    const current = view.current;
    if (!current) return;
    current.dispatch({ changes: { from, to, insert: text }, selection: EditorSelection.cursor(from + text.length), userEvent: 'input', scrollIntoView: true });
  };
  return {
    focus: () => view.current?.focus(),
    hasFocus: () => !!view.current?.hasFocus,
    selection: () => {
      const main = view.current?.state.selection.main;
      return { start: main?.from ?? 0, end: main?.to ?? 0 };
    },
    replace,
    replaceSelection: (text) => {
      const current = view.current;
      if (!current) return;
      current.focus();
      const { from, to } = current.state.selection.main;
      replace(from, to, text);
    },
  };
}
