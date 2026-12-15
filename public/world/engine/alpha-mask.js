export const MAX_MASK_EDGE = 128;
export const MAX_CHARACTER_MASK_EDGE = 96;
export function maskEdgeFor(asset) {
  if (asset.id?.includes('_tietie_')) return 1; // Paired illustrations use the participants’ hit targets.
  if (asset.category === 'character-part') {
    return Math.max(16, Math.round(MAX_CHARACTER_MASK_EDGE * Math.max(asset.width, asset.height) / 960));
  }
  const maxEdge = asset.category === 'character' ? MAX_CHARACTER_MASK_EDGE : MAX_MASK_EDGE;
  return Math.min(maxEdge, asset.maskMaxEdge ?? maxEdge);
}

export function maskDimensions(width, height, maxEdge = MAX_MASK_EDGE) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { maskWidth: Math.max(1, Math.round(width * scale)), maskHeight: Math.max(1, Math.round(height * scale)) };
}

let scratch;
let releaseTimer;
export function sampleAlphaMask(image, width, height, maxEdge) {
  const sizes = maskDimensions(width, height, maxEdge);
  const { maskWidth, maskHeight } = sizes;
  const canvas = scratch ??= document.createElement('canvas');
  if (canvas.width !== maskWidth) canvas.width = maskWidth;
  if (canvas.height !== maskHeight) canvas.height = maskHeight;
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => { canvas.width = canvas.height = 0; }, 150);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, maskWidth, maskHeight);
  ctx.drawImage(image, 0, 0, maskWidth, maskHeight);
  const rgba = ctx.getImageData(0, 0, maskWidth, maskHeight).data;
  const mask = new Uint8Array(maskWidth * maskHeight);
  for (let i = 0; i < mask.length; i++) mask[i] = rgba[i * 4 + 3];
  return { ...sizes, mask };
}
