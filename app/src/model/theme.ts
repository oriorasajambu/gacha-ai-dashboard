// The reader's theme choice and the colour arithmetic behind the contrast checks. The page applies the
// choice as data-theme on <html>; 'system' removes the attribute so prefers-color-scheme decides.

export type ThemeChoice = 'system' | 'dark' | 'light';

export const THEME_KEY = 'gacha-ai-dashboard.theme';

const ORDER: readonly ThemeChoice[] = ['system', 'dark', 'light'];

/** A stored value, or 'system' when it is missing or not one we know. */
export function parseTheme(raw: string | null | undefined): ThemeChoice {
  return ORDER.includes(raw as ThemeChoice) ? (raw as ThemeChoice) : 'system';
}

/** The choice after this one, so one button walks through all three. */
export function nextTheme(choice: ThemeChoice): ThemeChoice {
  return ORDER[(ORDER.indexOf(choice) + 1) % ORDER.length]!;
}

export const THEME_NAMES: Record<ThemeChoice, string> = { system: 'Auto', dark: 'Dark', light: 'Light' };

/** The value for data-theme on <html>, or null to leave the system's choice in charge. */
export function themeAttribute(choice: ThemeChoice): string | null {
  return choice === 'system' ? null : choice;
}

/** Relative luminance of a #rrggbb colour, as WCAG 2.1 defines it. */
export function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** WCAG contrast ratio between two #rrggbb colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}
