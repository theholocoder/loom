import { browserPrototype } from './browser-page-prototype';
import { BrowserPanelFable } from './BrowserPanelFable';
import { BrowserPanelOpus } from './BrowserPanelOpus';
import { BrowserPanelPlain } from './BrowserPanelPlain';
import './browser-panel-fable.css';
import './browser-panel-opus.css';

const DESIGNS: Record<string, typeof BrowserPanelPlain> = { fable: BrowserPanelFable, opus: BrowserPanelOpus };

export const BrowserPanelPrototype = DESIGNS[browserPrototype?.design ?? ''] ?? BrowserPanelPlain;
