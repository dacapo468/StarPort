import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../../public/theme-engine.js';
export const engine = globalThis.StarportThemeEngine;

export const accountSnapshot = 'account-theme.json';

export function readAccountTheme(dataDir) {
  if (!dataDir) return null;
  try {
    const raw = readFileSync(join(dataDir, accountSnapshot), 'utf8');
    if (raw.length > 6144) return null;
    const { activeId, theme } = JSON.parse(raw);
    if (engine.official.includes(activeId)) return { polarity: activeId };
    const valid = engine.validate(theme);
    if (valid) return engine.resolve({ ...valid, wallpaper: { kind: 'none' } });
  } catch {}
  return null;
}
