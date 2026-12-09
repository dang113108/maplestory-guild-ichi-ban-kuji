import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { api } from '../api/client';
import { currentMe } from '../lib/session';
import { useUI } from './AppUI';

/* ------------------------------------------------------------------ */
/* 圖片工具：裁切成指定尺寸、去背（點選顏色變透明）、轉成 WebP 後上傳或下載。   */
/* 全部在瀏覽器內處理，原圖不會送到任何地方。                                 */
/* ------------------------------------------------------------------ */

export interface ImageTarget {
  width: number;
  height: number;
  label: string;
  /** 上傳種類（對應後端 UPLOAD_KINDS） */
  kind: string;
  /** 空字串 = 建立新活動時的封面 */
  eventId: string;
  /** 預設開啟綠幕去背（籤箱透明窗） */
  greenScreen?: boolean;
}

type Rgb = [number, number, number];
const GREEN: Rgb = [0, 255, 0];
const MAX_UPLOAD = 4.5 * 1024 * 1024;
const PREVIEW_MAX = 560;
/** 輸出長邊上限：再大肉眼看不出差別，只是檔案變大、手機載入變慢（3D 貼圖也吃顯示卡記憶體） */
const OUT_MAX = 2560;
/** 目標檔案大小：每像素約 0.07 byte，介於 150～450 KB（畫質從高往下試，壓得下就停） */
const sizeBudget = (w: number, h: number) => Math.min(450, Math.max(150, (w * h * 0.07) / 1024)) * 1024;

/** 實際輸出尺寸：等比縮到長邊不超過 OUT_MAX */
export function outSize(W: number, H: number) {
  const k = Math.min(1, OUT_MAX / Math.max(W, H));
  return { w: Math.round(W * k), h: Math.round(H * k) };
}

/** 「編輯／上傳」按鈕＋工具視窗；完成後回傳圖片網址（上傳）或下載檔案 */
/** 開啟圖片工具的按鈕；children / className 可以換成自訂的樣子（例如整張縮圖可以點） */
export function ImageToolButton({ target, onUrl, currentUrl, children, className, label }: { target: ImageTarget; onUrl: (url: string) => void; currentUrl?: string; children?: ReactNode; className?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className || 'btn btn--small'} aria-label={label} onClick={() => setOpen(true)}>
        {children ?? (currentMe()?.uploadEnabled ? '上傳／編輯圖片' : '編輯圖片')}
      </button>
      <AnimatePresence>{open && <ImageTool target={target} initialUrl={currentUrl} onClose={() => setOpen(false)} onUrl={onUrl} />}</AnimatePresence>
    </>
  );
}

function loadFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('load'));
    img.src = url;
  });
}

function loadFromFile(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url); // 解碼好了就不需要這個網址（不釋放會一直佔記憶體到關分頁）
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('decode'));
    };
    img.src = url;
  });
}

/** 依目前的裁切參數把圖畫到 w×h 的畫布，並套用去背 */
function render(img: HTMLImageElement, w: number, h: number, view: View, keys: Rgb[], tol: number, soft: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  const k = w / view.outW; // 預覽用較小的畫布時等比縮放
  const s = view.scale * k;
  ctx.imageSmoothingQuality = 'high';
  if (view.bg) {
    ctx.fillStyle = view.bg;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(img, view.ox * k, view.oy * k, img.naturalWidth * s, img.naturalHeight * s);
  if (keys.length) chromaKey(ctx, w, h, keys, tol, soft);
  return c;
}

/** 與任一指定顏色夠接近的像素變透明；邊緣依 soft 漸變，並去除綠色溢色 */
function chromaKey(ctx: CanvasRenderingContext2D, w: number, h: number, keys: Rgb[], tol: number, soft: number) {
  const data = ctx.getImageData(0, 0, w, h);
  const p = data.data;
  const t2 = tol * tol;
  const o2 = (tol + soft) * (tol + soft);
  for (let i = 0; i < p.length; i += 4) {
    if (p[i + 3] === 0) continue;
    let best = Infinity;
    for (const [r, g, b] of keys) {
      const dr = p[i] - r, dg = p[i + 1] - g, db = p[i + 2] - b;
      const d = dr * dr + dg * dg + db * db;
      if (d < best) best = d;
    }
    if (best <= t2) {
      p[i + 3] = 0;
    } else if (best < o2) {
      const a = (Math.sqrt(best) - tol) / Math.max(1, soft);
      p[i + 3] = Math.round(p[i + 3] * a);
      // 綠幕邊緣常殘留綠色，壓回到紅藍的較大值
      const mx = Math.max(p[i], p[i + 2]);
      if (p[i + 1] > mx) p[i + 1] = mx + (p[i + 1] - mx) * a;
    }
  }
  ctx.putImageData(data, 0, 0);
}

function toBlob(c: HTMLCanvasElement, type: string, q?: number): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), type, q));
}

