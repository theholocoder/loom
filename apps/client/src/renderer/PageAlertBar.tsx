import { useId, useState } from 'react';
import { siteSaid, type AlertAnswer, type PageAlert } from '../shared/browser';

export function PageAlertBar({ alert, onAnswer }: { alert: PageAlert; onAnswer: (alert: number, answer: AlertAnswer) => void }) {
  const [text, setText] = useState(alert.preset ?? '');
  const [who, what] = [useId(), useId()];
  const prompts = alert.kind === 'prompt';
  return (
    <form
      className="browser-alert"
      role="alertdialog"
      aria-labelledby={who}
      aria-describedby={what}
      onSubmit={(event) => {
        event.preventDefault();
        onAnswer(alert.id, { accept: true, ...(prompts && { text }) });
      }}
    >
      <strong id={who}>{`${alert.site === undefined ? 'The page' : siteSaid(alert.site)} ${alert.kind === 'alert' ? 'says' : 'asks'}`}</strong>
      <p id={what}>{alert.text}</p>
      {prompts && <input type="text" aria-label="Answer" value={text} onChange={(event) => setText(event.target.value)} />}
      <div className="row">
        <span className="grow" />
        {alert.kind !== 'alert' && (
          <button type="button" onClick={() => onAnswer(alert.id, { accept: false })}>
            Cancel
          </button>
        )}
        <button className="primary" type="submit">
          OK
        </button>
      </div>
    </form>
  );
}
