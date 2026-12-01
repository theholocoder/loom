export function attempt(onError: (message: string | undefined) => void, run: () => Promise<unknown>): void {
  onError(undefined);
  run().catch((e: unknown) => onError((e as Error).message));
}
