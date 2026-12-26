import { render } from '@testing-library/react';
import { App } from '../../src/renderer/App';
import { ApiProvider } from '../../src/renderer/api';
import { FakeMain } from './fake-main';

export function renderApp(main = new FakeMain()): FakeMain {
  render(
    <ApiProvider api={main}>
      <App />
    </ApiProvider>,
  );
  return main;
}
