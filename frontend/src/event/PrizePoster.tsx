import type { Prize } from '../types';
import { prizeCover, safeImg, tierColor, tierMark } from '../lib/format';
import { ZoomImg } from '../ui/ZoomImg';
import { SPACE } from '../space';

/** 獎品海報：仿一番賞店頭海報，頭獎、二獎（獎品三種以上時）放上排一樣大，其他放下排 */
export function PrizePoster({ prizes, eventName, myPrizeIds = [], headImage }: { prizes: Prize[]; eventName: string; myPrizeIds?: string[]; headImage?: string }) {
  const left = prizes.reduce((s, p) => s + p.remaining, 0);
  const total = prizes.reduce((s, p) => s + p.total, 0);
  const mineCount = (id: string) => myPrizeIds.filter((x) => x === id).length;
  // 獎品三種以上，第二項才算「二獎」（只有兩種時第二種就是最小獎）
  const top = prizes.length > 2 ? 2 : 1;

  const card = (p: Prize, i: number) => {
    const img = prizeCover(p);
    const variants = (p.variants || []).filter((v) => safeImg(v.imageUrl));
    const pct = left > 0 ? (p.remaining / left) * 100 : 0;
    const soldOut = p.remaining <= 0;
    const rank = i === 0 ? 'prize--hero' : i === 1 && top === 2 ? 'prize--second' : '';
    return (
      <li key={p.id} className={`prize ${rank} ${soldOut ? 'is-soldout' : ''} ${myPrizeIds.includes(p.id) ? 'is-mine' : ''}`}>
        <div className="prize__badge" style={{ backgroundColor: tierColor(i) }}>
          <span className="prize__mark">{tierMark(p.tier)}</span>
          <span className="prize__shou">賞</span>
        </div>
        <div className="prize__frame">{img ? <ZoomImg src={img} alt={`${p.tier} ${p.name}`} loading="lazy" /> : <span className="prize__noimg">{p.tier}</span>}</div>
        <div className="prize__body">
          <span className="prize__tier">{p.tier}</span>
          <span className="prize__name">{p.name}</span>
          {/* 款式：抽到這個獎時隨機給其中一款；角落是每款還剩幾個 */}
          {variants.length > 0 && (
            <ul className="prize__variants" aria-label={`全 ${variants.length} 款，隨機給一款`}>
              {variants.map((v, k) => (
                <li key={v.id} className={v.remaining > 0 ? '' : 'is-out'} title={`第 ${k + 1} 款：剩 ${v.remaining} / ${v.total}`}>
                  <ZoomImg src={safeImg(v.imageUrl)} alt={`第 ${k + 1} 款`} loading="lazy" />
                  <b>{v.remaining}</b>
                </li>
              ))}
            </ul>
          )}
          {/* 頭獎：剩餘張數放大放中間（大家最在意還剩幾張） */}
          {rank === 'prize--hero' && (
            <span className="prize__left">
              剩 <b>{p.remaining}</b> <span>/ {p.total} 張</span>
            </span>
          )}
          <span className="prize__meta">
            {rank === 'prize--hero' ? (
              <span>機率</span>
            ) : (
              <span>
                剩 <b>{p.remaining}</b> / {p.total}
              </span>
            )}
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
        </span>      </div>

      {!prizes.length ? (
        <p className="empty">管理員還沒有設定獎品</p>
      ) : (
        <>
          {/* 上排：頭獎（橫向）＋二獎（獎品三種以上才有）；下排：其他獎 */}
          <ol className={`poster__top ${top === 1 ? 'poster__top--solo' : ''}`}>{prizes.slice(0, top).map((p, i) => card(p, i))}</ol>
          {prizes.length > top && (
            <ol className="poster__grid" start={top + 1}>
              {prizes.slice(top).map((p, i) => card(p, i + top))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
