export function loomToolOf(name: string | undefined): string | undefined {
  return /^(?:mcp__)?loom(?:__|[_.:-])([a-z_]+)$/i.exec(name?.trim() ?? '')?.[1]?.toLowerCase();
}