/** 轉成 WebP：畫質從高往下試，壓到目標大小以內就停；瀏覽器不支援 WebP 時改用 PNG */
async function encode(c: HTMLCanvasElement): Promise<Blob> {
  const budget = sizeBudget(c.width, c.height);
  let last: Blob | null = null;
  for (const q of [0.86, 0.8, 0.74, 0.68, 0.62]) {
    const b = await toBlob(c, 'image/webp', q);
    if (b.type !== 'image/webp') return toBlob(c, 'image/png');
    if (b.size <= budget) return b;
    last = b;
  }
  // 壓不到目標（很花的圖）：用最後一版，仍不得超過上傳上限
  if (last && last.size <= MAX_UPLOAD) return last;
  return toBlob(c, 'image/webp', 0.5);
}

/** 別站的圖不能直接讀像素：請圖片伺服器代抓（要有上傳權限） */
async function fetchViaProxy(url: string, eventId: string, kind: string): Promise<Blob> {
  const { ticket, uploadUrl } = await api<{ ticket: string; uploadUrl: string }>('upload.ticket', { eventId, kind });
  // 圖片伺服器那邊最多等 15 秒；這邊多留一點，還是沒回應就放棄，不要一直卡在「讀取中」
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 30_000);
  const fail = (e: unknown, msg: string): never => {
    throw new Error((e as Error)?.name === 'AbortError' ? '那個網站太慢了，請下載後用「選擇檔案」開啟' : msg);
  };
  try {
    const res = await fetch(uploadUrl.replace(/\/+$/, '') + '/fetch', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + ticket, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      signal: ac.signal,
    }).catch((e) => fail(e, '連不上圖片伺服器'));
    if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error || '讀不到這張圖');
    return await res.blob().catch((e) => fail(e, '下載到一半斷線了，請再試一次'));
  } finally {
    clearTimeout(timer);
  }
}

interface View {
  outW: number;
  scale: number;
  ox: number;
  oy: number;
  /** 透明處的底色（JPG 原圖不需要），null = 保留透明 */
  bg: string | null;
}

function fitView(img: HTMLImageElement, W: number, H: number, mode: 'cover' | 'contain'): View {
  const iw = img.naturalWidth, ih = img.naturalHeight;
  const scale = mode === 'cover' ? Math.max(W / iw, H / ih) : Math.min(W / iw, H / ih);
  return { outW: W, scale, ox: (W - iw * scale) / 2, oy: (H - ih * scale) / 2, bg: null };
}

