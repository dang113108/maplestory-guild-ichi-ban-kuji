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
          {nv > 0 && <span className="prize__kinds">{nv} 款</span>}
        </div>
        <div className="prize__body">
          <span className="prize__tier">{p.tier}</span>
          <span className="prize__name">{p.name}</span>
          {/* 款式：公開時一排縮圖，角落是每款還剩幾個；保密時只有圖片角落的「N 款」 */}
          {!p.hidden && variants.length > 0 && (
                <VariantStrip variants={variants} />
          )}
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

/**
 * 款式縮圖：一排。放不下時像跑馬燈一樣慢慢往左捲（複製一份接在後面，無縫循環），兩側淡出，看得出來還有。
 * 滑鼠移上去、鍵盤聚焦、手指按著時停下來，可以自己左右滑、點開看大圖；手指放開 3 秒後繼續。
 */
function VariantStrip({ variants }: { variants: PrizeVariant[] }) {
  const ref = useRef<HTMLUListElement>(null);
  const [loop, setLoop] = useState(false);
  const paused = useRef(false);
  const resume = useRef(0);

  // 一份放不放得下：放不下才循環
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => {
      const items = [...el.children].filter((c) => !(c as HTMLElement).dataset.clone) as HTMLElement[];
      const last = items[items.length - 1];
      if (!last) return;
      const need = last.offsetLeft + last.offsetWidth - items[0].offsetLeft;
      setLoop(need > el.clientWidth + 1);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [variants.length]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !loop) return;
    const setWidth = () => {
      const clone = el.querySelector<HTMLElement>('[data-clone]');
      return clone ? clone.offsetLeft - (el.firstElementChild as HTMLElement).offsetLeft : 0;
    };
    const wrap = () => {
      const w = setWidth();
      if (w && el.scrollLeft >= w) el.scrollLeft -= w;
    };
    el.addEventListener('scroll', wrap, { passive: true });
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return () => el.removeEventListener('scroll', wrap);
    let raf = 0;
    let last = performance.now();
    let pos = el.scrollLeft;
    const tick = (now: number) => {
      const dt = Math.min(now - last, 500);
      last = now;
      if (paused.current || document.hidden) pos = el.scrollLeft;
      else {
        pos += dt * 0.022; // 每秒約 22px
        const w = setWidth();
        if (w && pos >= w) pos -= w;
        el.scrollLeft = pos;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('scroll', wrap);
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
  useEffect(() => () => clearTimeout(resume.current), []);

  const item = (v: PrizeVariant, k: number, clone = false) => (
    <li key={(clone ? 'c' : '') + v.id} data-clone={clone ? '1' : undefined} aria-hidden={clone || undefined} className={v.remaining > 0 ? '' : 'is-out'} title={`第 ${k + 1} 款：剩 ${v.remaining} / ${v.total}`}>
      <ZoomImg src={safeImg(v.imageUrl)} alt={`第 ${k + 1} 款`} loading="lazy" />
      <b>{v.remaining}</b>
    </li>
  );
  return (
    <ul
      ref={ref}
      className={`prize__variants ${loop ? 'is-loop' : ''}`}
      aria-label={`全 ${variants.length} 款`}
      onPointerEnter={(e) => e.pointerType === 'mouse' && stop()}
      onPointerLeave={(e) => e.pointerType === 'mouse' && go()}
      onPointerDown={(e) => e.pointerType !== 'mouse' && stop()}
      onPointerUp={(e) => e.pointerType !== 'mouse' && go(3000)}
      onPointerCancel={() => go(3000)}
      onFocus={stop}
      onBlur={() => go()}
    >
      {variants.map((v, k) => item(v, k))}
      {loop && variants.map((v, k) => item(v, k, true))}
    </ul>
  );
}
