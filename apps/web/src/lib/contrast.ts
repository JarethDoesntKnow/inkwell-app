/** WCAG helpers: keep user-chosen accent colours readable in both themes. */
function rgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16)) as [number, number, number];
}
function lum([r, g, b]: [number, number, number]) {
  const f = (c: number) => {
    const x = c / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
export function contrast(a: string, b: string): number {
  const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
const hex = (c: [number, number, number]) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/** Mix `color` toward black or white until it reaches `ratio` against every background. */
export function readableOn(color: string, backgrounds: string[], ratio = 4.5): string {
  if (!/^#[0-9a-f]{3,6}$/i.test(color)) return color;
  const dark = lum(rgb(backgrounds[0])) < 0.3;
  const target: [number, number, number] = dark ? [255, 255, 255] : [0, 0, 0];
  const base = rgb(color);
  for (let t = 0; t <= 1.0001; t += 0.04) {
    const c = hex(base.map((v, i) => v + (target[i] - v) * t) as [number, number, number]);
    if (backgrounds.every((b) => contrast(c, b) >= ratio)) return c;
  }
  return hex(target);
}

/** Solid button colour behind white text (≥ 5.2:1 so hover brightness and fade-in stay ≥ 4.5:1). */
export function buttonOn(color: string): string {
  if (!/^#[0-9a-f]{3,6}$/i.test(color)) return color;
  const base = rgb(color);
  for (let t = 0; t <= 1.0001; t += 0.04) {
    const c = hex(base.map((v) => v * (1 - t)) as [number, number, number]);
    if (contrast(c, '#ffffff') >= 5.2) return c;
  }
  return '#000000';
}
