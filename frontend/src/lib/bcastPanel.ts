/* ------------------------------------------------------------------ */
/* 找出特效廣播背景圖上的「寫字格」：一塊約 106×80 的圓角半透明框，      */
/* 多半貼在右上角，但每張圖位置略有不同。用邊緣強度找最像的那個矩形。      */
/* ------------------------------------------------------------------ */

export type Panel = { x: number; y: number; w: number; h: number };

/** 標準寫字格尺寸（原圖像素） */
export const PANEL_W = 106;
export const PANEL_H = 80;

/** 找不到時：照最常見的位置（距右邊 5、距上面 8） */
export function defaultPanel(w: number, h: number): Panel {
  const pw = Math.min(PANEL_W, w);
  const ph = Math.min(PANEL_H, h);
  return { x: Math.max(0, w - 5 - pw), y: Math.min(8, Math.max(0, h - ph)), w: pw, h: ph };
}

export function findPanel(img: HTMLImageElement): Panel {
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  const fallback = defaultPanel(W, H);
  if (W < PANEL_W + 4 || H < PANEL_H + 4 || W > 2000 || H > 1000) return fallback;
  let data: Uint8ClampedArray;
  try {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return fallback;
    g.drawImage(img, 0, 0);
    data = g.getImageData(0, 0, W, H).data;
  } catch {
    return fallback; // 圖床不允許跨網域讀取
  }
  // 亮度（透明的地方當成白色）
  const L = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const a = data[i * 4 + 3] / 255;
    L[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) * a + 255 * (1 - a);
  }
  // 垂直邊緣（左右框線）沿欄累加、水平邊緣（上下框線）沿列累加，之後 O(1) 取區段和
  const cx = new Float32Array((W + 1) * (H + 1)); // cx[x*(H+1)+y] = 第 x 欄 0..y-1 的 |L(x)-L(x-1)| 和
  const cy = new Float32Array((H + 1) * (W + 1)); // cy[y*(W+1)+x] = 第 y 列 0..x-1 的 |L(y)-L(y-1)| 和
  for (let x = 1; x < W; x++)
    for (let y = 0; y < H; y++) cx[x * (H + 1) + y + 1] = cx[x * (H + 1) + y] + Math.abs(L[y * W + x] - L[y * W + x - 1]);
  for (let y = 1; y < H; y++)
    for (let x = 0; x < W; x++) cy[y * (W + 1) + x + 1] = cy[y * (W + 1) + x] + Math.abs(L[y * W + x] - L[(y - 1) * W + x]);
  const colSum = (x: number, y0: number, y1: number) => cx[x * (H + 1) + y1] - cx[x * (H + 1) + y0];
  const rowSum = (y: number, x0: number, x1: number) => cy[y * (W + 1) + x1] - cy[y * (W + 1) + x0];

  let best = { s: 0, p: fallback };
  const m = 6; // 圓角不算
  for (let w = PANEL_W - 3; w <= PANEL_W + 3; w++)
    for (let h = PANEL_H - 3; h <= PANEL_H + 3; h++)
      for (let y = 1; y + h < H; y++)
        for (let x = Math.floor(W * 0.25); x + w < W; x++) {
          const v = (colSum(x, y + m, y + h - m) + colSum(x + w, y + m, y + h - m)) / (2 * (h - 2 * m));
          const hz = (rowSum(y, x + m, x + w - m) + rowSum(y + h, x + m, x + w - m)) / (2 * (w - 2 * m));
          // 四邊都要有邊：取較弱的一組為主，避免只對上背景裡的一條長線
          // 加上位置偏好：寫字格幾乎都在上緣 8px 左右、靠右邊（格子背景也有很多直線，光看邊緣會認錯）
          const gapR = W - (x + w);
          const prior = (Math.abs(y - 8) <= 4 ? 1 : 0.6) * (1 - Math.min(0.5, Math.max(0, gapR - 5) / 160));
          const s = (Math.min(v, hz) * 2 + v + hz) * prior;
          if (s > best.s) best = { s, p: { x, y, w, h } };
        }
  return best.s > 40 ? best.p : fallback;
}
