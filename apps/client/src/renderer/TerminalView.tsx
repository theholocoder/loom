import { useEffect, useRef } from 'react';
import type { TerminalInfo } from '../shared/api';
import { useApi, useTopic } from './api';
import { useTheme } from './appearance';
import { useMachineRunning } from './machines';
import { fitTerminal, terminalScreen } from './terminals';

export function TerminalView({ terminal, focusPending, onFocused }: { terminal: TerminalInfo; focusPending: boolean; onFocused: () => void }) {
  const api = useApi();
  const host = useRef<HTMLDivElement>(null);
  const settings = useTopic('settings');
  const theme = useTheme();
  const machine = useMachineRunning(terminal.sessionId);
  useEffect(() => {
    const screen = terminalScreen(api, terminal);
    host.current!.append(screen.element);
    const fit = () => fitTerminal(api, terminal.id);
    fit();
    void document.fonts?.ready.then(fit);
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(fit);
    observer?.observe(host.current!);
    return () => {
      observer?.disconnect();
      screen.element.remove();
    };
  }, [api, terminal.id]);
  useEffect(() => {
    if (!focusPending) return;
    terminalScreen(api, terminal).focus();
    onFocused();
  }, [focusPending]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => terminalScreen(api, terminal).restyle());
    return () => cancelAnimationFrame(frame);
  }, [theme, settings?.accent, settings?.monoFont]);
  return (
    <>
      {machine?.reconnecting && (
        <p className="terminal-away" role="status">
          Reconnecting to {machine.name}. What you type here isn't sent.
        </p>
      )}
      <div ref={host} className="terminal-host" />
    </>
  );
}
