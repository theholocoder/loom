import { ChevronDown, Cpu } from 'lucide-react';
import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { DEFAULT_EFFORT, type ModelChoice, type PrimaryAgent } from '../shared/api';
import { ErrorText } from './ErrorText';
import { defaultModelOf, listedModels, modelName } from './ModelPicker';
import { Popover, stepIndex } from './Popover';
import type { Loaded } from './SearchPicker';

const LIST_MAX_HEIGHT = 380;

export interface PrimaryAgentPick {
  offered: PrimaryAgent[];
  current?: string;
  fixed?: boolean;
  onPick: (id: string) => void;
  onDefault?: () => void;
}

export function primaryAgentName(offered: readonly PrimaryAgent[] | undefined, id: string): string {
  return offered?.find((a) => a.id === id)?.name ?? id;
}

export function AgentOptions({
  agent,
  models,
  model,
  efforts,
  effort = DEFAULT_EFFORT,
  primaryAgent,
  disabled = false,
  onOpen,
  onModel,
  onEffort,
}: {
  agent: string;
  models: Loaded<ModelChoice[]>;
  model?: string;
  efforts: string[];
  effort?: string;
  primaryAgent: PrimaryAgentPick;
  disabled?: boolean;
  onOpen: () => void;
  onModel: (model: string) => void;
  onEffort: (effort: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const listed = listedModels(models);
  const agentDefault = defaultModelOf(listed);
  const modelLabel = model !== undefined ? modelName(listed, model) : agentDefault ? `${modelName(listed, agentDefault.id)} (default)` : 'Default model';
  const { offered, current } = primaryAgent;
  const summary = [current !== undefined && primaryAgentName(offered, current), modelLabel, efforts.length > 0 && `Effort: ${effort}`].filter(Boolean).join(' · ');
  const tooltip = model ?? (agentDefault && `${agent}'s default model: ${agentDefault.id}`) ?? 'Agent options';

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="pick"
        title={tooltip}
        aria-label={`Agent options: ${summary}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          setOpen(!open);
          if (!open) onOpen();
        }}
      >
        <Cpu className="sm" />
        <b className="ellipsis">{summary}</b>
        <ChevronDown className="chev" aria-hidden />
      </button>
      {open && !disabled && (
        <Popover anchor={trigger} role="dialog" label="Agent options" className="agent-options" maxHeight={LIST_MAX_HEIGHT} onClose={() => setOpen(false)}>
          <ModelPart
            agent={agent}
            models={models}
            model={model}
            onPick={onModel}
            onDone={() => {
              setOpen(false);
              trigger.current?.focus();
            }}
          />
          {efforts.length > 0 && (
            <Part label="Effort">
              <OptionList label="Effort" options={efforts.map((value) => ({ key: value, label: value, onPick: () => onEffort(value) }))} selected={effort} />
            </Part>
          )}
          {offered.length > 0 && <PrimaryAgentPart agent={agent} pick={primaryAgent} />}
        </Popover>
      )}
    </>
  );
}

function ModelPart({ agent, models, model, onPick, onDone }: { agent: string; models: Loaded<ModelChoice[]>; model?: string; onPick: (model: string) => void; onDone: () => void }) {
  const [search, setSearch] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const listed = listedModels(models);
  const wanted = search.trim().toLowerCase();
  const shown = (listed ?? []).map(({ id }) => ({ id, name: modelName(listed, id) })).filter(({ id, name }) => `${name} ${id}`.toLowerCase().includes(wanted));
  const searched = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (!wanted) return onDone();
    if (!shown[0]) return;
    onPick(shown[0].id);
    setSearch('');
  };
  return (
    <Part label="Model">
      <input ref={input} aria-label="Search models" placeholder="Search models…" data-autofocus value={search} onChange={(event) => setSearch(event.target.value)} onKeyDown={searched} />
      {models && 'error' in models && (
        <div className="err" role="alert">
          <ErrorText text={models.error} />
        </div>
      )}
      {!models && <div className="muted">Asking {agent} for its models…</div>}
      {listed && shown.length === 0 && <div className="muted">No models found.</div>}
      <OptionList
        label="Models"
        options={shown.map(({ id, name }) => ({ key: id, label: name, ...(name !== id && { detail: id }), onPick: () => onPick(id) }))}
        selected={model}
        above={input}
        enterPicksFirst={wanted !== ''}
      />
    </Part>
  );
}

function PrimaryAgentPart({ agent, pick: { offered, current, fixed, onPick, onDefault } }: { agent: string; pick: PrimaryAgentPick }) {
  if (fixed) {
    return (
      <Part label="Primary agent">
        <div className="agent-options-fixed">{current === undefined ? 'Default' : primaryAgentName(offered, current)}</div>
        <div className="muted">{agent} sets it when a Session starts.</div>
      </Part>
    );
  }
  const options: ListOption[] = offered.map(({ id, name, description }) => ({ key: id, label: name, title: description, onPick: () => onPick(id) }));
  return (
    <Part label="Primary agent">
      <OptionList label="Primary agents" options={onDefault ? [{ key: '', label: 'Default', title: `The one ${agent} starts on`, onPick: onDefault }, ...options] : options} selected={current ?? ''} />
    </Part>
  );
}

function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="agent-options-part" role="group" aria-label={label}>
      <div className="agent-options-label" aria-hidden>
        {label}
      </div>
      {children}
    </div>
  );
}

interface ListOption {
  key: string;
  label: string;
  detail?: string;
  title?: string;
  onPick: () => void;
}

function OptionList({ label, options, selected, above, enterPicksFirst = false }: { label: string; options: ListOption[]; selected?: string; above?: RefObject<HTMLElement | null>; enterPicksFirst?: boolean }) {
  const [focused, setFocused] = useState<string>();
  const tabStop = [focused, selected].find((key) => options.some((o) => o.key === key)) ?? options[0]?.key;
  const moved = (event: KeyboardEvent<HTMLElement>) => {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
    const at = items.indexOf(event.target as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (to < 0 && above) above.current?.focus();
    else items[stepIndex(to, items.length)]?.focus();
  };
  return (
    <div role="listbox" aria-label={label} onKeyDown={moved}>
      {options.map(({ key, label: text, detail, title, onPick }, index) => (
        <button key={key} type="button" role="option" aria-selected={key === selected} tabIndex={key === tabStop ? 0 : -1} title={title} data-enter={enterPicksFirst && index === 0 ? '' : undefined} onFocus={() => setFocused(key)} onClick={onPick}>
          <span className="ellipsis">{text}</span>
          {detail && <span className="muted ellipsis">{detail}</span>}
        </button>
      ))}
    </div>
  );
}
