// The prompt box's text: a CodeMirror editor over the prompt's Markdown,
// showing it as it reads (bold bold, a heading bigger), continuing a list on
// Shift+Enter. What it holds is the Markdown as typed, sent as it is.
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { insertNewlineContinueMarkupCommand, markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Annotation, Compartment, EditorSelection, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, placeholder as placeholderText } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react';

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
const followed = Annotation.define<boolean>();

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
  const hint = useRef(new Compartment()).current;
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
          keymap.of([...defaultKeymap, ...historyKeymap]),
          markdown(),
          syntaxHighlighting(markdownLooks),
          EditorView.lineWrapping,
          editable.of(editability()),
          attributes.of(contentAttributes()),
          hint.of(placeholderText(placeholder)),
          EditorView.updateListener.of((update) => {
            if (update.transactions.some((transaction) => transaction.annotation(followed))) return;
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
      annotations: followed.of(true),
    });
  }, [value]);

  useEffect(() => {
    view.current!.dispatch({ effects: [editable.reconfigure(editability()), attributes.reconfigure(contentAttributes()), hint.reconfigure(placeholderText(placeholder))] });
  }, [disabled, label, placeholder, controls, activeDescendant]);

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
