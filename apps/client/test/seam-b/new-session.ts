import { fireEvent, screen, within } from '@testing-library/react';

export const newSessionButton = () => within(screen.getByRole('complementary', { name: 'Inbox' })).getByRole('button', { name: 'New Session' });
export const moreWaysToStart = () => screen.getByRole('button', { name: 'More ways to start' });

export const pickedProject = (pane: HTMLElement) => within(pane).getByRole('button', { name: 'Project' }).querySelector('b')?.textContent;

export function pickProject(pane: HTMLElement, name: string): void {
  fireEvent.click(within(pane).getByRole('button', { name: 'Project' }));
  fireEvent.click(within(screen.getByRole('listbox', { name: 'Projects' })).getByText(name, { selector: '.picker-name' }));
}

export function startNewSession(): HTMLElement {
  fireEvent.click(newSessionButton());
  return screen.getByRole('main', { name: 'New Session' });
}

export function fromTheNewMenu(item: string): void {
  fireEvent.click(moreWaysToStart());
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
}
