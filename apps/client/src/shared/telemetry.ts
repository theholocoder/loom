import type { Machine } from './scrub';

export interface RendererTelemetry {
  tracesSampleRate: number;
  machine: Machine;
}

const SWITCH = '--loom-telemetry=';

export function rendererTelemetryArgument(telemetry: RendererTelemetry): string {
  return `${SWITCH}${encodeURIComponent(JSON.stringify(telemetry))}`;
}

export function rendererTelemetryOf(argv: readonly string[]): RendererTelemetry | undefined {
  const arg = argv.find((a) => a.startsWith(SWITCH));
  if (!arg) return undefined;
  try {
    const parsed = JSON.parse(decodeURIComponent(arg.slice(SWITCH.length))) as Partial<RendererTelemetry>;
    return { tracesSampleRate: Number(parsed.tracesSampleRate) || 0, machine: parsed.machine ?? {} };
  } catch {
    return undefined;
  }
}
