import { useState } from 'react';
import { motion } from 'motion/react';
import type { Draw, Prize } from '../types';
import { fmtTime, hash01, tierColor, tierMark } from '../lib/format';

const PAGE = 48;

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
        <span className="section-sub">{draws.length} 人已抽</span>
      </header>
      <div className={`cork ${bgImage ? 'cork--custom' : ''}`} style={bgImage ? { backgroundImage: `url("${bgImage}")` } : undefined}>
        {!draws.length ? (
          <p className="cork__empty">還沒有人抽獎，第一張籤等你來貼</p>
        ) : (
          <ul className="cork__list">
            {shown.map((d) => {
              const key = d.time + d.name;
              const h = hash01(key);
              const idx = tierIndex(d);
              const fresh = highlightTime === d.time && d.name === myName;
              return (
                <motion.li
                  key={key}
                  className={`pin-ticket ${d.name === myName ? 'is-mine' : ''}`}
                  style={{ rotate: (h - 0.5) * 9 }}
                  initial={fresh ? { scale: 1.6, y: -80, opacity: 0, rotate: -20 } : false}
                  animate={{ scale: 1, y: 0, opacity: 1, rotate: (h - 0.5) * 9 }}
                  transition={{ type: 'spring', stiffness: 260, damping: 16, delay: fresh ? 0.2 : 0 }}
                >
                  <span className="pin-ticket__pin" style={{ backgroundColor: ['#c8372d', '#23395b', '#d9a521'][Math.floor(h * 3)] }} />
                  <span className="pin-ticket__tier" style={{ backgroundColor: idx >= 0 ? tierColor(idx) : 'var(--ink)' }}>
                    {tierMark(d.tier)}
                  </span>
                  <span className="pin-ticket__body">
                    <span className="pin-ticket__name">{d.name}</span>
                    <span className="pin-ticket__prize">
                      {d.tier} {d.prizeName}
                    </span>
                    <span className="pin-ticket__time">{fmtTime(d.time)}</span>
                  </span>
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
