import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Prize, PrizeVariant } from '../types';
import { prizeColor, prizeCover, prizeRanks, safeImg, tierMark } from '../lib/format';
import { ZoomImg } from '../ui/ZoomImg';
import { SPACE } from '../space';

/**
 * 獎品海報：仿一番賞店頭海報。上排：頭獎（橫向）、二獎（獎品三種以上時）、SP 賞（排在二獎右邊）；其他放下排。
 * 名次規則見 prizeRanks（SP 賞固定排在獎品清單最後，不佔 1 獎、2 獎的名次）。
 */
export function PrizePoster({ prizes, eventName, myPrizeIds = [], headImage }: { prizes: Prize[]; eventName: string; myPrizeIds?: string[]; headImage?: string }) {
  const left = prizes.reduce((s, p) => s + p.remaining, 0);
  const total = prizes.reduce((s, p) => s + p.total, 0);
  const mineCount = (id: string) => myPrizeIds.filter((x) => x === id).length;
  // 海報上第一個非 SP 的獎一律用頭獎版面（只有一種獎時也一樣，只是沒有大獎特效）
  const firstNormal = prizes.findIndex((p) => !p.sp);
  const ranks = prizeRanks(prizes).map((r, i) => (i === firstNormal ? 'first' : r));
  const indexed = prizes.map((p, i) => ({ p, i, rank: ranks[i] }));
  const topRow = indexed.filter((x) => x.rank);
  const rest = indexed.filter((x) => !x.rank);
  const sideCount = topRow.filter((x) => x.rank !== 'first').length;

  const card = ({ p, i, rank }: (typeof indexed)[number]) => {
    const img = prizeCover(p);
    const pct = left > 0 ? (p.remaining / left) * 100 : 0;
    const soldOut = p.remaining <= 0;
    const color = prizeColor(prizes, i);
    const cls = rank === 'first' ? 'prize--hero' : rank === 'second' ? 'prize--second' : rank === 'sp' ? 'prize--second prize--sp' : '';
    const variants = (p.variants || []).filter((v) => safeImg(v.imageUrl));
    const nv = p.variantCount ?? variants.length;
    return (
      <li key={p.id} className={`prize ${cls} ${soldOut ? 'is-soldout' : ''} ${myPrizeIds.includes(p.id) ? 'is-mine' : ''}`}>
        <div className="prize__badge" style={{ backgroundColor: color }}>
          <span className="prize__mark">{rank === 'sp' && !/^sp/i.test(p.tier) ? 'SP' : tierMark(p.tier)}</span>
          <span className="prize__shou">賞</span>
        </div>
        <div className="prize__frame">
          {img ? <ZoomImg src={img} alt={`${p.tier} ${p.name}`} loading="lazy" /> : p.hidden && nv > 0 ? <Mystery /> : <span className="prize__noimg">{p.tier}</span>}
          {(nv > 1 || (p.perDraw || 1) > 1) && (
            <span className="prize__tags">
              {nv > 1 && <span className="prize__kinds">{nv} 款</span>}
              {(p.perDraw || 1) > 1 && <span className="prize__kinds is-per">一抽 {p.perDraw} 個</span>}
            </span>
          )}
        </div>
        <div className="prize__body">
          <span className="prize__tier">{p.tier}</span>
          <span className="prize__name">{p.name}</span>
          {/* 款式：一排縮圖（放不下就跑馬燈），角落是每款還剩幾個。不公開時：展示問號款式，或只有圖片角落的「N 款」 */}
          {p.hidden ? p.teaser && !!p.variants?.length && <VariantStrip variants={p.variants} hidden /> : variants.length > 0 && <VariantStrip variants={variants} />}
          {/* 頭獎：剩餘張數放大放中間（大家最在意還剩幾張） */}
          {rank === 'first' && (
            <span className="prize__left">
              剩 <b>{p.remaining}</b> <span>/ {p.total} 張</span>
            </span>
          )}
          <span className="prize__meta">
            {rank === 'first' ? (
              <span>機率</span>
            ) : (
              <span>
                剩 <b>{p.remaining}</b> / {p.total}
              </span>
            )}
            <span>{pct.toFixed(pct > 0 && pct < 1 ? 2 : 1)}%</span>
          </span>
          <span className="prize__bar">
            <span style={{ width: `${p.total ? (p.remaining / p.total) * 100 : 0}%`, backgroundColor: color }} />
          </span>
        </div>
        {soldOut && <span className="prize__soldout">完售</span>}
        {myPrizeIds.includes(p.id) && <span className="prize__mine">你抽到{mineCount(p.id) > 1 ? ` ×${mineCount(p.id)}` : ''}</span>}
      </li>
    );
  };

  return (
    <section className="poster" aria-label="獎品一覽">
      {headImage ? (
        <header className="poster__head poster__head--image">
          <ZoomImg src={headImage} alt={`${eventName} 一番賞`} />
        </header>
      ) : (
        <header className="poster__head">
          <span className="poster__guild">{SPACE.org}</span>
          <h2 className="poster__title misprint">一番賞</h2>
          <span className="poster__event">{eventName}</span>
        </header>
      )}
      <div className="poster__strip">
        <span>全 {prizes.length} 種</span>
        <span className="poster__count">
          剩 <b>{left}</b> / {total} 張
        </span>
      </div>

      {!prizes.length ? (
        <p className="empty">管理員還沒有設定獎品</p>
      ) : (
        <>
          {/* 上排：頭獎（橫向）＋二獎＋SP 賞；下排：其他獎 */}
          {topRow.length > 0 && <ol className={`poster__top ${sideCount === 0 ? 'poster__top--solo' : sideCount > 1 ? 'poster__top--wide' : ''}`}>{topRow.map(card)}</ol>}
          {rest.length > 0 && <ol className="poster__grid">{rest.map(card)}</ol>}
        </>
      )}
    </section>
  );
}

