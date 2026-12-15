import { ChevronDown } from 'lucide-react';
import { useRef, useState, type ReactNode } from 'react';
import { ErrorText } from './ErrorText';
import { Popover } from './Popover';
import { ErrorAlert } from './action';

export type Loaded<T> = { value: T } | { error: string } | undefined;

export interface PickerOption<T> {
  key: string;
  label: string;
  detail?: string;
  value: T;
}

export function SearchPicker<T>({
  label,
  placeholder,
  tooltip = label,
  tech = true,
  icon,
  noun,
  loading,
  options,
  selected,
  disabled = false,
  onOpen,
  onChange,
}: {
  label: string;
  placeholder: string;
  tooltip?: string;
  tech?: boolean;
  icon?: ReactNode;
  noun: string;
  loading: string;
  options: Loaded<PickerOption<T>[]>;
  selected?: { key: string; label: string };
  disabled?: boolean;
  onOpen?: () => void;
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    setSearch('');
  };
  const pick = (value: T) => {
    close();
    trigger.current?.focus();
    onChange(value);
  };
  const listed = options && 'value' in options ? options.value : undefined;
  const wanted = search.trim().toLowerCase();
  const shown = (listed ?? []).filter((option) => `${option.label} ${option.detail ?? ''}`.toLowerCase().includes(wanted));
  const title = noun.charAt(0).toUpperCase() + noun.slice(1);

  return (
    <>
      <button ref={trigger} type="button" className="pick" title={tooltip} aria-label={label} aria-haspopup="dialog" aria-expanded={open} disabled={disabled} onClick={() => {
          if (open) return close();
          setOpen(true);
          onOpen?.();
        }}
      >
        {icon}
        <b className={tech ? 'tech ellipsis' : 'ellipsis'}>{selected?.label ?? placeholder}</b>
        <ChevronDown className="chev" aria-hidden />
      </button>
      {open && !disabled && (
        <Popover anchor={trigger} role="dialog" label={label} className="search-popover" onClose={close}>
          <input
            aria-label={`Search ${noun}`}
            placeholder={`Search ${noun}…`}
            data-autofocus
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              const first = shown[0];
              if (first) pick(first.value);
            }}
          />
          {options && 'error' in options && <ErrorAlert error={options.error} />}
          {!options && <div className="muted">{loading}</div>}
          {listed && shown.length === 0 && <div className="muted">No {noun} found.</div>}
          <div role="listbox" aria-label={title}>
            {shown.map((option) => (
              <button
                key={option.key}
                type="button"
                role="option"
                aria-selected={option.key === selected?.key}
                data-enter={option === shown[0] ? '' : undefined}
                onClick={() => pick(option.value)}
              >
                <span className={tech ? 'tech ellipsis' : 'ellipsis'}>{option.label}</span>
                {option.detail && <span className="muted ellipsis">{option.detail}</span>}
              </button>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}
