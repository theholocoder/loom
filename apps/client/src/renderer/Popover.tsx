import './popover.css';
import { Check, ChevronDown } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';

export interface Rect {
  top: number;
  bottom: number;
  left: number;
}

export interface Placement {
  side: 'down' | 'up';
  top?: number;
  bottom?: number;
  left: number;
  maxHeight: number;
}

const GAP = 4;
const MARGIN = 8;
export const POPOVER_MAX_HEIGHT = 320;

export function placePopover(trigger: Rect, viewport: { width: number; height: number }, size: { width: number; height: number }, tallest = POPOVER_MAX_HEIGHT): Placement {
  const below = viewport.height - trigger.bottom - GAP - MARGIN;
  const above = trigger.top - GAP - MARGIN;
  const wanted = Math.min(size.height, tallest);
  const side = wanted <= below || below >= above ? 'down' : 'up';
  const room = Math.max(0, side === 'down' ? below : above);
  const left = Math.max(MARGIN, Math.min(trigger.left, viewport.width - MARGIN - size.width));
  return {
    side,
    ...(side === 'down' ? { top: trigger.bottom + GAP } : { bottom: viewport.height - trigger.top + GAP }),
    left,
    maxHeight: Math.min(tallest, room),
  };
}

const ITEMS = '[role="option"], [role="menuitem"]:not(:disabled)';

export function stepIndex(index: number, length: number): number {
  return Math.max(0, Math.min(length - 1, index));
}

function navigate(event: KeyboardEvent<HTMLElement>) {
  const target = event.target as HTMLElement;
  if (target.tagName === 'TEXTAREA') return;
  const inInput = target.tagName === 'INPUT';
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>(ITEMS)];
  const at = items.indexOf(target);
  const focus = (index: number) => items[stepIndex(index, items.length)]?.focus();
  if (event.key === 'ArrowDown') focus(inInput ? 0 : at + 1);
  else if (event.key === 'ArrowUp') {
    const input = event.currentTarget.querySelector('input');
    if (at === 0 && input) input.focus();
    else focus(at - 1);
  } else if (event.key === 'Home' && !inInput) focus(0);
  else if (event.key === 'End' && !inInput) focus(items.length - 1);
  else if ((event.key === 'Enter' || event.key === ' ') && at >= 0) target.click();
  else return;
  event.preventDefault();
}

export function Popover({
  anchor,
  onClose,
  role,
  label,
  className,
  maxHeight = POPOVER_MAX_HEIGHT,
  children,
}: {
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  role: 'menu' | 'listbox' | 'dialog';
  label: string;
  className?: string;
  maxHeight?: number;
  children: ReactNode;
}) {
  const popover = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Placement>();
  const close = useRef(onClose);
  close.current = onClose;

  const place = useCallback(() => {
    const el = popover.current;
    const trigger = anchor.current;
    if (!el || !trigger) return;
    const box = el.getBoundingClientRect();
    const next = placePopover(trigger.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, { width: box.width, height: el.scrollHeight || maxHeight }, maxHeight);
    setPlacement((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [anchor, maxHeight]);

  useLayoutEffect(place);

  useEffect(() => {
    const el = popover.current;
    (el?.querySelector<HTMLElement>('[data-autofocus]') ?? el?.querySelector<HTMLElement>('[aria-selected="true"]') ?? el?.querySelector<HTMLElement>(ITEMS))?.focus();
    const closeOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!popover.current?.contains(target) && !anchor.current?.contains(target)) close.current();
    };
    document.addEventListener('mousedown', closeOutside);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      window.removeEventListener('resize', place);
    };
  }, [anchor, place]);

  const style: CSSProperties = placement
    ? { top: placement.top, bottom: placement.bottom, left: placement.left, maxHeight: placement.maxHeight }
    : { top: 0, left: 0 };

  return (
    <div
      ref={popover}
      className={['popover', className].filter(Boolean).join(' ')}
      data-side={placement?.side}
      role={role}
      aria-label={label}
      style={style}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
          anchor.current?.focus();
        } else navigate(event);
      }}
    >
      {children}
    </div>
  );
}

export interface SelectOption<T> {
  value: T;
  label: string;
  description?: string;
  icon?: ReactNode;
  className?: string;
}

export interface SelectAction {
  label: ReactNode;
  run: () => void;
}

export function Select<T extends string | number>({
  label,
  value,
  options,
  onChange,
  icon,
  placeholder,
  className,
  variant = 'field',
  disabled = false,
  action,
  note,
}: {
  label: string;
  value: T;
  placeholder?: string;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  icon?: ReactNode;
  className?: string;
  variant?: 'field' | 'compact';
  disabled?: boolean;
  action?: SelectAction;
  note?: string;
}) {
  const id = useId();
  const noteId = note && `${id}-note`;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const current = options.find((option) => option.value === value);
  return (
    <>
      <button ref={trigger} type="button" className={['pick', 'select', `select-${variant}`, className].filter(Boolean).join(' ')} title={label} aria-label={label} aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {icon}
        <b>{current?.label ?? placeholder}</b>
        <ChevronDown className="chev" aria-hidden />
      </button>
      {open && !disabled && (
        <Popover anchor={trigger} role="listbox" label={label} className={className} onClose={() => setOpen(false)}>
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              aria-label={option.description && option.label}
              aria-describedby={[option.description && `${id}-${option.value}`, noteId].filter(Boolean).join(' ') || undefined}
              className={[option.description && 'described', option.className].filter(Boolean).join(' ') || undefined}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                if (option.value !== value) onChange(option.value);
              }}
            >
              {option.icon}
              {option.description ? (
                <>
                  <span className="option-text">
                    <b>{option.label}</b>
                    <span id={`${id}-${option.value}`} className="muted">
                      {option.description}
                    </span>
                  </span>
                  {option.value === value && <Check className="sm option-check" aria-hidden />}
                </>
              ) : (
                option.label
              )}
            </button>
          ))}
          {action && (
            <button
              type="button"
              role="option"
              aria-selected={false}
              className="option-action"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                action.run();
              }}
            >
              {action.label}
            </button>
          )}
          {note && (
            <p id={noteId} className="select-note">
              {note}
            </p>
          )}
        </Popover>
      )}
    </>
  );
}
