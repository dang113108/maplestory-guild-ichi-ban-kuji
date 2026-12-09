import * as THREE from 'three';
import { netLayout, type FaceName, type Theme, type ThemeKey, type AssetSpec } from '../../theme/spec';
import { PAINT, SPACE } from '../../space';

/* ------------------------------------------------------------------ */
/* 籤箱與籤的貼圖。                                                     */
/* 預設風格用 canvas 依照展開圖規格畫出來；活動有自訂圖就改用自訂圖。       */
/* ------------------------------------------------------------------ */

// 依空間配色（貓尾草：牛皮紙＋朱紅；聯盟：冰藍＋暖橘）
const INK = PAINT.ink;
const VERMILION = PAINT.accent;
const CREAM = PAINT.cream;
const KRAFT = PAINT.base;
const SERIF = '"Noto Serif TC", "Noto Serif CJK TC", serif';

function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(h);
  return [c, c.getContext('2d')!] as const;
}

/** 牛皮紙底＋纖維斑點 */
function kraft(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, base = KRAFT) {
  ctx.fillStyle = base;
  ctx.fillRect(x, y, w, h);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < (w * h) / 110; i++) {
    ctx.fillStyle = rnd() < 0.5 ? `${PAINT.speckDark}${rnd() * 0.12})` : `${PAINT.speckLight}${rnd() * 0.12})`;
    ctx.fillRect(x + rnd() * w, y + rnd() * h, 1 + rnd() * 3, 1 + rnd() * 1.5);
  }
}

/** 套印偏移的字：先印朱紅，再錯位印墨色 */
function misprint(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, size: number) {
  ctx.font = `900 ${size}px ${SERIF}`;
  ctx.fillStyle = PAINT.accentSoft;
  ctx.fillText(text, x + size * 0.035, y + size * 0.025);
  ctx.fillStyle = INK;
  ctx.fillText(text, x, y);
}

function clip(s: string, n: number) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

/* ---------------- 預設：籤箱展開圖 ---------------- */

/** 各空間的預設籤箱插畫（public/stage，1640×1020＝展開圖 0.5 倍；正面窗戶是綠幕，載入後去背） */
const DEFAULT_NET_URL = `/stage/net-${SPACE.theme}.jpg`;

/** 預設插畫：正面最下方留白的那條印上活動名稱 */
function stampTitle(src: HTMLCanvasElement | HTMLImageElement, title: string): HTMLCanvasElement {
  const L = netLayout(0.5);
  const [c, ctx] = makeCanvas(L.width, L.height);
  ctx.drawImage(src, 0, 0, L.width, L.height);
  const fr = L.faces.front;
  const u = 0.5 * 400;
  const stripTop = L.win.y + L.win.h; // 窗戶下緣到正面底部
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `900 ${0.1 * u}px ${SERIF}`;
  ctx.fillStyle = INK;
  ctx.fillText(clip(title, 18), fr.x + fr.w / 2, (stripTop + fr.y + fr.h) / 2, fr.w - 0.2 * u);
  return c;
}

