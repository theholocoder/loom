import { useEffect, useState } from 'react';

const VARIABLES = ['--bg', '--panel', '--panel2', '--hover', '--line', '--text', '--muted', '--accent', '--accent-text', '--ok', '--wait', '--err', '--p1', '--p2', '--p3', '--font', '--mono'];

type FontFile = () => Promise<{ default: string }>;
const FONT_FILES: Record<string, Record<number, FontFile>> = {
  Inter: {
    400: () => import('@fontsource/inter/files/inter-latin-400-normal.woff2?inline'),
    600: () => import('@fontsource/inter/files/inter-latin-600-normal.woff2?inline'),
  },
  'IBM Plex Sans': {
    400: () => import('@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-400-normal.woff2?inline'),
    600: () => import('@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2?inline'),
  },
  'Atkinson Hyperlegible': {
    400: () => import('@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal.woff2?inline'),
    700: () => import('@fontsource/atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal.woff2?inline'),
  },
  Figtree: {
    400: () => import('@fontsource/figtree/files/figtree-latin-400-normal.woff2?inline'),
    600: () => import('@fontsource/figtree/files/figtree-latin-600-normal.woff2?inline'),
  },
  'IBM Plex Mono': { 400: () => import('@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-400-normal.woff2?inline') },
  'JetBrains Mono': { 400: () => import('@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2?inline') },
  'Fira Code': { 400: () => import('@fontsource/fira-code/files/fira-code-latin-400-normal.woff2?inline') },
  'Source Code Pro': { 400: () => import('@fontsource/source-code-pro/files/source-code-pro-latin-400-normal.woff2?inline') },
};

export function pageThemeCss(): string {
  const root = document.documentElement;
  const computed = getComputedStyle(root);
  const variables = VARIABLES.map((name) => [name, computed.getPropertyValue(name).trim()]).filter(([, value]) => value);
  return `:root { color-scheme: ${root.style.colorScheme || 'normal'}; ${variables.map(([name, value]) => `${name}: ${value};`).join(' ')} }`;
}

async function fontFaces(css: string): Promise<string> {
  const families = Object.keys(FONT_FILES).filter((family) => css.includes(`"${family}"`));
  const faces = families.flatMap((family) =>
    Object.entries(FONT_FILES[family]!).map(async ([weight, load]) => `@font-face { font-family: "${family}"; font-weight: ${weight}; src: url("${(await load()).default}") format("woff2"); }`),
  );
  return (await Promise.all(faces)).join('\n');
}

export function usePageTheme(): string {
  const [css, setCss] = useState(pageThemeCss);
  const [fonts, setFonts] = useState('');
  useEffect(() => {
    const update = () => setCss(pageThemeCss());
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let current = true;
    fontFaces(css).then(
      (faces) => current && setFonts(faces),
      (error: unknown) => console.error("could not load a page's fonts:", error),
    );
    return () => {
      current = false;
    };
  }, [css]);
  return fonts ? `${css}\n${fonts}` : css;
}
