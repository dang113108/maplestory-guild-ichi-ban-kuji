import { useEffect, useMemo, useRef, useState } from 'react';
import type { BonusGift } from '../types';
import { GIFT_DEFAULT_MSGS, GIFT_TOP_MAX, type GiftMsgs, clipName, pickGiftLine, renderGift } from '../lib/giftMsg';

/**
 * 祝賀特效（楓之谷天氣道具的素材：frontend/public/weather/）：
 * 滿版飄落物或煙火 + 畫面上方的訊息框，約 10 秒後淡出。
 */

type Piece = { file: string; w: number; h: number };
type Sprite = ({ kind: 'anim' | 'still' } & Piece & { ox: number; oy: number }) | { kind: 'variants'; parts: Piece[] };
export type WeatherEffect = {
  node: string;
  items: { id: number; name: string | null; type: number; floatType: number | null; direction: number | null; speed: number | null }[];
  sprites: Sprite[];
  box: number;
};
type BoxPart = Piece;
export type WeatherBox = { l: BoxPart; m: BoxPart; r: BoxPart; y: number | null; ty: number; color?: string; fontSize?: number; light?: boolean };
export type WeatherManifest = { effects: WeatherEffect[]; boxes: Record<string, WeatherBox> };

const BASE = `${import.meta.env.BASE_URL}weather/`;
export const SHOW_MS = 10_000; // 特效
export const BOX_MS = 5_000; // 訊息框（CSS 動畫 wx-box-life 同步）

let manifest: Promise<WeatherManifest> | null = null;
export function loadWeather(): Promise<WeatherManifest> {
  if (!manifest)
    manifest = fetch(`${BASE}manifest.json`).then((r) => {
      if (!r.ok) throw new Error('weather manifest ' + r.status);
      return r.json();
    });
  manifest.catch(() => (manifest = null));
  return manifest;
}

/** 這個特效的所有圖（變化款各算一張） */
function piecesOf(e: WeatherEffect): Piece[] {
  return e.sprites.flatMap((s) => (s.kind === 'variants' ? s.parts : [s]));
}

/** 大張的（煙火、燈籠、整幅動畫）用「隨機位置綻放」，小張的用飄落 */
function modeOf(e: WeatherEffect): 'fall' | 'burst' {
  const t = e.items[0]?.type;
  const big = Math.max(...piecesOf(e).map((p) => Math.max(p.w, p.h)), 0);
  return t === 3 || t === 4 || t === 5 || big > 160 ? 'burst' : 'fall';
}

type Particle = { id: number; p: Piece; x: number; y: number; delay: number; dur: number; drift: number; spin: number; scale: number };

function makeParticles(e: WeatherEffect, mode: 'fall' | 'burst'): Particle[] {
  const ps = piecesOf(e);
  // 系統設定減少動態效果：不放粒子（連圖都不抓），只留訊息框
  if (!ps.length || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return [];
  const pick = () => ps[Math.floor(Math.random() * ps.length)];
  const out: Particle[] = [];
  if (mode === 'fall') {
    // 一開始就有一些在畫面上，之後陸續落下；最後 2 秒不再生新的
    const many = window.innerWidth <= 600 ? 48 : 92; // 手機少一點
    for (let i = 0; i < many; i++)
      out.push({
        id: i,
        p: pick(),
        x: Math.random() * 100,
        y: 0,
        delay: i < many / 3 ? -Math.random() * 4000 : Math.random() * (SHOW_MS - 4000),
        dur: 5000 + Math.random() * 4000,
        drift: (Math.random() - 0.5) * 18,
        spin: (Math.random() - 0.5) * 120,
        scale: 0.85 + Math.random() * 0.35,
      });
  } else {
    // 整幅大圖少放幾個，小煙火多放
    const big = Math.max(...ps.map((p) => Math.max(p.w, p.h)));
    const count = big > 300 ? 6 : window.innerWidth <= 600 ? 16 : 28;
    for (let i = 0; i < count; i++)
      out.push({
        id: i,
        p: pick(),
        x: 10 + Math.random() * 80,
        y: 18 + Math.random() * 55,
        delay: (i / count) * (SHOW_MS - 3000) + Math.random() * 500,
        dur: 2600 + Math.random() * 800,
        drift: 0,
        spin: 0,
        scale: 1,
      });
  }
  return out;
}

export function Celebration({ effect, box, text, onDone }: { effect: WeatherEffect; box: WeatherBox | undefined; text: string; onDone?: () => void }) {
  const mode = useMemo(() => modeOf(effect), [effect]);
  const parts = useMemo(() => makeParticles(effect, mode), [effect, mode]);
  const [leaving, setLeaving] = useState(false);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const a = window.setTimeout(() => setLeaving(true), SHOW_MS - 800);
    const b = window.setTimeout(() => done.current?.(), SHOW_MS);
    return () => {
      window.clearTimeout(a);
      window.clearTimeout(b);
    };
  }, []);
  return (
    <div className={`wx ${leaving ? 'is-leaving' : ''}`} aria-hidden="true">
      {parts.map((q) => (
        <img
          key={q.id}
          className={mode === 'fall' ? 'wx-fall' : 'wx-burst'}
          src={BASE + q.p.file}
          alt=""
          width={q.p.w * q.scale}
          height={q.p.h * q.scale}
          style={
            {
              left: `${q.x}%`,
              top: mode === 'burst' ? `${q.y}%` : undefined,
              animationDelay: `${q.delay}ms`,
              animationDuration: `${q.dur}ms`,
              '--drift': `${q.drift}vw`,
              '--spin': `${q.spin}deg`,
            } as React.CSSProperties
          }
        />
      ))}
      {box && <NoticeBox box={box} text={text} />}
    </div>
  );
}

