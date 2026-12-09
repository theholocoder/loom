import { useState, type ReactNode } from 'react';
import { ErrorText } from './ErrorText';

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

export function ErrorAlert({ error, id, children }: { error?: string; id?: string; children?: ReactNode }) {
  return error ? (
    <div className="err" role="alert" id={id}>
      <ErrorText text={error}>{children}</ErrorText>
    </div>
  ) : null;
}
