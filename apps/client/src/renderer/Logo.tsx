import { useEffect, useId, useState } from 'react';

const THREADS = [
  { line: 'M6 4V20', shown: 'M6 4V9.8M6 16.2V20' },
  { line: 'M11 4V14.8', shown: 'M11 4V14.8', accent: true },
  { line: 'M4 13H20', shown: 'M4 13H7.8M14.2 13H20' },
  { line: 'M9.2 18H20', shown: 'M9.2 18H20' },
];

function useWindowFocused(): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus());
  useEffect(() => {
    const update = (event: FocusEvent) => setFocused(event.type === 'focus');
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    return () => {
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
    };
  }, []);
  return focused;
}

export function Logo({ working = false }: { working?: boolean }) {
  const id = useId();
  const focused = useWindowFocused();
  return (
    <svg className={`logo${working ? ' working' : ''}${focused ? '' : ' resting'}`} viewBox="0 0 24 24" aria-hidden="true">
      {THREADS.map((thread, i) => (
        <path key={i} className={thread.accent ? 'logo-thread accent' : 'logo-thread'} d={thread.shown} />
      ))}
      {working &&
        THREADS.map((thread, i) => (
          <g key={i}>
            <mask id={`${id}-${i}`} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
              <path d={thread.shown} stroke="#fff" />
            </mask>
            <path className="logo-light" d={thread.line} pathLength={100} mask={`url(#${id}-${i})`} style={{ animationDelay: `${-0.4 * i}s` }} />
          </g>
        ))}
    </svg>
  );
}
