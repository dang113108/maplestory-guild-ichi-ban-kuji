import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Draw, Prize } from '../types';
import { normalizeMsg } from '../lib/bcastText';
import { shownPrizeName } from '../lib/format';
import { guildOf, SPACE } from '../space';

/**
 * 廣播紀錄：左下角，預設收起；展開後像遊戲裡的聊天視窗，一行一則。
 * 內容只有抽獎後留下的廣播（不能打字聊天）。
 * 每則用一種喇叭樣式：由這張籤本身算出來（抽籤時間＋名字），每個人看到的都一樣、重新整理也不變，
 * 不用另外存資料庫；跟右上角特效廣播的隨機背景無關。
 */

/** 喇叭樣式：底色、文字色、道具名稱的顏色、前後的小圖示 */
export interface HornStyle {
  key: string;
  label: string;
  bg: string;
  fg: string;
  item: string;
  icon?: string;
}
export const HORNS: HornStyle[] = [
  { key: 'normal', label: '一般喇叭', bg: '#5b9df2', fg: '#10151f', item: '#3a1d7a' },
  { key: 'red', label: '紅喇叭', bg: '#a8ccf5', fg: '#1d3a6e', item: '#7a1d5a' },
  { key: 'world', label: '世界喇叭', bg: '#a3cd5e', fg: '#121a08', item: '#5a1d8a' },
  { key: 'item', label: '道具喇叭', bg: '#f6cd57', fg: '#231a05', item: '#5b1fa0' },
  { key: 'power', label: '高效能喇叭', bg: '#c99dbb', fg: '#4a1636', item: '#2d1a7a' },
  { key: 'heart', label: '愛心喇叭', bg: '#f1eef0', fg: '#b4258f', item: '#6a1fa8', icon: '❤' },
  { key: 'skull', label: '骷髏喇叭', bg: '#e45450', fg: '#130707', item: '#1a0538', icon: '💀' },
  { key: 'cake', label: '蛋糕喇叭', bg: '#ec6f97', fg: '#2a0d18', item: '#3d0f6e', icon: '🎂' },
  { key: 'pie', label: '派餅喇叭', bg: '#fbf684', fg: '#2a2408', item: '#5b1fa0', icon: '🥧' },
  { key: 'hot', label: '炎熱喇叭', bg: '#2e2a2d', fg: '#f28bd9', item: '#ffd36b' },
];

/** 同一張籤永遠得到同一種（FNV-1a 雜湊），看起來是隨機的 */
export function hornOf(d: { time: string; name: string }): HornStyle {
  let h = 0x811c9dc5;
  const s = `${d.time}|${d.name}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return HORNS[(h >>> 0) % HORNS.length];
}

/** 最多顯示幾則（最新的），太多會讓展開變慢 */
const MAX = 200;

export function BcastLog({ draws, prizes }: { draws: Draw[]; prizes: Prize[] }) {
  const [open, setOpen] = useState(false);
  // draws 新的在前；編號跟中獎牆一樣（最早一張是 No.001）
  const items = useMemo(() => {
    const out: { d: Draw; no: number; key: string }[] = [];
    draws.forEach((d, i) => {
      if (d.message && out.length < MAX) out.push({ d, no: draws.length - i, key: d.time + d.name });
    });
    return out.reverse(); // 聊天視窗：舊的在上、新的在下
  }, [draws]);

  // 收起時有新廣播：按鈕上顯示幾則沒看。
  // 記「看過哪幾則」而不是「看到哪一則」：留言是開籤後才寫的，早抽的人晚留言會插在中間；
  // 管理員刪掉留言時那則也會消失，用位置算都會不準
  const sig = items.map((x) => x.key).join('\n');
  const [seen, setSeen] = useState(() => new Set(items.map((x) => x.key)));
  useEffect(() => {
    if (open) setSeen(new Set(sig.split('\n')));
  }, [open, sig]);
  const fresh = open ? 0 : items.reduce((n, x) => n + (seen.has(x.key) ? 0 : 1), 0);

  // 展開、或有新的一則：捲到最下面（使用者往上翻舊的時候不打擾）
  const list = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  useLayoutEffect(() => {
    const el = list.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [open, sig]);

  if (!items.length) return null;

  const label = SPACE.guildTags.length ? '聯盟廣播' : '公會廣播';

  if (!open)
    return (
      <button type="button" className="blog-toggle" onClick={() => ((atBottom.current = true), setOpen(true))} aria-expanded="false">
        <span aria-hidden="true">📢</span>
        {label}
        {fresh > 0 && <b className="blog-toggle__new">{fresh > 99 ? '99+' : fresh}</b>}
      </button>
    );

  return (
    <section className="blog" aria-label={label}>
      <ol
        ref={list}
        className="blog__list"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
        }}
      >
        {items.map(({ d, no, key }) => {
          const h = hornOf(d);
          const p = prizes.find((x) => x.tier === d.tier && x.name === d.prizeName) || null;
          const g = guildOf(d.guild);
          return (
            <li key={key} className={`blog__row is-${h.key}`} style={{ backgroundColor: h.bg, color: h.fg, ['--item' as string]: h.item }} title={h.label}>
              {g && <img className="blog__guild" src={g.icon} alt={g.label} />}
              <b className="blog__name">{d.name}</b>
              <span className="blog__no">No.{String(no).padStart(3, '0')}</span>
              <span className="blog__colon">:</span>
              {h.icon && <span className="blog__icon" aria-hidden="true">{h.icon}</span>}
              <span className="blog__item">
                [{d.tier}] [{shownPrizeName(d, p)}]
              </span>{' '}
              <span className="blog__msg">{normalizeMsg(d.message || '').replace(/\n/g, ' ')}</span>
              {h.icon && <span className="blog__icon" aria-hidden="true">{h.icon}</span>}
            </li>
          );
        })}
      </ol>
      <div className="blog__bar">
        <span className="blog__tab">{label}</span>
        <span className="blog__note">抽獎後可以留言廣播</span>
        <button type="button" className="blog__min" onClick={() => setOpen(false)} aria-label="收起廣播紀錄" title="收起">
          <span aria-hidden="true">–</span>
        </button>
      </div>
    </section>
  );
}
