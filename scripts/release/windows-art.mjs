import { join } from 'node:path';
import sharp from 'sharp';

// Inno 6 uses Win32 paths. Reserve the separator and terminating NUL for each file,
// and room for an 8.3 filename when creating its parent directory.
export function maxInstallDirLength(entries) {
  let limit = 247;
  for (const entry of entries) {
    const parent = Math.max(entry.lastIndexOf('/'), entry.lastIndexOf('\\'));
    limit = Math.min(limit, 258 - entry.length, 246 - parent);
  }
  if (limit < 3) throw Error('A Windows payload path is too long for Inno Setup.');
  return limit;
}

// Inno stretches the backdrop to the wizard. Keep type and controls native at every DPI.
export async function renderWizard(stage) {
  const wallpaper = join(import.meta.dirname, '../../public/assets/deep-space.webp');
  const width = 1440, height = 960;
  for (const dark of [true, false]) {
    const paper = dark ? '#0c0f13' : '#faf9f7';
    const veil = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <defs><linearGradient id="veil" x1="0" y1="0" x2="1" y2=".45">
        <stop stop-color="${paper}" stop-opacity="1"/>
        <stop offset=".48" stop-color="${paper}" stop-opacity="${dark ? .78 : .98}"/>
        <stop offset="1" stop-color="${paper}" stop-opacity="${dark ? .22 : .84}"/>
      </linearGradient></defs>
      <rect width="100%" height="100%" fill="url(#veil)"/>
    </svg>`);
    const source = sharp(wallpaper).resize(width, height, { position: 'right' });
    // Tint the photograph alone so Clear Sky's paper background stays neutral.
    const background = dark ? source : sharp(await source.tint('#8daecc').png().toBuffer());
    await background.composite([{ input: veil }]).png()
      .toFile(join(stage, dark ? 'deep-space.png' : 'clear-sky.png'));
  }
}
