/** View-only preferences. Provider selection, permissions and transcripts are unaffected. */
export const THEMES = [
  { id: 'host', name: 'Follow host', hint: 'Use VS Code or your system appearance.' },
  { id: 'midnight', name: 'Midnight', hint: 'Cool slate with clear blue focus.' },
  { id: 'paper', name: 'Paper', hint: 'A bright reading surface with dark ink.' },
  { id: 'forest', name: 'Forest', hint: 'Deep green with restrained mint accents.' },
] as const;
export type ThemeId = typeof THEMES[number]['id'];
export function themeId(value: unknown): ThemeId { return THEMES.some(item => item.id === value) ? value as ThemeId : 'host'; }
export function applyTheme(document: Document, value: unknown) { document.body.dataset.jarvisTheme = themeId(value); }
