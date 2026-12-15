import type { ReactNode } from 'react';
import { splitDetails } from '../shared/errors';

export function ErrorText({ text, children }: { text: string; children?: ReactNode }) {
  const { message, details } = splitDetails(text);
  return (
    <>
      {message}
      {children}
      {details && (
        <details className="error-details">
          <summary>Details</summary>
          <pre className="tech">{details}</pre>
        </details>
      )}
    </>
  );
}

