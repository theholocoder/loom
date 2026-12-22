import { Brain, Cpu, Gauge, RefreshCwOff } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_EFFORT, modelNameIn, type ContextUsage, type ModelChoice, type TranscriptItem } from '../shared/api';
import { useApi } from './api';
import { Select } from './Popover';
import { SearchPicker, type Loaded } from './SearchPicker';

export function ModelPickers({
  agent,
  models,
  model,
  efforts,
  effort,
  placeholder,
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
  placeholder?: string;
  disabled?: boolean;
  onOpen?: () => void;
  onModel: (model: string) => void;
  onEffort: (effort: string) => void;
}) {
  const listed = listedModels(models);
  const agentDefault = placeholder === undefined ? defaultModelOf(listed) : undefined;
  return (
    <>
      <SearchPicker
        label="Model"
        placeholder={placeholder ?? (agentDefault ? `${modelName(listed, agentDefault.id)} (default)` : 'Default model')}
        tooltip={model !== undefined ? model : agentDefault ? `${agent}'s default model: ${agentDefault.id}` : undefined}
        tech={false}
        icon={<Cpu className="sm" />}
        noun="models"
        loading={`Asking ${agent} for its models…`}
        options={models && 'value' in models ? { value: models.value.map((m) => ({ key: m.id, label: modelName(listed, m.id), ...(m.name && m.name !== m.id && { detail: m.id }), value: m.id })) } : models}
        selected={model === undefined ? undefined : { key: model, label: modelName(listed, model) }}
        disabled={disabled}
        onOpen={onOpen}
        onChange={onModel}
      />
      {efforts.length > 0 && (
        <Select
          variant="compact"
          label="Effort"
          icon={<Brain className="sm" />}
          value={effort ?? DEFAULT_EFFORT}
          options={efforts.map((value) => ({ value, label: `Effort: ${value}` }))}
          disabled={disabled}
          onChange={onEffort}
        />
      )}
    </>
  );
}

export function listedModels(listed: Loaded<ModelChoice[]>): ModelChoice[] | undefined {
  return listed && 'value' in listed ? listed.value : undefined;
}

export function modelName(models: readonly ModelChoice[] | undefined, id: string): string {
  return modelNameIn(models, id) ?? id;
}

export function defaultModelOf(models: readonly ModelChoice[] | undefined): ModelChoice | undefined {
  return models?.find((m) => m.default);
}

export function ModelName({ id, name }: { id: string; name: string | undefined }) {
  return (
    <span className={name ? undefined : 'tech'} title={id}>
      {name ?? id}
    </span>
  );
}

export function effortsOf(listed: Loaded<ModelChoice[]>, model: string | undefined): string[] {
  return listedModels(listed)?.find((m) => m.id === model)?.efforts ?? [];
}

export function effortTaken(listed: Loaded<ModelChoice[]>, model: string | undefined, effort: string | undefined): string | undefined {
  return effort !== undefined && (!listedModels(listed) || effortsOf(listed, model).includes(effort)) ? effort : undefined;
}

const tokens = new Intl.NumberFormat('en');

export function contextPercent(context: ContextUsage): number {
  return context.size > 0 ? Math.min(100, Math.round((context.used / context.size) * 100)) : 0;
}

export function ContextGauge({ context }: { context: ContextUsage }) {
  const percent = contextPercent(context);
  return (
    <span
      className="gauge"
      role="meter"
      aria-label="Context"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      title={`${tokens.format(context.used)} of ${tokens.format(context.size)} tokens of context used`}
    >
      <Gauge className="sm" aria-hidden />
      {percent}%
    </span>
  );
}

export function ModelMarker({ item, models }: { item: Extract<TranscriptItem, { kind: 'model' }>; models: readonly ModelChoice[] | undefined }) {
  const parts = [
    item.model !== undefined && (
      <span key="model">
        Model <ModelName id={item.model} name={modelNameIn(models, item.model)} />
      </span>
    ),
    item.effort !== undefined && (
      <span key="effort">
        Effort <span className="tech">{item.effort}</span>
      </span>
    ),
    item.primaryAgent !== undefined && <span key="primary-agent">Primary agent {item.primaryAgent}</span>,
  ].filter(Boolean);
  return (
    <div className="interruption" role="note">
      <Cpu className="sm" />
      <span>
        {parts.flatMap((part, i) => (i ? [', ', part] : [part]))} from the next prompt
      </span>
    </div>
  );
}

export function ModelGoneNote({ model, used }: { model: string; used?: string }) {
  return (
    <div className="interruption" role="note">
      <RefreshCwOff className="sm" />
      <span>
        {model} is no longer offered, so this run uses {used ? `the Project's default, ${used}` : "the agent's default model"}.
      </span>
    </div>
  );
}
