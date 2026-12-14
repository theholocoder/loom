// The composer's prompt box, a CodeMirror editor, as the tests drive it.
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act } from '@testing-library/react';

function viewOf(prompt: Element): EditorView {
  const view = EditorView.findFromDOM(prompt as HTMLElement);
  if (!view) throw new Error('not a prompt box');
  return view;
}

/** What the prompt box holds. */
export function promptText(prompt: Element): string {
  return viewOf(prompt).state.doc.toString();
}

/** Puts `text` in the prompt box as typed, the caret at `caret`, its end by default. */
export function typeIn(prompt: Element, text: string, caret = text.length) {
  const view = viewOf(prompt);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: EditorSelection.cursor(caret), userEvent: 'input.type' }));
}

/** Types `text` where the caret is, as a key press would. */
export function typeAtCaret(prompt: Element, text: string) {
  const view = viewOf(prompt);
  act(() => view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type' }));
}

/** Selects `from` to `to` in the prompt box. */
export function selectIn(prompt: Element, from: number, to = from) {
  const view = viewOf(prompt);
  act(() => view.dispatch({ selection: EditorSelection.range(from, to) }));
}

/** The caret's offset in the prompt box. */
export function caretIn(prompt: Element): number {
  return viewOf(prompt).state.selection.main.head;
}