/** 量字寬（跟 .wx-box-m span 同字型；量不到就用字數估） */
let ctx2d: CanvasRenderingContext2D | null | undefined;
function textWidth(text: string, size: number) {
  if (ctx2d === undefined) ctx2d = document.createElement('canvas').getContext('2d');
  if (ctx2d) {
    ctx2d.font = `600 ${size}px PMingLiU, 新細明體, MingLiU, 'Noto Sans TC', sans-serif`;
    return ctx2d.measureText(text).width + text.length * size * 0.02;
  }
  return [...text].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? size : size * 0.6), 0);
}

/**
 * 遊戲裡的訊息框：左、中（可無限延長）、右三段。ty 是字的垂直中線（從中段不透明帶算出來）。
 * 中段拉到放得下整句字（至少 260 / 手機 120）；整個框依螢幕放大（最多 1.5 倍），
 * 但放大後超過螢幕 94% 就縮小（手機可以小於 1 倍），所以框不會被切、字也不會被截。
 */
/** vw：用哪個寬度算大小（後台預覽手機寬度用）；沒給就用視窗寬度 */
export function NoticeBox({ box, text, scale, vw = window.innerWidth }: { box: WeatherBox; text: string; scale?: number; vw?: number }) {
  const h = Math.max(box.l.h, box.m.h, box.r.h);
  const mid = Math.ceil(Math.max(vw <= 600 ? 120 : 260, textWidth(text, box.fontSize || 13) + 16));
  const full = box.l.w + mid + box.r.w;
  const want = scale ?? Math.max(1, Math.min(1.5, Math.round((vw / 640) * 4) / 4));
  const k = scale ?? Math.max(0.5, Math.min(want, (vw * 0.94) / full));
  return (
    <div className="wx-box" style={{ height: h, '--k': k } as React.CSSProperties}>
      <img src={BASE + box.l.file} alt="" width={box.l.w} height={box.l.h} />
      <div className={`wx-box-m ${box.light ? 'is-light' : ''}`} style={{ backgroundImage: `url(${BASE + box.m.file})`, height: box.m.h, width: mid }}>
        <span style={{ top: box.ty, color: box.color, fontSize: box.fontSize }}>{text}</span>
      </div>
      <img src={BASE + box.r.file} alt="" width={box.r.w} height={box.r.h} />
    </div>
  );
}

export type GiftInfo = { by: string; me: string; n: number; left: number; top?: string };

/** 代入變數：名字太長先截短（手機上整行放不下時，被「…」吃掉的才不會是抽數） */
export function fillGift(line: string, v: GiftInfo) {
  return renderGift(line, {
    發放人: clipName(v.by || '管理員'),
    抽獎人: clipName(v.me || '你'),
    加幾抽: String(v.n),
    還能抽: String(v.left),
    最大獎: clipName(v.top || '', GIFT_TOP_MAX),
  });
}

/** 祝賀文字：照活動設定（預設／自訂）隨機挑一句。沒有剩下的大獎就不用提到最大獎的句子 */
export function giftText(msgs: GiftMsgs | undefined, v: GiftInfo) {
  return fillGift(pickGiftLine(msgs || GIFT_DEFAULT_MSGS, !!v.top), v);
}

/** 籤箱裡還有剩的最大獎（獎項照名次排，SP 不算） */
export function topLeft(prizes: { tier: string; remaining: number; sp?: boolean }[]): string | undefined {
  const p = prizes.find((x) => !x.sp && x.remaining > 0);
  if (!p) return undefined;
  const t = p.tier.trim();
  return /^[A-Za-z0-9]+$/.test(t) ? `${t}賞` : t; // 「A」補成「A賞」；「頭獎」「A賞」照用
}