/** 不公開款式、沒放封面時的預設圖：封條紋＋問號籤 */
function Mystery() {
  return (
    <span className="mystery" role="img" aria-label="抽到才揭曉">
      <span className="mystery__tag">
        <b>？</b>
        <small>抽到才揭曉</small>
      </span>
    </span>
  );
}

/** 不公開款式時每款的預設預覽：每款不同顏色、不同角度的問號 */
const QCOLORS = ['#b8322a', '#23395b', '#2f6b4f', '#7a3b5e', '#a0602e', '#3b6e8f', '#8a6410', '#5b4a86'];
function QMark({ k }: { k: number }) {
  return (
    <span className="qmark" style={{ '--q': QCOLORS[k % QCOLORS.length], '--qr': `${[-10, 8, -4, 12, -14, 5][k % 6]}deg` } as React.CSSProperties} role="img" aria-label={`第 ${k + 1} 款（抽到才揭曉）`}>
      <b>？</b>
    </span>
  );
}

/**
 * 款式縮圖：一排。放不下時像跑馬燈一樣慢慢往左捲（複製成三份，捲動位置保持在中間那份，左右都能無限捲），兩側淡出。
 * 滑鼠移上去就停；可以用滑鼠按住左右拖（放開有慣性），點一下（沒拖動）開大圖。手機用手指滑，放開 3 秒後繼續捲。
 * hidden：不公開款式但展示問號，顯示每款的預覽圖（沒上傳就用不同顏色的問號），不能點開。
 */
