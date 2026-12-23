import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import type { PreloadedApi } from '../shared/list-changes';
import { ApiProvider } from './api';
import { applyAppearance } from './appearance';
import { App } from './App';
import { browserPrototype, BrowserPrototypeLayer } from './BrowserPanelPrototype';
import { connect } from './connect';
import { startTelemetry } from './telemetry';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans/700.css';
import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';
import '@fontsource/figtree/400.css';
import '@fontsource/figtree/500.css';
import '@fontsource/figtree/600.css';
import '@fontsource/figtree/700.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/fira-code/400.css';
import '@fontsource/fira-code/500.css';
import '@fontsource/source-code-pro/400.css';
import '@fontsource/source-code-pro/500.css';
import './styles.css';
import './browser-panel-prototype.css';

declare global {
  interface Window {
    loom: PreloadedApi;
  }
}

startTelemetry();

const api = connect(window.loom);

let rendered = false;
const render = (systemLocale?: string) => {
  if (rendered) return;
  rendered = true;
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ApiProvider api={api}>
        <App systemLocale={systemLocale} />
        {browserPrototype && <BrowserPrototypeLayer />}
      </ApiProvider>
    </StrictMode>,
  );
};

let waitingForSettings = false;
api.subscribe('database', (database) => {
  if (database.state === 'damaged') return render();
  if (waitingForSettings || rendered) return;
  waitingForSettings = true;
  const systemLocale = api.invoke('settings.systemLocale').catch(() => undefined);
  const unsubscribe = api.subscribe('settings', (settings) => {
    applyAppearance(settings);
    queueMicrotask(() => unsubscribe());
    void systemLocale.then(render);
  });
});
