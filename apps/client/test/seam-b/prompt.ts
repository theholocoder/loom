import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { act } from '@testing-library/react';

function viewOf(prompt: Element): EditorView {
  const view = EditorView.findFromDOM(prompt as HTMLElement);
  if (!view) throw new Error('not a prompt box');
  return view;
}

export function promptText(prompt: Element): string {
  return viewOf(prompt).state.doc.toString();
}

export function typeIn(prompt: Element, text: string, caret = text.length) {
  const view = viewOf(prompt);
  act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: EditorSelection.cursor(caret), userEvent: 'input.type' }));
}

export function typeAtCaret(prompt: Element, text: string) {
  const view = viewOf(prompt);
  act(() => view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.type' }));
}

export function selectIn(prompt: Element, from: number, to = from) {
  const view = viewOf(prompt);
  act(() => view.dispatch({ selection: EditorSelection.range(from, to) }));
}

export function caretIn(prompt: Element): number {
  return viewOf(prompt).state.selection.main.head;
}
