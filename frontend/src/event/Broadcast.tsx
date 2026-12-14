import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import type { Draw, Prize } from '../types';
import { prizeColor, prizeCover, prizeRanks, RANK_CLASS, safeImg, shownPrizeName, tierMark } from '../lib/format';
import { fitName, wrapMsg } from '../lib/bcastText';
import { findPanel, type Panel } from '../lib/bcastPanel';
import { BcastLine } from './BcastLine';
import { guildOf } from '../space';

/** 每則停留幾毫秒 */
const HOLD = 6000;
/** 自訂背景放大幾倍顯示（原圖多半只有 230～360 px 寬） */
const SCALE = 1.4;
/** 獎品圖邊長（原圖像素，約和寫字格一樣高） */
const PRIZE = 70;

type Bg = { w: number; h: number; panel: Panel };

/**
 * 特效廣播：右上角一次一則，輪流播放抽完時留下的話，無限循環。
 * 框裡是固定的四行：第一行名字，二到四行留言。
 * 沒有背景圖時：頭獎金框、二獎銀框的預設樣式。有背景圖時每則隨機挑一張（圖上要有四行寫字格，位置會自動偵測）。
 * 滑鼠移到 ✕ 上暫停；按 ✕ 關掉（所有活動都關、這台裝置記住），右上角留小喇叭可再打開。廣播框不攔截點擊，底下的按鈕照樣按得到。
 */
