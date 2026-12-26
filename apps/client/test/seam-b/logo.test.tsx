import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { Logo } from '../../src/renderer/Logo';

afterEach(cleanup);

it("rests the working logo's animation while the window isn't focused", () => {
  const { container } = render(<Logo working />);
  const resting = () => container.querySelector('.logo.working')!.classList.contains('resting');

  act(() => void fireEvent.focus(window));
  expect(resting()).toBe(false);
  act(() => void fireEvent.blur(window));
  expect(resting()).toBe(true);
  act(() => void fireEvent.focus(window));
  expect(resting()).toBe(false);
});