/** 這段文字放進這個框，在這個寬度下會縮放成幾倍（跟 NoticeBox 同一套算法，不設下限） */
export function boxScale(box: WeatherBox, text: string, vw = window.innerWidth) {
  const mid = Math.ceil(Math.max(vw <= 600 ? 120 : 260, textWidth(text, box.fontSize || 13) + 16));
  const want = Math.max(1, Math.min(1.5, Math.round((vw / 640) * 4) / 4));
  return Math.min(want, (vw * 0.94) / (box.l.w + mid + box.r.w));
}

/** 縮到最小（0.5 倍）還放得下嗎 */
export function boxFits(box: WeatherBox | undefined, text: string, vw = window.innerWidth) {
  return !box || boxScale(box, text, vw) >= 0.5;
}

/**
 * 隨機挑一個特效（素材缺圖的略過）與它在遊戲裡配的訊息框。
 * 給了文字就只挑放得下的框，而且優先挑字不會縮太小（0.75 倍以上）的框：兩邊裝飾很寬的框在手機上放長句會很難讀
 */
export function pickEffect(m: WeatherManifest, text?: string, vw?: number): { effect: WeatherEffect; box: WeatherBox | undefined } {
  const drawable = m.effects.filter((e) => piecesOf(e).length > 0);
  const k = (e: WeatherEffect) => {
    const b = boxOf(m, e);
    return !b || text === undefined ? 1 : boxScale(b, text, vw);
  };
  const good = drawable.filter((e) => k(e) >= 0.75);
  const fit = drawable.filter((e) => k(e) >= 0.5);
  const ok = good.length ? good : fit.length ? fit : drawable;
  const effect = ok[Math.floor(Math.random() * ok.length)];
  return { effect, box: effect ? boxOf(m, effect) : undefined };
}
export function boxOf(m: WeatherManifest, e: WeatherEffect) {
  const b = m.boxes[String(e.box)];
  // 有的框原始素材是空白：改用預設框
  return b && b.m.w > 1 ? b : m.boxes['0'];
}

/**
 * 活動頁：自己拿到、還沒用完的全體加抽 → 播一次祝賀特效（打開頁面播；這頁開著時又拿到新的一輪再播）
 */
export function BonusGiftFx({ gift, top, me, drawsLeft }: { gift: BonusGift | null | undefined; top?: string; me: string; drawsLeft: number }) {
  // 播過的最新一輪生效時間：只有「更新的一輪」出現才再播（撤回最新一輪、退回舊的那輪時不重播）
  const [shown, setShown] = useState(0);
  const [fx, setFx] = useState<{ effect: WeatherEffect; box: WeatherBox | undefined; text: string; key: string } | null>(null);
  useEffect(() => {
    if (!gift || !(Number(gift.at) > shown)) return;
    let alive = true;
    loadWeather()
      .then((m) => {
        if (!alive) return;
        setShown(Number(gift.at));
        // 抽數講「現在還剩幾抽加抽」（多輪、先用掉一些時跟實際對得上）
        const text = giftText(gift.msgs, { by: gift.by, me, n: gift.left, left: drawsLeft, top });
        const { effect, box } = pickEffect(m, text);
        if (effect) setFx({ effect, box, text, key: gift.id });
      })
      .catch(() => {}); // 素材讀不到就先不播（下次活動資料更新再試）
    return () => {
      alive = false;
    };
  }, [gift, shown]);
  if (!fx) return null;
  return <Celebration key={fx.key} effect={fx.effect} box={fx.box} text={fx.text} onDone={() => setFx(null)} />;
}

/** 開發用：活動頁網址加 ?fxloop，一直隨機輪播所有特效（每輪不重複，播完重新洗牌） */
export function FxLoop({ top, msgs }: { top?: string; msgs?: GiftMsgs }) {
  const [m, setM] = useState<WeatherManifest | null>(null);
  const [i, setI] = useState(0);
  const order = useMemo(() => (m ? [...m.effects].sort(() => Math.random() - 0.5) : []), [m, Math.floor(i / Math.max(1, m?.effects.length || 1))]);
  useEffect(() => void loadWeather().then(setM), []);
  // 文字每輪固定（頁面重新 render 時不換句）
  const n = useMemo(() => 1 + Math.floor(Math.random() * 3), [i]);
  const text = useMemo(() => giftText(msgs, { by: '測試擁有者', me: '小楓', n, left: n + 1, top }), [n, top, msgs]);
  if (!m || !order.length) return null;
  const e = order[i % order.length];
  const name = [...new Set(e.items.map((x) => x.name).filter(Boolean))].join('、') || e.node;
  return (
    <>
      <Celebration key={i} effect={e} box={boxOf(m, e)} text={text} onDone={() => setI((v) => v + 1)} />
      <div className="wx-loop-tag">
        {(i % order.length) + 1} / {order.length}・{name}・框 {e.box}
        <button type="button" onClick={() => setI((v) => v + 1)}>下一個</button>
      </div>
    </>
  );
}
