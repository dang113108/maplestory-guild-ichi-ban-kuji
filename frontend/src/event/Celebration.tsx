import { useEffect, useMemo, useRef, useState } from 'react';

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
export const SHOW_MS = 10_000;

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
  if (!ps.length) return [];
  const pick = () => ps[Math.floor(Math.random() * ps.length)];
  const out: Particle[] = [];
  if (mode === 'fall') {
    // 一開始就有一些在畫面上，之後陸續落下；最後 2 秒不再生新的
    const many = window.innerWidth < 600 ? 48 : 92; // 手機少一點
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
    const count = big > 300 ? 6 : window.innerWidth < 600 ? 16 : 28;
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

/** 訊息框放大倍數：隨螢幕寬度，手機 1 倍、桌機最多 2 倍（像素圖用整數附近的倍數比較清楚） */
function boxScale() {
  const w = window.innerWidth;
  return Math.max(1, Math.min(2, Math.round((w / 640) * 4) / 4));
}

/**
 * 遊戲裡的訊息框：左、中（可無限延長）、右三段。ty 是字的垂直中線（從中段不透明帶算出來）。
 * 中段至少拉到固定寬度，字置中；整個框依螢幕放大。
 */
export function NoticeBox({ box, text, scale }: { box: WeatherBox; text: string; scale?: number }) {
  const h = Math.max(box.l.h, box.m.h, box.r.h);
  const k = scale ?? boxScale();
  // 放大後整個框不超過螢幕 94%
  const maxMid = Math.max(80, Math.floor((window.innerWidth * 0.94) / k) - box.l.w - box.r.w);
  return (
    <div className="wx-box" style={{ height: h, '--k': k } as React.CSSProperties}>
      <img src={BASE + box.l.file} alt="" width={box.l.w} height={box.l.h} />
      <div className={`wx-box-m ${box.light ? 'is-light' : ''}`} style={{ backgroundImage: `url(${BASE + box.m.file})`, height: box.m.h, maxWidth: maxMid }}>
        <span style={{ top: box.ty, color: box.color, fontSize: box.fontSize }}>{text}</span>
      </div>
      <img src={BASE + box.r.file} alt="" width={box.r.w} height={box.r.h} />
    </div>
  );
}

/** 祝賀文字：{by} 發放的人、{n} 抽數 */
const LINES = [
  '{by} 說：這 {n} 抽我請客，衝 A 賞！',
  '{by} 偷偷往你的背包塞了 {n} 張籤',
  '{by} 撒了一把幸運草，再抽 {n} 次',
  '叮咚～{by} 寄來 {n} 抽，請簽收',
  '{by}：運氣不夠？借你 {n} 抽',
  '{by} 包了個紅包，裡面是 {n} 抽',
];
export function giftText(by: string, n: number) {
  const t = LINES[Math.floor(Math.random() * LINES.length)];
  // 名字太長先截短：手機上整行放不下時，被「…」吃掉的才不會是抽數
  const name = [...(by || '管理員')];
  const who = name.length > 8 ? name.slice(0, 8).join('') + '…' : name.join('');
  return t.replace('{by}', who).replace('{n}', String(n));
}

/** 隨機挑一個特效（素材缺圖的略過）與它在遊戲裡配的訊息框 */
export function pickEffect(m: WeatherManifest): { effect: WeatherEffect; box: WeatherBox | undefined } {
  const ok = m.effects.filter((e) => piecesOf(e).length > 0);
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
export function BonusGiftFx({ gift }: { gift: { id: string; n: number; by: string; left: number } | null | undefined }) {
  const [shown, setShown] = useState('');
  const [fx, setFx] = useState<{ effect: WeatherEffect; box: WeatherBox | undefined; text: string; key: string } | null>(null);
  useEffect(() => {
    if (!gift || gift.id === shown) return;
    let alive = true;
    loadWeather()
      .then((m) => {
        if (!alive) return;
        setShown(gift.id);
        const { effect, box } = pickEffect(m);
        // 抽數講「現在還剩幾抽加抽」（多輪、先用掉一些時跟實際對得上）
        if (effect) setFx({ effect, box, text: giftText(gift.by, gift.left), key: gift.id });
      })
      .catch(() => {}); // 素材讀不到就先不播（下次活動資料更新再試）
    return () => {
      alive = false;
    };
  }, [gift, shown]);
  if (!fx) return null;
  return <Celebration key={fx.key} effect={fx.effect} box={fx.box} text={fx.text} onDone={() => setFx(null)} />;
}
