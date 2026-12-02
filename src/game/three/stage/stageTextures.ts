import * as THREE from 'three';

/** Draw into an offscreen canvas and wrap it as a texture (sRGB colour by default). */
export function canvasTexture(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  opts: { repeat?: [number, number]; color?: boolean } = {}
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = opts.color === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  if (opts.repeat) {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(opts.repeat[0], opts.repeat[1]);
  }
  return tex;
}

export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Fine per-pixel noise over the whole canvas (fabric pile, stone grain, asphalt). */
export function speckle(ctx: CanvasRenderingContext2D, w: number, h: number, amount: number, seed = 1): void {
  const img = ctx.getImageData(0, 0, w, h);
  const r = rng(seed);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (r() - 0.5) * amount;
    img.data[i] = Math.max(0, Math.min(255, img.data[i] + n));
    img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1] + n));
    img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2] + n));
  }
  ctx.putImageData(img, 0, 0);
}

export function verticalGradient(stops: Array<[number, string]>): THREE.CanvasTexture {
  return canvasTexture(4, 512, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, 0, 0, h);
    for (const [t, col] of stops) g.addColorStop(t, col);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
}

/** Indian tricolour with a 24-spoke chakra. */
export function tricolourTexture(): THREE.CanvasTexture {
  return canvasTexture(300, 200, (ctx, w, h) => {
    const band = h / 3;
    ctx.fillStyle = '#ff9933';
    ctx.fillRect(0, 0, w, band);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, band, w, band);
    ctx.fillStyle = '#138808';
    ctx.fillRect(0, band * 2, w, band);
    drawChakra(ctx, w / 2, h / 2, band * 0.42, '#000080', 2);
  });
}

export function drawChakra(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, color: string, line: number): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = line;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy, r * 0.16, 0, Math.PI * 2);
  ctx.fill();
}

/** Hand-painted style sign: coloured board, border and bold lettering. */
export function signTexture(text: string, bg: string, fg: string, w = 512, h = 128): THREE.CanvasTexture {
  return canvasTexture(w, h, (ctx) => {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = fg;
    ctx.lineWidth = Math.max(4, h * 0.05);
    ctx.strokeRect(ctx.lineWidth, ctx.lineWidth, w - ctx.lineWidth * 2, h - ctx.lineWidth * 2);
    ctx.fillStyle = fg;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    let size = h * 0.56;
    ctx.font = `900 ${size}px "Chakra Petch", "Arial Black", sans-serif`;
    while (ctx.measureText(text).width > w * 0.88 && size > 10) {
      size -= 2;
      ctx.font = `900 ${size}px "Chakra Petch", "Arial Black", sans-serif`;
    }
    ctx.fillText(text, w / 2, h / 2 + 2);
    speckle(ctx, w, h, 14, text.length);
  });
}
