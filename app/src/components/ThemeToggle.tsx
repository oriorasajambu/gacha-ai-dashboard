import { useEffect, useState } from 'react';
import { nextTheme, parseTheme, THEME_KEY, THEME_NAMES, themeAttribute, type ThemeChoice } from '../model/theme.ts';

function stored(): ThemeChoice {
  try {
    return parseTheme(typeof localStorage === 'undefined' ? null : localStorage.getItem(THEME_KEY));
  } catch {
    return 'system';
  }
}

/** One button that walks Auto, Dark and Light. index.html applies the stored choice before the first
 * paint, so this only keeps it in step afterwards. */
export function ThemeToggle() {
  const [choice, setChoice] = useState<ThemeChoice>(stored);

  useEffect(() => {
    const value = themeAttribute(choice);
    if (value) document.documentElement.dataset.theme = value;
    else delete document.documentElement.dataset.theme;
    try {
      if (choice === 'system') localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, choice);
    } catch {
      // Private browsing can refuse storage; the choice still holds for this visit.
    }
  }, [choice]);

  const next = nextTheme(choice);
  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={() => setChoice(next)}
      aria-label={`Theme: ${THEME_NAMES[choice]}. Switch to ${THEME_NAMES[next]}`}
      title={`Switch to ${THEME_NAMES[next]}`}
    >
      <span aria-hidden="true" className="theme-icon">{choice === 'dark' ? '☾' : choice === 'light' ? '☀' : '◐'}</span>
      <span className="theme-name">{THEME_NAMES[choice]}</span>
    </button>
  );
}