/** 依規格畫出預設的籤箱展開圖（scale 0.5 給 3D 用，1 給下載） */
export function drawDefaultNet(title: string, scale = 0.5): HTMLCanvasElement {
  const L = netLayout(scale);
  const [c, ctx] = makeCanvas(L.width, L.height);
  const f = L.faces;
  const u = scale * 400; // 每個 3D 單位的像素
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // 頂面、底面、背面、兩側：牛皮紙
  kraft(ctx, f.top.x, f.top.y, f.top.w, f.top.h);
  kraft(ctx, f.bottom.x, f.bottom.y, f.bottom.w, f.bottom.h, PAINT.faces[0]);
  kraft(ctx, f.back.x, f.back.y, f.back.w, f.back.h, PAINT.faces[1]);
  kraft(ctx, f.left.x, f.left.y, f.left.w, f.left.h, PAINT.faces[2]);
  kraft(ctx, f.right.x, f.right.y, f.right.w, f.right.h, PAINT.faces[2]);
  kraft(ctx, f.front.x, f.front.y, f.front.w, f.front.h);

  // 頂面：洞口外的印刷圓環
  const tc = { x: f.top.x + f.top.w / 2, y: f.top.y + f.top.h / 2 };
  ctx.strokeStyle = VERMILION;
  ctx.lineWidth = 0.05 * u;
  ctx.beginPath();
  ctx.arc(tc.x, tc.y, L.holeR + 0.14 * u, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = INK;
  ctx.font = `900 ${0.16 * u}px ${SERIF}`;
  ctx.fillText('↓ 一 次 一 張 ↓', tc.x, f.top.y + 0.17 * u);

  // 正面
  const fr = f.front;
  ctx.fillStyle = VERMILION;
  ctx.fillRect(fr.x, fr.y, fr.w, 0.35 * u);
  ctx.fillStyle = INK;
  ctx.fillRect(fr.x, fr.y + 0.35 * u, fr.w, 0.02 * u);
  ctx.font = `900 ${0.23 * u}px ${SERIF}`;
  ctx.fillStyle = CREAM;
  ctx.fillText('一番賞', fr.x + fr.w / 2, fr.y + 0.185 * u);
  ctx.fillStyle = INK;
  ctx.fillRect(fr.x, fr.y + fr.h - 0.24 * u, fr.w, 0.015 * u);
  ctx.font = `600 ${0.085 * u}px ${SERIF}`;
  ctx.fillText(clip(title, 18), fr.x + fr.w / 2, fr.y + fr.h - 0.12 * u);
  // 透明窗
  const w = L.win;
  ctx.clearRect(w.x, w.y, w.w, w.h);
  ctx.fillStyle = 'rgba(255,248,235,0.07)';
  ctx.fillRect(w.x, w.y, w.w, w.h);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 0.015 * u;
  ctx.strokeRect(w.x, w.y, w.w, w.h);
  ctx.fillStyle = 'rgba(255,255,255,0.18)';
  ctx.beginPath();
  ctx.moveTo(w.x + 0.07 * u, w.y + 0.025 * u);
  ctx.lineTo(w.x + 0.27 * u, w.y + 0.025 * u);
  ctx.lineTo(w.x + 0.025 * u, w.y + 0.27 * u);
  ctx.lineTo(w.x + 0.025 * u, w.y + 0.07 * u);
  ctx.closePath();
  ctx.fill();

  // 兩側：直排大字＋圓章
  for (const s of [f.left, f.right]) {
    ctx.fillStyle = INK;
    ctx.fillRect(s.x + 0.07 * u, s.y + 0.07 * u, s.w - 0.14 * u, 0.015 * u);
    ctx.fillRect(s.x + 0.07 * u, s.y + s.h - 0.085 * u, s.w - 0.14 * u, 0.015 * u);
    ['抽', '籤', '箱'].forEach((ch, i) => misprint(ctx, ch, s.x + s.w / 2, s.y + 0.36 * u + i * 0.42 * u, 0.36 * u));
    const cx = s.x + s.w - 0.27 * u;
    const cy = s.y + s.h - 0.3 * u;
    ctx.strokeStyle = VERMILION;
    ctx.lineWidth = 0.02 * u;
    ctx.beginPath();
    ctx.arc(cx, cy, 0.13 * u, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = VERMILION;
    ctx.font = `900 ${0.095 * u}px ${SERIF}`;
    ctx.fillText(SPACE.seal[0], cx, cy - 0.05 * u);
    ctx.fillText(SPACE.seal[1], cx, cy + 0.055 * u);
  }

  // 背面
  const bk = f.back;
  misprint(ctx, SPACE.title, bk.x + bk.w / 2, bk.y + bk.h / 2, 0.3 * u);

  return c;
}

/** 預設的籤面 */
export function drawDefaultTicket(scale = 0.4): HTMLCanvasElement {
  const W = 680 * scale;
  const H = 440 * scale;
  const [c, ctx] = makeCanvas(W, H);
  ctx.fillStyle = CREAM;
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.rotate(-0.5);
  ctx.fillStyle = VERMILION;
  ctx.fillRect(-W, -H * 0.1, W * 2, H * 0.2);
  ctx.restore();
  ctx.setLineDash([W * 0.025, W * 0.025]);
  ctx.strokeStyle = 'rgba(33,26,20,0.45)';
  ctx.lineWidth = W * 0.012;
  ctx.beginPath();
  ctx.moveTo(W / 2, 0);
  ctx.lineTo(W / 2, H);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = INK;
  ctx.lineWidth = W * 0.024;
  ctx.strokeRect(0, 0, W, H);
  return c;
}

/* ---------------- 規格範本（給 AI 或設計者參考） ---------------- */

const FACE_LABEL: Record<FaceName, string> = { top: '頂面', left: '左側', front: '正面', right: '右側', back: '背面', bottom: '底面' };

/** 展開圖的規格範本：摺線、尺寸、抽籤孔、建議透明窗 */
export function drawNetGuide(): HTMLCanvasElement {
  const L = netLayout(1);
  const [c, ctx] = makeCanvas(L.width, L.height);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, L.width, L.height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  (Object.keys(L.faces) as FaceName[]).forEach((k, i) => {
    const r = L.faces[k];
    ctx.fillStyle = ['#fde9e4', '#e7eef8', '#fff6dc', '#e7eef8', '#eaf4ec', '#f1ece4'][i];
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = '#555';
    ctx.lineWidth = 4;
    ctx.setLineDash([24, 14]);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.setLineDash([]);
    ctx.fillStyle = '#333';
    ctx.font = `700 ${Math.min(r.w, r.h) * 0.16}px sans-serif`;
    ctx.fillText(FACE_LABEL[k], r.x + r.w / 2, r.y + r.h / 2 - Math.min(r.w, r.h) * 0.1);
    ctx.font = `400 ${Math.min(r.w, r.h) * 0.075}px sans-serif`;
    ctx.fillText(`${r.w} × ${r.h} px`, r.x + r.w / 2, r.y + r.h / 2 + Math.min(r.w, r.h) * 0.08);
  });
  const t = L.faces.top;
  ctx.strokeStyle = VERMILION;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(t.x + t.w / 2, t.y + t.h / 2, L.holeR, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = VERMILION;
  ctx.font = '600 36px sans-serif';
  ctx.fillText('抽籤孔（不顯示）', t.x + t.w / 2, t.y + t.h / 2 + L.holeR + 40);
  const w = L.win;
  ctx.strokeStyle = '#2f6b4f';
  ctx.setLineDash([16, 10]);
  ctx.strokeRect(w.x, w.y, w.w, w.h);
  ctx.setLineDash([]);
  ctx.fillStyle = '#2f6b4f';
  ctx.font = '600 34px sans-serif';
  ctx.fillText('建議透明窗（可看到箱內的籤）', w.x + w.w / 2, w.y + w.h - 30);
  ctx.fillStyle = '#888';
  ctx.font = '400 40px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(`籤箱展開圖  ${L.width} × ${L.height} px  —  十字形以外的區域不會用到`, 40, L.height - 60);
  return c;
}

/** 其他平面素材的規格範本：尺寸、安全範圍 */
export function drawFlatGuide(spec: AssetSpec): HTMLCanvasElement {
  const [c, ctx] = makeCanvas(spec.width, spec.height);
  const s = Math.min(spec.width, spec.height);
  ctx.fillStyle = '#f4f1ea';
  ctx.fillRect(0, 0, spec.width, spec.height);
  ctx.strokeStyle = '#999';
  ctx.lineWidth = Math.max(2, s * 0.006);
  ctx.setLineDash([s * 0.03, s * 0.02]);
  const m = spec.key === 'posterHead' ? spec.width * 0.05 : s * 0.06;
  ctx.strokeRect(m, m, spec.width - 2 * m, spec.height - 2 * m);
  ctx.setLineDash([]);
  if (spec.key === 'seal') {
    ctx.fillStyle = PAINT.accentSoft.replace(/[\d.]+\)$/, '0.15)');
    ctx.fillRect(spec.width * 0.75, 0, spec.width * 0.25, spec.height);
  }
  if (spec.key === 'stageBg') {
    // 籤箱會擋住的範圍
    ctx.fillStyle = 'rgba(0,0,0,0.08)';
    ctx.fillRect(spec.width * 0.25, spec.height * 0.25, spec.width * 0.5, spec.height * 0.6);
    ctx.fillStyle = '#666';
    ctx.font = `600 ${s * 0.04}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('籤箱位置（會被擋住）', spec.width / 2, spec.height * 0.8);
  }
  if (spec.key === 'ticket') {
    ctx.strokeStyle = VERMILION;
    ctx.beginPath();
    ctx.moveTo(spec.width / 2, 0);
    ctx.lineTo(spec.width / 2, spec.height);
    ctx.stroke();
  }
  ctx.fillStyle = '#444';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${s * 0.09}px sans-serif`;
  ctx.fillText(spec.label, spec.width / 2, spec.height / 2 - s * 0.06);
  ctx.font = `400 ${s * 0.05}px sans-serif`;
  ctx.fillText(`${spec.width} × ${spec.height} px`, spec.width / 2, spec.height / 2 + s * 0.06);
  return c;
}

/** 預設的籤箱背景：中央亮、四周暗的聚光＋網點（和網頁上的預設一樣） */
export function drawDefaultStage(scale = 1): HTMLCanvasElement {
  const w = 1600 * scale;
  const h = 1000 * scale;
  const [c, ctx] = makeCanvas(w, h);
  const [inner, mid, outer] = PAINT.stage;
  const g = ctx.createRadialGradient(w / 2, h * 0.3, 0, w / 2, h * 0.3, Math.hypot(w / 2, h * 0.7));
  g.addColorStop(0, inner);
  g.addColorStop(0.6, mid);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  const step = Math.max(4, 8 * scale * 2);
  ctx.fillStyle = PAINT.speckDark + '0.08)';
  for (let y = step / 2; y < h; y += step) for (let x = step / 2; x < w; x += step) ctx.fillRect(x, y, Math.max(1, scale * 2), Math.max(1, scale * 2));
  return c;
}

/* ---------------- 3D 用的貼圖 ---------------- */

function toTexture(src: HTMLCanvasElement | HTMLImageElement) {
  const t = src instanceof HTMLCanvasElement ? new THREE.CanvasTexture(src) : new THREE.Texture(src);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** 自訂圖最多等這麼久，載不完就用預設圖（不讓籤箱一直停在「準備中」） */
const IMAGE_TIMEOUT_MS = 8000;

/** 籤箱各階段的時間點（排查用，只記在 window 上） */
export function stageMark(k: string) {
  const w = window as unknown as { __kujiStage?: Record<string, string> };
  (w.__kujiStage ||= {})[k] = `${Math.round(performance.now())}${document.hidden ? ' hidden' : ''}`;
}

/** 載入自訂圖：必須允許跨網域（CORS），否則 WebGL 不能使用 */
function loadImage(url: string, timeoutMs = 0): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const t = timeoutMs ? window.setTimeout(() => reject(new Error('load timeout')), timeoutMs) : 0;
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    const tag = url.split('/').pop()?.slice(0, 12) || 'img';
    img.onload = () => {
      clearTimeout(t);
      stageMark('load:' + tag);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(t);
      stageMark('error:' + tag);
      reject(new Error('load failed'));
    };
    img.src = url;
  });
}

export interface StageTextures {
  /** 每一面各自一份（共用同一張圖，只是 offset/repeat 不同） */
  faces: Record<FaceName, THREE.Texture>;
  ticket: THREE.Texture;
  /** 自訂圖載入失敗、改用預設的部位 */
  failed: ThemeKey[];
}

function sliceNet(base: THREE.Texture): Record<FaceName, THREE.Texture> {
  const L = netLayout(1);
  const out = {} as Record<FaceName, THREE.Texture>;
  (Object.keys(L.faces) as FaceName[]).forEach((k) => {
    const r = L.faces[k];
    const t = base.clone();
    t.repeat.set(r.w / L.width, r.h / L.height);
    t.offset.set(r.x / L.width, 1 - (r.y + r.h) / L.height);
    t.needsUpdate = true;
    out[k] = t;
  });
  return out;
}

/**
 * 正面透明窗的綠幕去背：AI 產圖通常給不出透明 PNG，所以提示詞請它把窗戶填純綠色 #00FF00。
 * 只處理正面那一塊，而且要正面有足夠多的純綠色才動手，避免誤傷本來就用綠色的設計。
 * 圖本身已有透明窗（真的 PNG 透明）時不會有綠色，自然不受影響。
 */
export function keyOutWindow(img: HTMLImageElement): HTMLCanvasElement | HTMLImageElement {
  const L = netLayout(1);
  const W = img.naturalWidth;
  const H = img.naturalHeight;
  if (!W || !H) throw new Error('empty image'); // 沒有尺寸的圖（例如部分 SVG）：交給外面退回預設展開圖
  const sx = W / L.width;
  const sy = H / L.height;
  const f = L.faces.front;
  const rx = Math.round(f.x * sx);
  const ry = Math.round(f.y * sy);
  const rw = Math.round(f.w * sx);
  const rh = Math.round(f.h * sy);
  const [c, ctx] = makeCanvas(W, H);
  ctx.drawImage(img, 0, 0);
  let data: ImageData;
  try {
    data = ctx.getImageData(rx, ry, rw, rh);
  } catch {
    return img; // 不允許讀像素（CORS）就原圖使用
  }
  const px = data.data;
  let green = 0;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    if (g > 180 && r < 110 && b < 110) green++;
  }
  if (green < (px.length / 4) * 0.03) return img;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const spill = g - Math.max(r, b); // 綠得多明顯
    if (spill > 90 && g > 120) {
      px[i + 3] = 0;
    } else if (spill > 40 && g > 90) {
      // 邊緣半透明並去掉綠色溢色，避免窗框一圈綠邊
      px[i + 3] = Math.round(px[i + 3] * (1 - (spill - 40) / 50));
      px[i + 1] = Math.max(r, b);
    }
  }
  ctx.putImageData(data, rx, ry);
  return c;
}

