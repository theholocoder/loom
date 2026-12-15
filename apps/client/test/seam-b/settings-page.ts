import { fireEvent, screen, within } from '@testing-library/react';

export function settingsPage(name: string): void {
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('link', { name }));
}
