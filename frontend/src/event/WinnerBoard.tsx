import { useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { Draw, Prize } from '../types';
import { ZoomImg } from '../ui/ZoomImg';
import { prizeCover, fmtTime, hash01, prizeColor, prizeRanks, RANK_CLASS, safeImg, shownPrizeName, tierMark } from '../lib/format';
import { GuildLegend, GuildName } from '../ui/GuildName';
import { guildOf } from '../space';

/** 每一區一開始顯示幾張，多的按「再顯示」 */
const PAGE = 12;

type Group = { key: string; idx: number; tier: string; name: string; items: { d: Draw; no: number }[] };

/**
 * 中獎牆：像店頭的「當選者一覽」，同一個賞的籤貼在同一區（照獎品順序，A 賞在最上面）。
 * 區內新的在前；已刪除的獎品抽到的籤放在最後一區。
 */
export function WinnerBoard({ draws, prizes, myName, highlightTime, bgImage }: { draws: Draw[]; prizes: Prize[]; myName: string; highlightTime?: string; bgImage?: string }) {
  const [limits, setLimits] = useState<Record<string, number>>({});
  // 篩選：q 是搜尋字；exact = 從清單點選的人（名字完全相同才算），否則名字包含 q 就算
  const [filter, setFilter] = useState({ q: '', exact: false });
  // 公會篩選（聯盟空間）：空字串＝全部
  const [guild, setGuild] = useState('');
  // 只看還沒領的（已寄出、已領都不算）
  const [open, setOpen] = useState(false);
  const needle = filter.q.trim().toLowerCase();
  const filtering = !!needle || !!guild || open;
  const openCount = draws.filter((d) => !d.claim).length;
  const anyClaim = draws.some((d) => d.claim);
  const match = (d: Draw) => (!open || !d.claim) && (!guild || d.guild === guild) && (!needle || (filter.exact ? d.name === filter.q : d.name.toLowerCase().includes(needle)));
  const guildCounts = draws.reduce<Record<string, number>>((m, d) => (d.guild ? ((m[d.guild] = (m[d.guild] || 0) + 1), m) : m), {});
  const tierIndex = (d: Draw) => {
    const i = prizes.findIndex((p) => p.tier === d.tier && p.name === d.prizeName);
    return i >= 0 ? i : prizes.findIndex((p) => p.tier === d.tier);
  };

  const ranks = prizeRanks(prizes);
  const groups: Group[] = prizes.map((p, i) => ({ key: p.id, idx: i, tier: p.tier, name: p.name, items: [] }));
  const other: Group = { key: '_other', idx: -1, tier: '其他', name: '已移除的獎品', items: [] };
  // 選單：抽過的人，抽最多的在前
  // 有選公會時只列這個公會的人
  const people = [...draws.filter((d) => !guild || d.guild === guild).reduce((m, d) => m.set(d.name, (m.get(d.name) || 0) + 1), new Map<string, number>())].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hant'));
  let hits = 0;
  draws.forEach((d, i) => {
    if (!match(d)) return;
    hits++;
    const idx = tierIndex(d);
    (idx >= 0 ? groups[idx] : other).items.push({ d, no: draws.length - i });
  });
  if (other.items.length) groups.push(other);

  return (
    <section className="board" aria-label="中獎牆">
      <header className="section-head">
        <h2 className="section-title">中獎牆</h2>
        <span className="section-sub">已抽出 {draws.length} 張</span>
        <GuildLegend value={guild} onPick={draws.length ? setGuild : undefined} counts={draws.length ? guildCounts : undefined} />
        {/* 有人領過才出現（還沒開始發獎時不用） */}
        {anyClaim && (
          <button type="button" className="board-open" aria-pressed={open} onClick={() => setOpen(!open)}>
            未領取 {openCount}
          </button>
        )}
        {people.length > 0 && <PeopleSearch people={people} myName={myName} filter={filter} onChange={setFilter} />}
      </header>
      <div className={`cork ${bgImage ? 'cork--custom' : ''}`} style={bgImage ? { backgroundImage: `url("${bgImage}")` } : undefined}>
        {!draws.length ? (
          <p className="cork__empty">還沒有人抽獎，第一張籤等你來貼</p>
        ) : filtering && !hits ? (
          <p className="cork__empty">{needle ? `${guild ? `${guildOf(guild)?.label || '這個公會'}裡` : ''}找不到「${filter.q.trim()}」${open ? '未領取' : ''}的籤` : open ? '沒有未領取的籤' : '這個公會還沒有人抽到'}</p>
        ) : (
          // 篩選時只列出這個人有抽到的賞
          groups
            .filter((g) => !filtering || g.items.length)
            .map((g) => {
            const color = prizeColor(prizes, g.idx);
            // 一獎金色、二獎銀色、SP 賞銅色（規則見 prizeRanks；SP 賞排在獎品清單最後，所以在中獎牆也是最後一區）
            const rank = g.idx >= 0 ? RANK_CLASS[ranks[g.idx]] : '';
            const limit = limits[g.key] || PAGE;
            const shown = g.items.slice(0, limit);
            return (
              <section key={g.key} className={`cork__group ${rank} ${g.items.length ? '' : 'is-empty'}`} aria-label={`${g.tier} ${g.name}`}>
                <h3 className="cork__label">
                  <span className="cork__badge" style={{ backgroundColor: color }}>
                    {g.idx >= 0 ? tierMark(g.tier) : '?'}
                  </span>
                  <span className="cork__tier">{g.tier}</span>
                  <span className="cork__pname">{g.name}</span>
                  {g.items.length > 0 && <span className="cork__count">{g.items.length} 張</span>}
                </h3>
                {/* 還沒人抽到：留一個虛線空位，像獎單上還空著的格子 */}
                {!g.items.length && (
                  <div className="cork__vacant">
                    <span className="cork__vacant-mark" style={{ color }}>
                      {g.idx >= 0 ? tierMark(g.tier) : '?'}
                    </span>
                    還沒有人抽到
                  </div>
                )}
                {g.items.length > 0 && (
                  <ul className="cork__list">
                    {shown.map(({ d, no }) => {
                      const key = d.time + d.name;
                      const h = hash01(key);
                      const mine = d.name === myName;
                      const fresh = highlightTime === d.time && mine;
                      const tilt = (h - 0.5) * 4;
                      return (
                        <motion.li
                          key={key}
                          className={`wticket ${mine ? 'is-mine' : ''} ${rank}`}
                          style={{ rotate: tilt }}
                          initial={fresh ? { scale: 1.5, y: -80, opacity: 0, rotate: -12 } : false}
                          animate={{ scale: 1, y: 0, opacity: 1, rotate: tilt }}
                          transition={{ type: 'spring', stiffness: 260, damping: 16, delay: fresh ? 0.2 : 0 }}
                        >
                          <span className="wticket__pin" style={rank ? undefined : { backgroundColor: ['#c8372d', '#23395b', '#d9a521'][Math.floor(h * 3)] }} />
                          <div className="wticket__paper">
                            <div className="wticket__main">
                              <span className="wticket__badge" style={{ backgroundColor: color }}>
                                <span className="wticket__mark">{tierMark(d.tier)}</span>
                              </span>
                              <span className="wticket__info">
                                {mine && <span className="stamp stamp--open wticket__you">你</span>}
                                <GuildName className="wticket__name" name={d.name} guild={d.guild} />
                                <span className="wticket__prize">{shownPrizeName(d, g.idx >= 0 ? prizes[g.idx] : null)}</span>
                                <span className="wticket__date">{fmtTime(d.time)}</span>
                              </span>
                              {/* 抽到的款式 */}
                              {/* 抽到的款式；沒有款式就貼獎品封面，連封面都沒有就貼一張賞別小卡 */}
                              <VariantPhotos
                                // 開了籤還沒挑款式：不貼封面（像是拿到封面那款），貼賞別小卡
                                urls={d.imageUrls?.length ? d.imageUrls : d.imageUrl ? [d.imageUrl] : d.variantPending ? [] : [prizeCover(g.idx >= 0 ? prizes[g.idx] : {})]}
                                names={d.variantNames?.some(Boolean) || (d.imageUrls?.length ?? 0) > 1 ? d.variantNames : [shownPrizeName(d, g.idx >= 0 ? prizes[g.idx] : null)]}
                                mark={tierMark(d.tier)}
                                color={color}
                              />
                            </div>
                            <div className="wticket__tear">
                              <span className="wticket__no">No.{String(no).padStart(3, '0')}</span>
                              {/* 直書：去掉空白，超過兩個字縮小，避免折成兩行（折行會跑到左邊，看起來像「賞 A」） */}
                              <b className={`wticket__tier ${d.tier.replace(/\s+/g, '').length > 2 ? 'is-long' : ''}`} style={{ color }} title={d.tier}>
                                {d.tier.replace(/\s+/g, '')}
                              </b>
                              {d.claim && <span className={`wticket__claim is-${d.claim}`}>{d.claim === 'done' ? '已領' : '已寄出'}</span>}
                            </div>
                          </div>
                        </motion.li>
                      );
                    })}
                  </ul>
                )}
                {g.items.length > limit && (
                  <div className="cork__more">
                    <button className="btn btn--small" onClick={() => setLimits((l) => ({ ...l, [g.key]: limit + PAGE }))}>
                      再顯示 {Math.min(PAGE, g.items.length - limit)} 張
                    </button>
                  </div>
                )}
              </section>
            );
          })
        )}
      </div>
    </section>
  );
}

type Filter = { q: string; exact: boolean };

/** 搜尋抽獎者：打字即時篩選（名字包含即可），下拉清單點選＝只看這個人 */
function PeopleSearch({ people, myName, filter, onChange }: { people: [string, number][]; myName: string; filter: Filter; onChange: (f: Filter) => void }) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const needle = filter.q.trim().toLowerCase();
  const iDrew = people.some(([n]) => n === myName);
  // 清單：沒打字時「只看我」放最前面；有打字時列出名字包含它的人
  const list: { label: string; name: string; count: number }[] = [
    ...(iDrew && !needle ? [{ label: '只看我', name: myName, count: people.find(([n]) => n === myName)?.[1] || 0 }] : []),
    ...people.filter(([n]) => !needle || n.toLowerCase().includes(needle)).map(([n, c]) => ({ label: n, name: n, count: c })),
  ].slice(0, 30);
  const pick = (name: string) => {
    onChange({ q: name, exact: true });
    setOpen(false);
  };

  return (
    <div
      className={`board__search ${filter.q ? 'is-on' : ''}`}
      ref={box}
      onBlur={(e) => !box.current?.contains(e.relatedTarget as Node) && setOpen(false)}
    >
      <span className="board__search-icon" aria-hidden="true">
        ⌕
      </span>
      <input
        type="search"
        value={filter.q}
        placeholder="搜尋抽獎者"
        aria-label="搜尋抽獎者"
        role="combobox"
        aria-expanded={open}
        aria-controls="board-people"
        autoComplete="off"
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange({ q: e.target.value, exact: false });
          setOpen(true);
          setHi(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') (e.preventDefault(), setOpen(true), setHi((h) => Math.min(h + 1, list.length - 1)));
          else if (e.key === 'ArrowUp') (e.preventDefault(), setHi((h) => Math.max(h - 1, 0)));
          else if (e.key === 'Enter' && open && list[hi]) (e.preventDefault(), pick(list[hi].name));
          else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {filter.q && (
        <button type="button" className="board__search-clear" aria-label="清除搜尋" onClick={() => onChange({ q: '', exact: false })}>
          ✕
        </button>
      )}
      {open && list.length > 0 && (
        <ul className="board__people" id="board-people" role="listbox">
          {list.map((x, i) => (
            <li key={x.label + i} role="option" aria-selected={i === hi}>
              <button type="button" className={i === hi ? 'is-hi' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(x.name)} onMouseEnter={() => setHi(i)}>
                <span>{x.label}</span>
                <small>{x.count} 張</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 抽到的款式：紙膠帶貼的小照片，一張籤多個時疊成一小疊（最多顯示 3 張） */
function VariantPhotos({ urls, names = [], mark, color }: { urls: string[]; names?: string[]; mark: string; color: string }) {
  const imgs = urls.map(safeImg).filter(Boolean);
  const gallery = imgs.map((u, k) => ({ src: u, caption: names[k] || (imgs.length > 1 ? `第 ${k + 1} 個` : '') }));
  if (!imgs.length)
    return (
      <span className="wticket__photos">
        <span className="wticket__variant wticket__variant--blank" style={{ rotate: '4deg', color }} aria-hidden>
          {mark}
        </span>
      </span>
    );
  const shown = imgs.slice(0, 3);
  return (
    <span className={`wticket__photos ${imgs.length > 1 ? 'is-stack' : ''}`} title={imgs.length > 1 ? `${imgs.length} 個` : undefined}>
      {shown.map((u, k) => (
        <span key={k} className="wticket__variant" style={{ rotate: `${[4, -5, 8][k]}deg`, zIndex: shown.length - k }}>
          <ZoomImg src={u} alt={names[k] || '抽到的款式'} loading="lazy" caption={gallery[k].caption} gallery={gallery} index={k} />
        </span>
      ))}
      {imgs.length > 1 && <b className="wticket__pcount">×{imgs.length}</b>}
    </span>
  );
}