function VariantStrip({ variants, hidden = false }: { variants: PrizeVariant[]; hidden?: boolean }) {
  const ref = useRef<HTMLUListElement>(null);
  const [loop, setLoop] = useState(false);
  const paused = useRef(false);
  const resume = useRef(0);
  const drag = useRef<{ x: number; sl: number; moved: boolean; lx: number; lt: number; v: number; id: number } | null>(null);
  const justDragged = useRef(false);
  const fling = useRef(0);

  // 一份放不放得下：放不下才循環
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      const items = [...el.children].filter((c) => !(c as HTMLElement).dataset.clone) as HTMLElement[];
      const last = items[items.length - 1];
      if (!last) return;
      setLoop(last.offsetLeft + last.offsetWidth - items[0].offsetLeft > el.clientWidth + 1);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [variants.length]);

  /** 一份的寬度（含間距） */
  const setWidth = () => {
    const el = ref.current;
    const clone = el?.querySelector<HTMLElement>('[data-clone]');
    return el && clone ? clone.offsetLeft - (el.firstElementChild as HTMLElement).offsetLeft : 0;
  };
  /** 捲動位置拉回中間那份；回傳調整量 */
  const norm = () => {
    const el = ref.current;
    const w = setWidth();
    if (!el || !w) return 0;
    if (el.scrollLeft < w) {
      el.scrollLeft += w;
      return w;
    }
    if (el.scrollLeft >= 2 * w) {
      el.scrollLeft -= w;
      return -w;
    }
    return 0;
  };

  useEffect(() => {
    const el = ref.current;
    if (!el || !loop) return;
    el.scrollLeft = setWidth();
    const onScroll = () => {
      if (!drag.current) norm();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0;
    let last = performance.now();
    let pos = el.scrollLeft;
    const tick = (now: number) => {
      const dt = Math.min(now - last, 500);
      last = now;
      if (paused.current || drag.current || fling.current || document.hidden) pos = el.scrollLeft;
      else {
        pos += dt * 0.022; // 每秒約 22px
        el.scrollLeft = pos;
        pos += norm();
      }
      raf = requestAnimationFrame(tick);
    };
    // 只在這排縮圖出現在畫面上時才捲：捲出畫面就停掉每幀的計時（好幾排一起跑，手機會一直忙）
    const start = () => {
      if (raf || still) return;
      last = performance.now();
      pos = el.scrollLeft;
      raf = requestAnimationFrame(tick);
    };
    const halt = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((es) => (es[es.length - 1].isIntersecting ? start() : halt())); // 最後一筆才是現在的狀態
    if (io) io.observe(el);
    else start();
    return () => {
      io?.disconnect();
      halt();
      el.removeEventListener('scroll', onScroll);
    };
  }, [loop]);

  const stop = () => {
    clearTimeout(resume.current);
    paused.current = true;
  };
  const go = (delay = 0) => {
    clearTimeout(resume.current);
    resume.current = window.setTimeout(() => (paused.current = false), delay);
  };
  useEffect(
    () => () => {
      clearTimeout(resume.current);
      cancelAnimationFrame(fling.current);
    },
    [],
  );

  /** 放開後的慣性 */
  const startFling = (v: number) => {
    const el = ref.current;
    if (!el || Math.abs(v) < 0.05) return;
    let last = performance.now();
    const step = (now: number) => {
      const dt = now - last;
      last = now;
      el.scrollLeft -= v * dt;
      if (loop) norm();
      v *= Math.pow(0.94, dt / 16);
      fling.current = Math.abs(v) > 0.02 ? requestAnimationFrame(step) : 0;
    };
    fling.current = requestAnimationFrame(step);
  };

  const gallery = hidden ? [] : variants.map((v, k) => ({ src: safeImg(v.imageUrl), caption: v.name || `第 ${k + 1} 款` }));
  const item = (v: PrizeVariant, k: number, clone = '') => {
    const src = hidden ? safeImg(v.teaserUrl) : safeImg(v.imageUrl);
    return (
      <li key={clone + v.id} data-clone={clone || undefined} aria-hidden={clone ? true : undefined} className={v.remaining > 0 ? '' : 'is-out'} title={`${v.name || `第 ${k + 1} 款`}：剩 ${v.remaining} / ${v.total}`}>
        {hidden ? src ? <img src={src} alt={`第 ${k + 1} 款（預覽）`} draggable={false} /> : <QMark k={k} /> : <ZoomImg src={src} alt={v.name || `第 ${k + 1} 款`} loading="lazy" caption={gallery[k].caption} gallery={gallery} index={k} />}
        <b>{v.remaining}</b>
      </li>
    );
  };
  return (
    <ul
      ref={ref}
      className={`prize__variants ${loop ? 'is-loop' : ''}`}
      aria-label={`全 ${variants.length} 款`}
      onPointerEnter={(e) => e.pointerType === 'mouse' && stop()}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse' && !drag.current) go();
      }}
      onPointerDown={(e) => {
        cancelAnimationFrame(fling.current);
        fling.current = 0;
        if (e.pointerType !== 'mouse') return stop();
        if (e.button !== 0 || !ref.current) return;
        drag.current = { x: e.clientX, sl: ref.current.scrollLeft, moved: false, lx: e.clientX, lt: e.timeStamp, v: 0, id: e.pointerId };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        const el = ref.current;
        if (!d || !el || e.pointerId !== d.id) return;
        const dx = e.clientX - d.x;
        if (!d.moved && Math.abs(dx) > 4) {
          d.moved = true;
          el.setPointerCapture(e.pointerId);
          el.classList.add('is-drag');
        }
        if (!d.moved) return;
        el.scrollLeft = d.sl - dx;
        if (loop) d.sl += norm();
        const dt = e.timeStamp - d.lt;
        if (dt > 0) d.v = d.v * 0.6 + ((e.clientX - d.lx) / dt) * 0.4;
        d.lx = e.clientX;
        d.lt = e.timeStamp;
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        ref.current?.classList.remove('is-drag');
        if (e.pointerType !== 'mouse') return go(3000);
        if (d?.moved) {
          justDragged.current = true;
          setTimeout(() => (justDragged.current = false), 0);
          startFling(d.v);
          // 拖曳時游標可能已經離開
          const r = ref.current?.getBoundingClientRect();
          if (r && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) go(1500);
        }
      }}
      onPointerCancel={() => {
        drag.current = null;
        ref.current?.classList.remove('is-drag');
        go(3000);
      }}
      onClickCapture={(e) => {
        // 拖完放開不要當成點擊（不開大圖）
        if (justDragged.current) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onFocus={stop}
      onBlur={() => go()}
    >
      {variants.map((v, k) => item(v, k))}
      {loop && variants.map((v, k) => item(v, k, 'a'))}
      {loop && variants.map((v, k) => item(v, k, 'b'))}
    </ul>
  );
}
