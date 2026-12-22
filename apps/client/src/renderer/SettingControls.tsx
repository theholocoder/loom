import { Check, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { LoomApi } from '../shared/api';
import { ErrorText } from './ErrorText';
import { useApi } from './api';
import { ErrorAlert } from './action';

export function SettingsCard({ id, icon: Icon, title, children }: { id: string; icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <section className="card settings-section" aria-labelledby={`${id}-title`}>
      <div className="card-head">
        <Icon className="sm" />
        <h2 id={`${id}-title`}>{title}</h2>
      </div>
      {children}
    </section>
  );
}

export function Setting({ title, description, wide, glows, children }: { title: ReactNode; description?: ReactNode; wide?: boolean; glows?: boolean; children: ReactNode }) {
  return (
    <div className={['setting', wide && 'wide', glows && 'glow'].filter(Boolean).join(' ')}>
      <div className="setting-text">
        <div className="setting-title">{title}</div>
        {description && <div className="setting-description">{description}</div>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

const SAVED_FOR_MS = 2000;

export function useSaving() {
  const [outcome, setOutcome] = useState<{ saved?: boolean; error?: string }>({});
  const latest = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const save = useCallback(<T,>(sending: Promise<T>): Promise<T | undefined> => {
    const id = ++latest.current;
    clearTimeout(timer.current);
    setOutcome({});
    return sending.then(
      (result) => {
        if (id === latest.current) {
          setOutcome({ saved: true });
          timer.current = setTimeout(() => setOutcome({}), SAVED_FOR_MS);
        }
        return result;
      },
      (error: unknown) => {
        if (id === latest.current) setOutcome({ error: (error as Error).message });
        return undefined;
      },
    );
  }, []);
  const clear = useCallback(() => {
    latest.current++;
    clearTimeout(timer.current);
    setOutcome({});
  }, []);
  const refuse = useCallback((error: string) => {
    latest.current++;
    clearTimeout(timer.current);
    setOutcome({ error });
  }, []);
  return { save, clear, refuse, ...outcome };
}

export function SaveFeedback({ saved, error, errorId }: { saved?: boolean; error?: string; errorId?: string }) {
  return (
    <>
      <span className="saved" role="status">
        {saved && (
          <>
            <Check className="sm" />
            Saved
          </>
        )}
      </span>
      <ErrorAlert error={error} id={errorId} />
    </>
  );
}

export function TextSetting({
  label,
  stored,
  width,
  placeholder,
  multiline = false,
  inputMode,
  check,
  hint,
  save: send,
}: {
  label: string;
  stored: string;
  width?: string;
  placeholder?: string;
  multiline?: boolean;
  inputMode?: 'numeric';
  check?: (value: string) => string | undefined;
  hint?: (value: string) => ReactNode;
  save: (api: LoomApi, value: string) => Promise<string>;
}) {
  const api = useApi();
  const [value, setValue] = useState(stored);
  const { save, clear, refuse, saved, error } = useSaving();
  const errorId = useId();
  useEffect(() => setValue(stored), [stored]);

  const sent = useRef<string>(undefined);
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (value === stored) {
      if (error) clear();
      return;
    }
    if (value === sent.current) return;
    const invalid = check?.(value);
    if (invalid) return refuse(invalid);
    sent.current = value;
    void save(send(api, value))
      .then((kept) => kept !== undefined && setValue(kept))
      .finally(() => (sent.current = undefined));
  };
  const change = (next: string) => {
    setValue(next);
    if (!error || !check) return;
    const invalid = next === stored ? undefined : check(next);
    if (invalid) refuse(invalid);
    else clear();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && (value !== stored || error)) {
      event.stopPropagation();
      setValue(stored);
      clear();
    } else if (multiline && event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submit();
    }
  };
  const field = {
    className: 'tech text-setting',
    style: width ? { width } : undefined,
    'aria-label': label,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? errorId : undefined,
    value,
    placeholder,
    spellCheck: false,
    onKeyDown,
    onBlur: () => submit(),
  };
  const shownHint = !error && hint?.(value);
  return (
    <form className="setting-form" onSubmit={submit}>
      {multiline ? (
        <textarea {...field} rows={3} onChange={(event) => change(event.target.value)} />
      ) : (
        <input {...field} inputMode={inputMode} onChange={(event) => change(event.target.value)} />
      )}
      {shownHint && <div className="muted setting-hint">{shownHint}</div>}
      <SaveFeedback saved={saved} error={error} errorId={errorId} />
    </form>
  );
}