function ImageTool({ target, initialUrl, onClose, onUrl }: { target: ImageTarget; initialUrl?: string; onClose: () => void; onUrl: (url: string) => void }) {
  const { toast } = useUI();
  const W = target.width, H = target.height;
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [view, setView] = useState<View | null>(null);
  const [keys, setKeys] = useState<Rgb[]>(target.greenScreen ? [GREEN] : []);
  const [tol, setTol] = useState(60);
  const [soft, setSoft] = useState(40);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState<'' | 'upload' | 'download'>('');
  const [loadErr, setLoadErr] = useState('');
  const [urlIn, setUrlIn] = useState(initialUrl || '');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const pw = Math.min(PREVIEW_MAX, W);
  const ph = Math.round((pw * H) / W);
  const uploadEnabled = !!currentMe()?.uploadEnabled;

  const [fetching, setFetching] = useState(false);
  // 每次開新圖都換號：還在代抓的舊網址回來時，不要蓋掉後來選的圖
  const loadNo = useRef(0);
  useEffect(
    () => () => {
      loadNo.current++;
    },
    [],
  );
  const take = useCallback((i: HTMLImageElement) => {
    setImg(i);
    setView(fitView(i, W, H, 'cover'));
    setLoadErr('');
  }, [W, H]);

  const openFile = useCallback(
    (f: Blob | null | undefined) => {
      if (!f) return;
      if (!/^image\//.test(f.type)) return toast('請選擇圖片檔', true);
      const n = ++loadNo.current;
      setFetching(false);
      loadFromFile(f)
        .then((i) => n === loadNo.current && take(i))
        .catch(() => n === loadNo.current && toast('讀不了這張圖', true));
    },
    [take, toast],
  );

  // 貼上（Ctrl+V）圖片
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items || [])].find((x) => x.type.startsWith('image/'));
      if (item) openFile(item.getAsFile());
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [openFile]);

  // Esc 關閉
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // 預覽
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !img || !view) return;
    const out = render(img, pw, ph, view, keys, tol, soft);
    const ctx = cv.getContext('2d')!;
    ctx.clearRect(0, 0, pw, ph);
    ctx.drawImage(out, 0, 0);
  }, [img, view, keys, tol, soft, pw, ph]);

  const loadUrl = async () => {
    const u = urlIn.trim();
    if (!/^https:\/\//.test(u)) return setLoadErr('請輸入 https 開頭的圖片網址');
    const n = ++loadNo.current;
    setLoadErr('');
    setFetching(true);
    try {
      // 對方允許跨網域就直接讀；不允許就請圖片伺服器代抓
      const i = await loadFromUrl(u).catch(async () => {
        if (!uploadEnabled) throw new Error('讀不到這張圖，請下載後用「選擇檔案」開啟');
        return loadFromFile(await fetchViaProxy(u, target.eventId, target.kind));
      });
      if (n === loadNo.current) take(i);
    } catch (e) {
      if (n === loadNo.current) setLoadErr((e as Error).message === 'decode' ? '讀不了這張圖' : (e as Error).message || '讀不到這張圖');
    } finally {
      if (n === loadNo.current) setFetching(false);
    }
  };

  const zoomTo = (factor: number) => {
    if (!img || !view) return;
    const base = Math.max(W / img.naturalWidth, H / img.naturalHeight);
    const scale = base * factor;
    // 以畫面中心為準縮放
    const cx = W / 2, cy = H / 2;
    const ix = (cx - view.ox) / view.scale, iy = (cy - view.oy) / view.scale;
    setView({ ...view, scale, ox: cx - ix * scale, oy: cy - iy * scale });
  };
  const zoomFactor = img && view ? view.scale / Math.max(W / img.naturalWidth, H / img.naturalHeight) : 1;

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!view || !img) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (picking) {
      // 取「去背前」的顏色
      const x = Math.floor(((e.clientX - rect.left) / rect.width) * pw);
      const y = Math.floor(((e.clientY - rect.top) / rect.height) * ph);
      const raw = render(img, pw, ph, { ...view, bg: null }, [], 0, 0);
      const d = raw.getContext('2d')!.getImageData(x, y, 1, 1).data;
      if (d[3] === 0) return toast('這裡已經是透明的');
      setKeys((k) => [...k.slice(-4), [d[0], d[1], d[2]]]);
      setPicking(false);
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, ox: view.ox, oy: view.oy };
  };
  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drag.current || !view) return;
    const k = W / e.currentTarget.getBoundingClientRect().width;
    setView({ ...view, ox: drag.current.ox + (e.clientX - drag.current.x) * k, oy: drag.current.oy + (e.clientY - drag.current.y) * k });
  };
  const onUp = () => {
    drag.current = null;
  };
  const onWheel = (e: React.WheelEvent) => {
    if (!img) return;
    zoomTo(Math.min(6, Math.max(0.2, zoomFactor * (e.deltaY < 0 ? 1.08 : 1 / 1.08))));
  };

  // 輸出時等比縮到 OUT_MAX 以內（render 依 view.outW 自動換算）
  const finalBlob = async () => {
    const o = outSize(W, H);
    return encode(render(img!, o.w, o.h, view!, keys, tol, soft));
  };

  const download = async () => {
    setBusy('download');
    try {
      const b = await finalBlob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = `${target.kind}-${outSize(W, H).w}x${outSize(W, H).h}.${b.type === 'image/webp' ? 'webp' : 'png'}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    } finally {
      setBusy('');
    }
  };

  const upload = async () => {
    setBusy('upload');
    try {
      const b = await finalBlob();
      const { ticket, uploadUrl } = await api<{ ticket: string; uploadUrl: string }>('upload.ticket', { eventId: target.eventId, kind: target.kind });
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 60_000);
      const res = await fetch(uploadUrl.replace(/\/+$/, '') + '/upload', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + ticket, 'Content-Type': b.type },
        body: b,
        signal: ac.signal,
      })
        .catch(() => {
          throw new Error('連不上圖片伺服器，請稍後再試');
        })
        .finally(() => clearTimeout(timer));
      const j = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !j.url) throw new Error(j.error || `上傳失敗（${res.status}）`);
      onUrl(j.url);
      toast(`已上傳（${Math.round(b.size / 1024)} KB）`);
      onClose();
    } catch (e) {
      toast((e as Error).message || '上傳失敗', true);
    } finally {
      setBusy('');
    }
  };

  return (
    <motion.div className="modal" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div
        className="modal__sheet paper imgtool"
        role="dialog"
        aria-modal="true"
        aria-label={`編輯${target.label}`}
        initial={{ y: 24, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: 12, opacity: 0 }}
        onClick={(e) => e.stopPropagation()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          openFile(e.dataTransfer.files[0]);
        }}
      >
        <header className="imgtool__head">
          <h3>
            {target.label} <small>{W}×{H}</small>
          </h3>
          <button type="button" className="btn btn--small btn--ghost" onClick={onClose}>
            關閉
          </button>
        </header>

        {!img ? (
          <div className="imgtool__drop">
            <p>拖曳圖片至此、Ctrl+V 貼上，或</p>
            <button type="button" className="btn btn--primary" onClick={() => fileRef.current?.click()}>
              選擇檔案
            </button>
            <div className="imgtool__url">
              <input type="url" value={urlIn} placeholder="或貼上圖片網址 https://" onChange={(e) => setUrlIn(e.target.value)} />
              <button type="button" className="btn btn--small" onClick={loadUrl} disabled={fetching}>
                {fetching ? '載入中…' : '載入'}
              </button>
            </div>
            {loadErr && <p className="probe probe--bad">{loadErr}</p>}
          </div>
        ) : (
          <div className="imgtool__body">
            <div className="imgtool__stage">
              <canvas
                ref={canvasRef}
                width={pw}
                height={ph}
                className={`imgtool__canvas ${picking ? 'is-picking' : ''}`}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                onWheel={onWheel}
              />
              <p className="muted small">{picking ? '點一下要變透明的顏色' : '拖曳移動、滾輪縮放'}</p>
            </div>

            <div className="imgtool__side">
              <section>
                <h4>裁切</h4>
                <label className="imgtool__row">
                  縮放
                  <input type="range" min={0.2} max={6} step={0.01} value={zoomFactor} onChange={(e) => zoomTo(Number(e.target.value))} />
                </label>
                <div className="imgtool__btns">
                  <button type="button" className="btn btn--small" onClick={() => setView({ ...fitView(img, W, H, 'cover'), bg: view!.bg })}>
                    填滿
                  </button>
                  <button type="button" className="btn btn--small" onClick={() => setView({ ...fitView(img, W, H, 'contain'), bg: view!.bg })}>
                    完整放入
                  </button>
                  <button type="button" className="btn btn--small btn--ghost" onClick={() => fileRef.current?.click()}>
                    換一張
                  </button>
                </div>
                <label className="imgtool__row">
                  空白處
                  <select value={view?.bg || ''} onChange={(e) => setView({ ...view!, bg: e.target.value || null })}>
                    <option value="">透明</option>
                    <option value="#ffffff">白色</option>
                    <option value="#000000">黑色</option>
                  </select>
                </label>
              </section>

              <section>
                <h4>去背</h4>
                <div className="imgtool__btns">
                  <button type="button" className={`btn btn--small ${picking ? 'btn--primary' : ''}`} onClick={() => setPicking((p) => !p)}>
                    {picking ? '點圖片取色…' : '點選顏色'}
                  </button>
                  <button type="button" className="btn btn--small" onClick={() => setKeys((k) => (k.some((c) => c.join() === GREEN.join()) ? k : [...k, GREEN]))}>
                    綠幕
                  </button>
                  {keys.length > 0 && (
                    <button type="button" className="btn btn--small btn--ghost" onClick={() => setKeys([])}>
                      清除
                    </button>
                  )}
                </div>
                {keys.length > 0 && (
                  <>
                    <div className="imgtool__keys">
                      {keys.map((k, i) => (
                        <button key={i} type="button" title="移除" style={{ backgroundColor: `rgb(${k.join(',')})` }} onClick={() => setKeys(keys.filter((_, j) => j !== i))} />
                      ))}
                    </div>
                    <label className="imgtool__row">
                      範圍
                      <input type="range" min={5} max={160} value={tol} onChange={(e) => setTol(Number(e.target.value))} />
                    </label>
                    <label className="imgtool__row">
                      邊緣
                      <input type="range" min={0} max={120} value={soft} onChange={(e) => setSoft(Number(e.target.value))} />
                    </label>
                  </>
                )}
              </section>

              <div className="imgtool__actions">
                {uploadEnabled && (
                  <button type="button" className={`btn btn--primary ${busy === 'upload' ? 'is-busy' : ''}`} disabled={!!busy} onClick={upload}>
                    上傳並套用
                  </button>
                )}
                <button type="button" className={`btn ${uploadEnabled ? 'btn--ghost' : 'btn--primary'} ${busy === 'download' ? 'is-busy' : ''}`} disabled={!!busy} onClick={download}>
                  下載
                </button>
              </div>
              {!uploadEnabled && <p className="muted small">未開放上傳：下載後自行上傳，再貼網址</p>}
            </div>
          </div>
        )}
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => openFile(e.target.files?.[0])} />
      </motion.div>
    </motion.div>
  );
}
