export const PROJECT_COLORS = {
  blue: { label: 'Blue' },
  orange: { label: 'Orange' },
  aqua: { label: 'Aqua' },
  yellow: { label: 'Yellow' },
  magenta: { label: 'Magenta' },
  green: { label: 'Green' },
  violet: { label: 'Violet' },
  red: { label: 'Red' },
} as const;

export type ProjectColor = keyof typeof PROJECT_COLORS;

export const PROJECT_COLOR_NAMES = Object.keys(PROJECT_COLORS) as ProjectColor[];

export function isProjectColor(value: unknown): value is ProjectColor {
  return typeof value === 'string' && Object.hasOwn(PROJECT_COLORS, value);
}

export function projectColorOf(value: unknown): ProjectColor {
  return isProjectColor(value) ? value : 'blue';
}

export function nextProjectColor(inUse: readonly ProjectColor[], removed: readonly ProjectColor[] = []): ProjectColor {
  const free = PROJECT_COLOR_NAMES.find((color) => !inUse.includes(color) && !removed.includes(color)) ?? PROJECT_COLOR_NAMES.find((color) => !inUse.includes(color));
  if (free) return free;
  const last = inUse.at(-1);
  return PROJECT_COLOR_NAMES[(last ? PROJECT_COLOR_NAMES.indexOf(last) + 1 : 0) % PROJECT_COLOR_NAMES.length]!;
}

export function byProjectName(a: { id: number; name: string }, b: { id: number; name: string }): number {
  return a.name.localeCompare(b.name) || a.id - b.id;
}

/** The longest name a Project takes, in characters. */
export const PROJECT_NAME_MAX = 60;

export function projectNameError(name: string): string | undefined {
  const trimmed = name.trim();
  if (!trimmed) return 'A Project needs a name.';
  if ([...trimmed].length > PROJECT_NAME_MAX) return `A Project's name takes at most ${PROJECT_NAME_MAX} characters.`;
  return undefined;
}

export const AVATAR_MAX = 2;

function graphemes(text: string): string[] {
  return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map((s) => s.segment);
}

export function avatarError(avatar: string): string | undefined {
  const text = avatar.trim();
  if (/\s/.test(text)) return 'An avatar has no spaces.';
  if (graphemes(text).length > AVATAR_MAX) return `An avatar takes at most ${AVATAR_MAX} characters, or one emoji.`;
  return undefined;
}

export function avatarText(project: { name: string; avatar?: string }): string {
  return project.avatar ?? graphemes(project.name.trim()).slice(0, AVATAR_MAX).join('').toUpperCase();
}

export const AVATAR_IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

/** The largest image an avatar takes, in bytes. */
export const AVATAR_IMAGE_MAX_BYTES = 1024 * 1024;