export function Broadcast({ draws, prizes, bgs = [] }: { draws: Draw[]; prizes: Prize[]; bgs?: string[] }) {
  const items = draws.filter((d) => d.message);
  // 關掉後所有活動都不顯示，下次來也記得（存在這台裝置）
  const storeKey = 'bcast-off';
  const [off, setOff] = useState(() => localStorage.getItem(storeKey) === '1');
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const reduce = useReducedMotion();
  // 背景：每則完全隨機抽一張，跟獎項、人都無關。先預抽下一張並預先載入，換的時候不會閃
  const [bgNow, setBgNow] = useState(() => randomFrom(bgs, ''));
  const [bgNext, setBgNext] = useState(() => randomFrom(bgs, ''));
  const bgKey = bgs.join('|');
  useEffect(() => {
    const a = randomFrom(bgs, '');
    setBgNow(a);
    setBgNext(randomFrom(bgs, a));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bgKey]);
  const advanceBg = () => {
    setBgNow(bgNext);
    setBgNext(randomFrom(bgs, bgNext));
  };
  const infos = useBgInfo([bgNow, bgNext]);

  // 有新留言（通常是自己剛留的）就馬上從最新那則開始播
  const newest = items[0] ? items[0].time + items[0].name : '';
  const seen = useRef(newest);
  useEffect(() => {
    if (newest && newest !== seen.current) {
      setI(0);
      advanceBg();
    }
    seen.current = newest;
  }, [newest]);

  useEffect(() => {
    if (off || paused || items.length < 2) return;
    const t = window.setTimeout(() => {
      setI((n) => (n + 1) % items.length);
      advanceBg();
    }, HOLD);
    return () => clearTimeout(t);
  }, [i, off, paused, items.length]);

  if (!items.length) return null;

  if (off)
    return (
      <button
        type="button"
        className="bcast-toggle"
        onClick={() => {
          localStorage.removeItem(storeKey);
          setOff(false);
        }}
        aria-label="打開特效廣播"
        title="打開特效廣播"
      >
        <Horn />
        廣播
      </button>
    );

  const m = items[i % items.length];
  const idx = prizes.findIndex((p) => p.tier === m.tier && p.name === m.prizeName);
  const shown = shownPrizeName(m, idx >= 0 ? prizes[idx] : null);
  const rank = idx >= 0 ? RANK_CLASS[prizeRanks(prizes)[idx]] : '';
  const img = bgNow;
  const got = img ? infos[img] : undefined;
  // 有背景圖但還沒載入好：先不顯示（不要閃出預設樣式）；讀不到的圖才退回預設樣式
  if (img && !got) return null;
  const info = got && got !== 'fail' ? got : undefined;
  const lines = wrapMsg(m.message || '').slice(0, 3);
  // 有款式：用抽到的那幾款（一抽多個時疊起來）。
  // 開了籤還沒挑款式（先留言就離開，伺服器標 variantPending）：不放封面，免得以為拿到封面那款，改用賞別色塊
  const picked = (m.imageUrls?.length ? m.imageUrls : [m.imageUrl]).map(safeImg).filter(Boolean) as string[];
  const cover = idx >= 0 && !m.variantPending ? prizeCover(prizes[idx]) : '';
  const prizeImgs = picked.length ? picked : cover ? [cover] : [];
  const longMark = tierMark(m.tier).length > 1;
  const close = (
    <button
      type="button"
      className="bcast__close"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      aria-label="收起特效廣播"
      onClick={() => {
        localStorage.setItem(storeKey, '1');
        setOff(true);
      }}
    >
      ✕
    </button>
  );
  // 有背景圖、左邊放得下獎品圖：賞別押在獎品圖上，名字前面就不再放圓章
  const prizeSlot = !!info && info.panel.x >= PRIZE + 4;
  const nameRow = (
    <span className="bcast__who">
      {!prizeSlot && (
        <span className="bcast__tier" style={{ backgroundColor: prizeColor(prizes, idx) }} title={`${m.tier} ${shown}`}>
          {tierMark(m.tier)}
        </span>
      )}
      {guildOf(m.guild) && <img className="bcast__guild" src={guildOf(m.guild)!.icon} alt={guildOf(m.guild)!.label} />}
      <b>
        <BcastLine text={fitName(m.name)} />
      </b>
    </span>
  );
  // 前兩名與 SP 賞：光暈、進場光環、星星
  const fx = rank ? (
    <span className="bcast__fx" aria-hidden="true">
      {SPARKS.map((s, k) => (
        <i key={k} style={{ left: s[0], top: s[1], animationDelay: `${s[2]}s`, fontSize: s[3] }}>
          ✦
        </i>
      ))}
    </span>
  ) : null;
  const motionProps = {
    initial: reduce ? { opacity: 0 } : { opacity: 0, x: 120, scale: 0.9 },
    animate: reduce ? { opacity: 1 } : { opacity: 1, x: 0, scale: 1 },
    exit: reduce ? { opacity: 0 } : { opacity: 0, y: -24, scale: 0.96, transition: { duration: 0.25 } },
    transition: { default: { type: 'spring' as const, stiffness: 320, damping: 24 }, opacity: { duration: 0.2 } },
  };

  return (
    <div className="bcast" role="status" aria-live="polite">
      {/* 背景圖常駐（隱藏），切換時不用重新解碼 GIF，避免閃一下空白 */}
      <span className="bcast__preload" aria-hidden="true">
        {Object.keys(infos).map((u) => (
          <img key={u} src={u} alt="" referrerPolicy="no-referrer" crossOrigin="anonymous" />
        ))}
      </span>
      <AnimatePresence mode="wait">
        {info ? (
          // 自訂背景：圖照原比例放大，四行字放進圖上的寫字格
          <motion.div
            key={m.time + m.name}
            className={`bcast__card has-bg ${rank}`}
            style={{ width: `min(${Math.round(info.w * SCALE)}px, 100vw)`, aspectRatio: `${info.w} / ${info.h}`, ['--nw' as string]: info.w }}
            {...motionProps}
          >
            {fx}
            {/* 亮光沿著背景圖的形狀掃過（用圖當遮罩） */}
            {rank && <span className="bcast__shine" aria-hidden="true" style={{ maskImage: `url("${img}")`, WebkitMaskImage: `url("${img}")` }} />}
            {/* 光暈：同一張圖墊在下面、帶強光暈，只改透明度做脈動（直接改光暈大小每幀都要重算濾鏡，手機會掉幀） */}
            {rank && <img className="bcast__aura" src={img} alt="" aria-hidden="true" referrerPolicy="no-referrer" crossOrigin="anonymous" />}
            <img className="bcast__bgimg" src={img} alt="" referrerPolicy="no-referrer" crossOrigin="anonymous" decoding="sync" />
            {/* 寫字格左邊（遊戲裡放角色的位置）：放抽到的獎品 */}
            {prizeSlot && (
              <span
                className="bcast__prizeimg"
                style={{
                  left: `${((info.panel.x - PRIZE - 4) / info.w) * 100}%`,
                  top: `${((info.panel.y + (info.panel.h - PRIZE) / 2) / info.h) * 100}%`,
                  width: `${(PRIZE / info.w) * 100}%`,
                }}
              >
                {prizeImgs.length ? (
                  <>
                    {prizeImgs.length > 1 ? (
                      // 一抽多個款式：最多疊 3 張（第一款在最上面），左下角標總數，跟中獎牆一樣
                      <span className="bcast__stack">
                        {prizeImgs
                          .slice(0, 3)
                          .map((u, k) => ({ u, k }))
                          .reverse()
                          .map(({ u, k }) => (
                            <img key={k} src={u} alt={k ? '' : shown} referrerPolicy="no-referrer" style={{ ['--k' as string]: k }} />
                          ))}
                        {/* 賞別兩個字以上時印章比較寬，總數改放左上，不跟印章疊在一起 */}
                        <span className={`bcast__count ${longMark ? 'is-top' : ''}`}>×{prizeImgs.length}</span>
                      </span>
                    ) : (
                      <img src={prizeImgs[0]} alt={shown} referrerPolicy="no-referrer" />
                    )}
                    {/* 賞別像印章一樣押在獎品右下角，半透明不擋住獎品 */}
                    <i className={`bcast__stamp ${longMark ? 'is-long' : ''}`} style={{ color: prizeColor(prizes, idx) }} title={`${m.tier} ${shown}`}>
                      {tierMark(m.tier)}
                    </i>
                  </>
                ) : (
                  <b style={{ backgroundColor: prizeColor(prizes, idx) }}>{tierMark(m.tier)}</b>
                )}
              </span>
            )}
            <span
              className="bcast__panel"
              style={{
                left: `${(info.panel.x / info.w) * 100}%`,
                top: `${(info.panel.y / info.h) * 100}%`,
                width: `${(info.panel.w / info.w) * 100}%`,
                height: `${(info.panel.h / info.h) * 100}%`,
              }}
            >
              {nameRow}
              {[0, 1, 2].map((k) => (
                <span key={k} className="bcast__line">
                  <BcastLine text={lines[k] || ''} />
                </span>
              ))}
            </span>
            {close}
          </motion.div>
        ) : (
          <motion.div key={m.time + m.name} className={`bcast__card ${rank}`} {...motionProps}>
            {fx}
            <span className="bcast__glow" aria-hidden="true" />
            <span className="bcast__horn" aria-hidden="true">
              <Horn />
            </span>
            <span className="bcast__body">
              {nameRow}
              <span className="bcast__msg">
                {lines.map((l, k) => (
                  <BcastLine key={k} text={l} />
                ))}
              </span>
            </span>
            {close}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** 星星位置（left, top, 延遲秒, 大小），繞著卡片邊緣 */
// 廣播貼齊畫面右上角，星星放左邊和下面（上、右會被畫面切掉）
const SPARKS: [string, string, number, string][] = [
  ['2%', '14%', 0, '24px'],
  ['-3%', '52%', 0.9, '18px'],
  ['6%', '90%', 0.5, '22px'],
  ['30%', '100%', 1.4, '16px'],
  ['55%', '96%', 0.2, '24px'],
  ['80%', '100%', 1.1, '18px'],
  ['24%', '8%', 1.7, '14px'],
  ['46%', '60%', 0.7, '14px'],
];

/** 從清單完全隨機挑一個（不排順序、不避開上一張） */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function randomFrom(list: string[], _prev: string): string {
  return list.length ? list[Math.floor(Math.random() * list.length)] : '';
}

/**
 * 讀取背景圖的尺寸與寫字格位置（解碼完成才算好）。
 * 結果：還沒載入好 → 沒有這個鍵；載入好 → 尺寸與寫字格；讀不到 → 'fail'（用預設樣式）。
 * 和畫面上的 <img> 一樣用 crossOrigin 讀取，共用同一份快取，顯示時不必再等下載。
 */
function useBgInfo(urls: (string | undefined)[]): Record<string, Bg | 'fail'> {
  const [out, setOut] = useState<Record<string, Bg | 'fail'>>({});
  const key = urls.filter(Boolean).join('|');
  useEffect(() => {
    let alive = true;
    urls.forEach((u) => {
      if (!u) return;
      const im = new Image();
      im.crossOrigin = 'anonymous'; // 要讀像素找寫字格（圖床有開跨網域讀取）
      im.referrerPolicy = 'no-referrer';
      im.src = u;
      im
        .decode()
        .then(() => {
          if (!alive) return;
          if (!im.naturalHeight) throw new Error('empty');
          setOut((o) => ({ ...o, [u]: { w: im.naturalWidth, h: im.naturalHeight, panel: findPanel(im) } }));
        })
        .catch(() => alive && setOut((o) => ({ ...o, [u]: 'fail' })));
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return out;
}

/** 小喇叭圖示 */
function Horn() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path d="M3 10v4h3l6 4V6L6 10H3z" fill="currentColor" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
