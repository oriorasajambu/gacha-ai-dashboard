// The colour tokens in styles.css: both dark blocks agree, and text and chart marks meet WCAG AA.

import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ThemeToggle } from '../app/src/components/ThemeToggle.tsx';
import { contrastRatio, luminance, nextTheme, parseTheme, themeAttribute } from '../app/src/model/theme.ts';

const css = readFileSync(new URL('../app/src/styles.css', import.meta.url), 'utf8');

/** The custom properties set inside the first block that follows `selector`. */
function tokens(selector: string): Map<string, string> {
  const at = css.indexOf(`${selector} {`);
  if (at < 0) throw new Error(`No block for ${selector}`);
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  return new Map([...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

const light = tokens(':root');
const dark = tokens(":root[data-theme='dark']");
const systemDark = tokens(":root:not([data-theme='light'])");

describe('theme tokens', () => {
  it('sets the same tokens in both dark blocks and in light', () => {
    expect([...systemDark]).toEqual([...dark]);
    expect([...light.keys()].sort()).toEqual([...dark.keys()].sort());
  });

  for (const [name, set] of [['light', light], ['dark', dark]] as const) {
    const grounds = ['bg', 'bg2', 'panel', 'panel2'].map((k) => set.get(k)!);

    it(`keeps text readable in ${name} (WCAG AA, 4.5:1)`, () => {
      for (const text of ['fg', 'muted', 'accent', 'data', 'warn', 'error']) {
        for (const ground of grounds) {
          expect(contrastRatio(set.get(text)!, ground), `${text} on ${ground}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(contrastRatio(set.get('on-accent')!, set.get('accent')!)).toBeGreaterThanOrEqual(4.5);
    });

    it(`keeps chart marks visible in ${name} (3:1)`, () => {
      for (const mark of ['good', 's1', 's2', 's3', 's4', 's5']) {
        for (const ground of grounds) {
          expect(contrastRatio(set.get(mark)!, ground), `${mark} on ${ground}`).toBeGreaterThanOrEqual(3);
        }
      }
    });
  }
});

describe('theme choice', () => {
  it('walks Auto, Dark, Light and back', () => {
    expect(nextTheme('system')).toBe('dark');
    expect(nextTheme('dark')).toBe('light');
    expect(nextTheme('light')).toBe('system');
  });

  it('reads stored values and falls back to the system', () => {
    expect(parseTheme('dark')).toBe('dark');
    expect(parseTheme(null)).toBe('system');
    expect(parseTheme('sepia')).toBe('system');
    expect(themeAttribute('system')).toBeNull();
    expect(themeAttribute('light')).toBe('light');
  });

  it('measures contrast the WCAG way', () => {
    expect(luminance('#ffffff')).toBeCloseTo(1);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21);
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2);
  });
});

describe('theme toggle', () => {
  it('starts on Auto with no stored choice and says what a press does', () => {
    const html = renderToStaticMarkup(<ThemeToggle />);
    expect(html).toContain('aria-label="Theme: Auto. Switch to Dark"');
    expect(html).toContain('>Auto</span>');
  });
});
