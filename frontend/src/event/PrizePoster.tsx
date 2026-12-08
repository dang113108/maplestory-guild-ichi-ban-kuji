import type { Prize } from '../types';
import { safeImg, tierColor, tierMark } from '../lib/format';
import { ZoomImg } from '../ui/ZoomImg';

/** 獎品海報：仿一番賞店頭海報，第一個獎品放最大 */
export function PrizePoster({ prizes, eventName, myPrizeIds = [], headImage }: { prizes: Prize[]; eventName: string; myPrizeIds?: string[]; headImage?: string }) {
  const left = prizes.reduce((s, p) => s + p.remaining, 0);
  const total = prizes.reduce((s, p) => s + p.total, 0);
  const mineCount = (id: string) => myPrizeIds.filter((x) => x === id).length;

  return (
    <section className="poster" aria-label="獎品一覽">
      {headImage ? (
        <header className="poster__head poster__head--image">
          <ZoomImg src={headImage} alt={`${eventName} 一番賞`} />
        </header>
      ) : (
        <header className="poster__head">
          <span className="poster__guild">貓尾草公會</span>
          <h2 className="poster__title misprint">一番賞</h2>
          <span className="poster__event">{eventName}</span>
        </header>
      )}
      <div className="poster__strip">
        <span>全 {prizes.length} 種</span>
        <span className="poster__count">
          剩 <b>{left}</b> / {total} 張
        </span>      </div>

      {!prizes.length ? (
        <p className="empty">管理員還沒有設定獎品</p>
      ) : (
        <ol className="poster__grid">
          {prizes.map((p, i) => {
            const img = safeImg(p.imageUrl);
            const pct = left > 0 ? (p.remaining / left) * 100 : 0;
            const soldOut = p.remaining <= 0;
            return (
              <li key={p.id} className={`prize ${i === 0 ? 'prize--hero' : ''} ${soldOut ? 'is-soldout' : ''} ${myPrizeIds.includes(p.id) ? 'is-mine' : ''}`}>
                <div className="prize__badge" style={{ backgroundColor: tierColor(i) }}>
                  <span className="prize__mark">{tierMark(p.tier)}</span>
                  <span className="prize__shou">賞</span>
                </div>
                <div className="prize__frame">{img ? <ZoomImg src={img} alt={`${p.tier} ${p.name}`} loading="lazy" /> : <span className="prize__noimg">{p.tier}</span>}</div>
                <div className="prize__body">
                  <span className="prize__tier">{p.tier}</span>
                  <span className="prize__name">{p.name}</span>
                  <span className="prize__meta">
                    <span>
                      剩 <b>{p.remaining}</b> / {p.total}
                    </span>
                    <span>{pct.toFixed(pct > 0 && pct < 1 ? 2 : 1)}%</span>
                  </span>
                  <span className="prize__bar">
                    <span style={{ width: `${p.total ? (p.remaining / p.total) * 100 : 0}%`, backgroundColor: tierColor(i) }} />
                  </span>
                </div>
                {soldOut && <span className="prize__soldout">完售</span>}
                {myPrizeIds.includes(p.id) && <span className="prize__mine">你抽到{mineCount(p.id) > 1 ? ` ×${mineCount(p.id)}` : ''}</span>}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