export async function makeStageTextures(title: string, theme: Theme = {}): Promise<StageTextures> {
  // 字型只有預設展開圖（印活動名稱）用得到：先開始載，有自訂展開圖就不等它
  const fonts = Promise.all([
    document.fonts.load(`900 64px "Noto Serif TC"`, '一番賞公會抽籤箱貓尾草印次張' + SPACE.title + SPACE.seal.join('') + title),
    document.fonts.load(`600 32px "Noto Serif TC"`, title),
  ]).catch(() => {
    /* 字型載不到就用系統字 */
  });
  const failed: ThemeKey[] = [];
  const [netImg, ticketImg] = await Promise.all(
    (['boxNet', 'ticket'] as const).map((k) =>
      theme[k]
        ? loadImage(theme[k]!, IMAGE_TIMEOUT_MS).catch(() => {
            failed.push(k);
            return null;
          })
        : Promise.resolve(null),
    ),
  );
  // 沒有自訂展開圖：用這個空間的預設插畫（載不到就用程式畫的）
  const defaultImg = netImg ? null : await loadImage(DEFAULT_NET_URL, IMAGE_TIMEOUT_MS).catch(() => null);
  // 要印活動名稱（預設插畫或程式畫的）時才等字型，最多 2.5 秒：網路慢時寧可先用系統字，也不要籤箱一直出不來
  if (!netImg) await Promise.race([fonts, new Promise((r) => setTimeout(r, 2500))]);
  let netSrc: HTMLCanvasElement | HTMLImageElement;
  try {
    if (netImg) netSrc = keyOutWindow(netImg);
    else if (defaultImg) {
      try {
        netSrc = stampTitle(keyOutWindow(defaultImg), title);
      } catch {
        netSrc = drawDefaultNet(title);
      }
    } else netSrc = drawDefaultNet(title);
  } catch {
    // 圖讀進來但處理失敗（解碼、記憶體不足等）：改用預設展開圖
    if (netImg) failed.push('boxNet');
    netSrc = drawDefaultNet(title);
  }
  stageMark('netReady');
  const net = toTexture(netSrc);
  const ticket = toTexture(ticketImg || drawDefaultTicket());
  return { faces: sliceNet(net), ticket, failed };
}

/** 測試圖片能不能被 3D 使用（管理介面用） */
export async function probeWebglImage(url: string): Promise<{ ok: boolean; width?: number; height?: number }> {
  try {
    const img = await loadImage(url);
    // 能畫到 canvas 並讀回像素才代表 CORS 正常
    const [c, ctx] = makeCanvas(4, 4);
    ctx.drawImage(img, 0, 0, 4, 4);
    ctx.getImageData(0, 0, 1, 1);
    void c;
    return { ok: true, width: img.naturalWidth, height: img.naturalHeight };
  } catch {
    return { ok: false };
  }
}
