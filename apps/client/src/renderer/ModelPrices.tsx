import { X } from 'lucide-react';
import { useEffect, useId, useState, type FocusEvent, type FormEvent } from 'react';
import { MODEL_PRICE_KINDS, type ModelPrice, type PricedModel } from '../shared/api';
import { PRICES_CHECKED } from '../shared/model-prices';
import { ErrorText } from './ErrorText';
import { Select } from './Popover';
import { useApi, useTopic } from './api';
import { SaveFeedback, useSaving } from './SettingControls';

type PriceKind = (typeof MODEL_PRICE_KINDS)[number];

const KIND_LABELS: Record<PriceKind, string> = { input: 'Input', output: 'Output', cacheRead: 'Cache read', cacheWrite: 'Cache write' };

export function ModelPrices() {
  const api = useApi();
  const own = useTopic('settings')?.modelPrices;
  const [models, setModels] = useState<PricedModel[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let current = true;
    api.invoke('usage.models').then(
      (listed) => current && setModels(listed),
      (e: unknown) => current && setError((e as Error).message),
    );
    return () => {
      current = false;
    };
  }, [api, own]);

  const [added, setAdded] = useState<string[]>([]);

  if (error) {
    return (
      <div className="err" role="alert">
        <ErrorText text={error} />
      </div>
    );
  }
  if (!models) return null;
  if (!models.length) return <div className="empty">No model has used any tokens yet.</div>;
  const shown = models.filter((model) => model.own || added.includes(model.model));
  const addable = models.filter((model) => !shown.includes(model));
  const remove = (model: string) => setAdded(added.filter((m) => m !== model));
  return (
    <div className="model-prices">
      {shown.length > 0 && (
        <div className="model-price-table" role="table" aria-label="Model prices">
          <div className="model-price head" role="row">
            <span role="columnheader">Model</span>
            {MODEL_PRICE_KINDS.map((kind) => (
              <span key={kind} role="columnheader" className="n">
                {KIND_LABELS[kind]}
              </span>
            ))}
            <span />
          </div>
          {shown.map((model) => (
            <ModelPriceRow key={model.model} model={model} onRemove={() => remove(model.model)} />
          ))}
        </div>
      )}
      {addable.length > 0 && (
        <Select label="Price a model" placeholder="Price a model…" value="" options={addable.map((model) => ({ value: model.model, label: model.name ?? model.model }))} onChange={(model) => setAdded([...added, model])} />
      )}
      <p className="muted setting-hint">Loom’s prices are the providers’ standard ones as of {PRICES_CHECKED}.</p>
    </div>
  );
}

function ModelPriceRow({ model, onRemove }: { model: PricedModel; onRemove: () => void }) {
  const api = useApi();
  const stored = model.own ?? model.builtIn;
  const storedValues = fieldsOf(stored);
  const [values, setValues] = useState(storedValues);
  const { save, clear, refuse, saved, error } = useSaving();
  const errorId = useId();
  const storedKey = JSON.stringify(stored);
  const [shownFor, setShownFor] = useState(storedKey);
  if (shownFor !== storedKey) {
    setShownFor(storedKey);
    setValues(storedValues);
  }

  const unchanged = MODEL_PRICE_KINDS.every((kind) => values[kind] === storedValues[kind]);
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (unchanged) return error && clear();
    if (MODEL_PRICE_KINDS.every((kind) => values[kind].trim() === '')) {
      if (model.own) void save(api.invoke('settings.setModelPrice', { model: model.model, price: null }));
      return;
    }
    const price = priceOf(values);
    if (!price) return refuse('Each price is a number of dollars, zero or more, per million tokens.');
    void save(api.invoke('settings.setModelPrice', { model: model.model, price }));
  };
  const leave = (event: FocusEvent<HTMLFormElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) submit();
  };
  const origin = model.own ? 'Your price' : model.builtIn ? 'Loom’s price' : 'No price';
  return (
    <form className="model-price" role="row" onSubmit={submit} onBlur={leave}>
      <span role="cell" className="model-price-name">
        <span className={model.name ? 'ellipsis' : 'ellipsis tech'} title={model.model}>
          {model.name ?? model.model}
        </span>
        <span className="muted">{origin}</span>
      </span>
      {MODEL_PRICE_KINDS.map((kind) => (
        <span key={kind} role="cell" className="money">
          <span aria-hidden>$</span>
          <input
            className="tech text-setting"
            inputMode="decimal"
            aria-label={`${model.name ?? model.model}: ${KIND_LABELS[kind]}, dollars per million tokens`}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            placeholder="—"
            value={values[kind]}
            onChange={(e) => setValues({ ...values, [kind]: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') return submit(e);
              if (e.key !== 'Escape' || (unchanged && !error)) return;
              e.stopPropagation();
              setValues(storedValues);
              clear();
            }}
          />
        </span>
      ))}
      <span role="cell" className="model-price-actions">
        <button
          type="button"
          className="icon-btn sm"
          title={model.own ? 'Remove your price' : 'Remove'}
          aria-label={`Remove the price for ${model.name ?? model.model}`}
          onClick={() => {
            onRemove();
            if (model.own) void save(api.invoke('settings.setModelPrice', { model: model.model, price: null }));
          }}
        >
          <X className="sm" />
        </button>
        <SaveFeedback saved={saved} error={error} errorId={errorId} />
      </span>
    </form>
  );
}

function fieldsOf(price: ModelPrice | undefined): Record<PriceKind, string> {
  return Object.fromEntries(MODEL_PRICE_KINDS.map((kind) => [kind, price ? String(price[kind]) : ''])) as Record<PriceKind, string>;
}

function priceOf(values: Record<PriceKind, string>): ModelPrice | undefined {
  const rates = MODEL_PRICE_KINDS.map((kind) => (values[kind].trim() === '' ? Number.NaN : Number(values[kind])));
  if (rates.some((rate) => !Number.isFinite(rate) || rate < 0)) return undefined;
  const [input, output, cacheRead, cacheWrite] = rates as [number, number, number, number];
  return { input, output, cacheRead, cacheWrite };
}
