import { useState } from 'react';
import { motion } from 'motion/react';
import type { Draw, Prize } from '../types';
import { fmtTime, hash01, tierColor, tierMark } from '../lib/format';

const PAGE = 30;

/** 中獎牆：軟木板上用圖釘釘著每個人的籤 */
export function WinnerBoard({ draws, prizes, myName, highlightTime, bgImage }: { draws: Draw[]; prizes: Prize[]; myName: string; highlightTime?: string; bgImage?: string }) {
  const [limit, setLimit] = useState(PAGE);
  const tierIndex = (d: Draw) => {
    const i = prizes.findIndex((p) => p.tier === d.tier && p.name === d.prizeName);
    return i >= 0 ? i : prizes.findIndex((p) => p.tier === d.tier);
  };
  const shown = draws.slice(0, limit);

  return (
    <section className="board" aria-label="中獎牆">
      <header className="section-head">
        <h2 className="section-title">中獎牆</h2>
        <span className="section-sub">已抽出 {draws.length} 張</span>
      </header>
      <div className={`cork ${bgImage ? 'cork--custom' : ''}`} style={bgImage ? { backgroundImage: `url("${bgImage}")` } : undefined}>
        {!draws.length ? (
          <p className="cork__empty">還沒有人抽獎，第一張籤等你來貼</p>
        ) : (
          <ul className="cork__list">
            {shown.map((d, i) => {
              const key = d.time + d.name;
              const h = hash01(key);
              const idx = tierIndex(d);
              const color = idx >= 0 ? tierColor(idx) : 'var(--ink)';
              const mine = d.name === myName;
              const fresh = highlightTime === d.time && mine;
              const tilt = (h - 0.5) * 4;
              // 一獎（獎品清單第一項）金色、二獎銀色；獎品種類太少時不分（只有一種＝沒有大小，只有兩種＝第二種就是最小獎）
              const rank = idx === 0 && prizes.length > 1 ? 'is-first' : idx === 1 && prizes.length > 2 ? 'is-second' : '';
              return (
                <motion.li
                  key={key}
                  className={`wticket ${mine ? 'is-mine' : ''} ${rank}`}
                  style={{ rotate: tilt }}
                  initial={fresh ? { scale: 1.5, y: -80, opacity: 0, rotate: -12 } : false}
                  // 頭獎放大 8%、二獎 4%（transform 由 motion 控制，所以放大寫在這裡而不是 CSS）
                  animate={{ scale: rank === 'is-first' ? 1.08 : rank === 'is-second' ? 1.04 : 1, y: 0, opacity: 1, rotate: tilt }}
                  transition={{ type: 'spring', stiffness: 260, damping: 16, delay: fresh ? 0.2 : 0 }}
                >
                  <span className="wticket__pin" style={rank ? undefined : { backgroundColor: ['#c8372d', '#23395b', '#d9a521'][Math.floor(h * 3)] }} />
                  {rank && <span className="wticket__ribbon">{rank === 'is-first' ? '頭獎' : '二獎'}</span>}
                  <div className="wticket__paper">
                    <div className="wticket__main">
                      <span className="wticket__badge" style={{ backgroundColor: color }}>
                        <span className="wticket__mark">{tierMark(d.tier)}</span>
                      </span>
                      <span className="wticket__info">
                        {mine && <span className="stamp stamp--open wticket__you">你</span>}
                        <span className="wticket__name">{d.name}</span>
                        <span className="wticket__prize">{d.prizeName}</span>
                        <span className="wticket__date">{fmtTime(d.time)}</span>
                      </span>
                    </div>
                    <div className="wticket__tear">
                      <span className="wticket__no">No.{String(draws.length - i).padStart(3, '0')}</span>
                      {/* 直書：去掉空白，超過兩個字縮小，避免折成兩行（折行會跑到左邊，看起來像「賞 A」） */}
                      <b className={`wticket__tier ${d.tier.replace(/\s+/g, '').length > 2 ? 'is-long' : ''}`} style={{ color }} title={d.tier}>
                        {d.tier.replace(/\s+/g, '')}
                      </b>
                    </div>
                  </div>
                </motion.li>
              );
            })}
          </ul>
        )}
        {draws.length > limit && (
          <div className="cork__more">
            <button className="btn btn--small" onClick={() => setLimit((l) => l + PAGE)}>
              再顯示 {Math.min(PAGE, draws.length - limit)} 張
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
