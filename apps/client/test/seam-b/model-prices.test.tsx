import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import type { ModelPrice, PricedModel } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { settingsPage } from './settings-page';

afterEach(cleanup);

const SONNET: ModelPrice = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };

function mainWith(builtIn: Record<string, { name?: string; price?: ModelPrice }>): FakeMain {
  const main: FakeMain = new FakeMain(
    {},
    {
      'usage.models': (): PricedModel[] => {
        const own = main.value('settings').modelPrices;
        return [...new Set([...Object.keys(builtIn), ...Object.keys(own)])].sort().map((model) => ({
          model,
          ...(builtIn[model]?.name ? { name: builtIn[model].name } : {}),
          ...(builtIn[model]?.price ? { builtIn: builtIn[model].price } : {}),
          ...(own[model] ? { own: own[model] } : {}),
        }));
      },
    },
  );
  return main;
}

async function openModelPrices(main: FakeMain) {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  settingsPage('Model prices');
  return screen.findByRole('table', { name: 'Model prices' });
}

const field = (table: HTMLElement, name: string) => within(table).getByRole('textbox', { name }) as HTMLInputElement;
const rowOf = (table: HTMLElement, text: string) => within(table).getByText(text).closest('form')!;

describe('Model prices in Settings', () => {
  it('lists each model used with Loom’s price, or none', async () => {
    const table = await openModelPrices(mainWith({ 'claude-sonnet-5-5': { name: 'Claude Sonnet 5.5', price: SONNET }, 'claude-unreleased-9': {} }));

    expect(rowOf(table, 'Claude Sonnet 5.5').textContent).toContain('Loom’s price');
    expect(field(table, 'Claude Sonnet 5.5: Output, dollars per million tokens').value).toBe('10');
    expect(rowOf(table, 'claude-unreleased-9').textContent).toContain('No price');
    expect(field(table, 'claude-unreleased-9: Input, dollars per million tokens').value).toBe('');
  });

  it('keeps the user’s price once all four are given, and puts Loom’s back', async () => {
    const main = mainWith({ 'claude-sonnet-5-5': { name: 'Claude Sonnet 5.5', price: SONNET } });
    const table = await openModelPrices(main);

    fireEvent.change(field(table, 'Claude Sonnet 5.5: Input, dollars per million tokens'), { target: { value: '1.5' } });
    fireEvent.submit(rowOf(table, 'Claude Sonnet 5.5'));

    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'settings.setModelPrice', params: { model: 'claude-sonnet-5-5', price: { ...SONNET, input: 1.5 } } }));
    await waitFor(() => expect(rowOf(table, 'Claude Sonnet 5.5').textContent).toContain('Your price'));

    fireEvent.click(within(table).getByRole('button', { name: 'Use Loom’s price for Claude Sonnet 5.5' }));

    await waitFor(() => expect(main.invoked).toContainEqual({ command: 'settings.setModelPrice', params: { model: 'claude-sonnet-5-5', price: null } }));
    await waitFor(() => expect(field(table, 'Claude Sonnet 5.5: Input, dollars per million tokens').value).toBe('2'));
  });

  it('refuses a price that isn’t a number of dollars, zero or more, for each kind of token', async () => {
    const main = mainWith({ 'claude-unreleased-9': {} });
    const table = await openModelPrices(main);

    fireEvent.change(field(table, 'claude-unreleased-9: Input, dollars per million tokens'), { target: { value: '3' } });
    fireEvent.submit(rowOf(table, 'claude-unreleased-9'));

    expect((await within(table).findByRole('alert')).textContent).toContain('Each price is a number of dollars');
    expect(main.invoked.filter((i) => i.command === 'settings.setModelPrice')).toEqual([]);
  });
});
