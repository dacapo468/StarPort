const palettes = {
  sea: ['#173449', '#224b66', '#306282', '#e0edf7', '#a0d4f3'],
  port: ['#0b1820', '#16303b', '#224856', '#e2eff4', '#5fd8ff'],
  'deep-space': ['#1d1d1c', '#343230', '#4c4843', '#efebe4', '#dfb87d'],
  light: ['#fcfaf4', '#e7e3da', '#d2ccc0', '#30332e', '#245f92'],
};

export function drawHostScreen(ctx, transform, state, light, time, opacity = 1) {
  const { x, y, box, scaleX, scaleY, rotation } = transform;
  const theme = Object.hasOwn(palettes, state?.theme) ? state.theme : 'sea';
  const [back, panel, message, ink, accent] = palettes[theme];
  ctx.save();
  ctx.globalAlpha *= opacity;
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.scale(scaleX, scaleY);
  // The monitor glass occupies pixels 300–660 × 40–212 of the original 960 × 896 sprite.
  ctx.translate(box.x + box.width * 300 / 960, box.y + box.height * 40 / 896);
  ctx.scale(box.width / 960, box.height / 896);
  ctx.beginPath();
  ctx.roundRect(0, 0, 360, 172, 10);
  ctx.clip();

  // Keep the UI upright when the furniture is mirrored.
  if (scaleX < 0) {
    ctx.translate(360, 0);
    ctx.scale(-1, 1);
  }

  const block = (left, top, width, height, radius, color) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(left, top, width, height, radius);
    ctx.fill();
  };
  block(0, 0, 360, 172, 0, back);
  block(0, 0, 360, 24, 0, panel);
  block(13, 9, 7, 7, 2, accent);
  block(25, 11, 39, 3, 1.5, ink);
  block(313, 11, 26, 3, 1.5, accent);

  block(7, 30, 70, 135, 6, panel);
  block(83, 30, 184, 135, 6, panel);
  block(273, 30, 80, 135, 6, panel);
  const line = (left, top, width, color = ink) => block(left, top, width, 3, 1.5, color);
  for (let row = 0; row < 5; row++) {
    const top = 42 + row * 21;
    if (row === 0) block(11, top - 4, 62, 14, 4, message);
    block(15, top - 1, 5, 5, 1.5, accent);
    line(25, top, 35 - (row % 3) * 6);
  }
  for (let row = 0; row < 3; row++) {
    const top = 47 + row * 34;
    block(282, top - 6, 13, 13, 5, row === 0 ? accent : message);
    line(301, top - 2, 33);
    line(301, top + 5, 21, accent);
  }
  block(164, 42, 94, 18, 6, message);
  line(176, 50, 71);
  block(93, 70, 148, 62, 7, message);
  line(105, 81, 106);
  line(105, 92, 92);
  line(105, 103, 114);
  if (state?.workbenchRunning) {
    ctx.globalAlpha = opacity * (.62 + .28 * Math.sin(time * 1.9));
    line(105, 114, 48 + 10 * Math.sin(time * 1.1), accent);
    ctx.globalAlpha = opacity;
  } else line(105, 114, 46);
  block(93, 145, 164, 12, 5, back);
  line(103, 149, 35, accent);

  if (state?.workbenchAttention) {
    const glow = .8 + .18 * Math.sin(time * 2);
    ctx.globalAlpha = opacity * glow;
    block(343, 7, 10, 10, 5, '#ffcf81');
    ctx.globalAlpha = opacity;
  }
  const glass = ctx.createLinearGradient(0, 0, 360, 172);
  glass.addColorStop(0, theme === 'light' ? 'rgba(255,241,218,.06)' : 'rgba(255,241,218,.12)');
  glass.addColorStop(.57, 'rgba(255,241,218,0)');
  glass.addColorStop(1, theme === 'light' ? 'rgba(255,253,247,.065)' : 'rgba(169,219,255,.13)');
  ctx.fillStyle = glass;
  ctx.fillRect(0, 0, 360, 172);
  const tint = theme === 'light' ? '49,46,41' : '18,17,43';
  ctx.fillStyle = 'rgba(' + tint + ',' + light.dark * .17 + ')';
  ctx.fillRect(0, 0, 360, 172);
  ctx.restore();
}
