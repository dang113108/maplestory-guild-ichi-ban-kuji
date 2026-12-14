import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { EventSummary, Me } from '../types';
import { fmtDate, safeImg, STATUS_LABEL } from '../lib/format';
import { useUI } from '../ui/AppUI';
import { StatusStamp } from '../ui/controls';
import { Avatar, GuildIcon } from '../ui/Crew';
import { Loading } from '../App';
import { SPACE } from '../space';
import { ZoomView } from '../ui/ZoomImg';

interface EventPage {
  items: EventSummary[];
  total: number;
  page: number;
  pageSize: number;
  counts?: Record<Filter, number>;
}

type Filter = 'all' | 'open' | 'upcoming' | 'closed';
const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'open', label: '販售中' },
  { key: 'upcoming', label: '即將開始' },
  { key: 'closed', label: '已關閉' },
];

const STALE = new Error('stale');

export function EventListPage({ me }: { me: Me }) {
  const { showError } = useUI();
  const [page, setPage] = useState(0);
  // 篩選記在這次瀏覽（回到列表時保持）
  const [filter, setFilter] = useState<Filter>(() => {
    const saved = sessionStorage.getItem('kuji_list_filter');
    return FILTERS.some((f) => f.key === saved) ? (saved as Filter) : 'all';
  });
  const [data, setData] = useState<EventPage | null>(null);
  const [busy, setBusy] = useState(false);
  // 抓過的頁先留著：切篩選／換頁直接顯示，背景再更新（不用等伺服器）
  const cache = useRef(new Map<string, EventPage>());
  const want = useRef('');
  // 每個 key 最後一次發出的請求編號：慢回來的舊結果不寫進快取
  const sent = useRef(new Map<string, number>());
  const reqNo = useRef(0);
  // 卡片進場動畫只在第一次載入播，切篩選不重播
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    const key = `${filter}:${page}`;
    want.current = key;
    const load = (f: Filter, p: number) => {
      const k = `${f}:${p}`;
      const n = ++reqNo.current;
      sent.current.set(k, n);
      return api<EventPage>('events.list', { page: p, ...(f !== 'all' ? { filter: f } : {}) }).then((d) => {
        if (sent.current.get(k) !== n) throw STALE;
        cache.current.set(k, d);
        return d;
      });
    };
    const hit = cache.current.get(key);
    if (hit) setData(hit);
    setBusy(!hit);
    load(filter, page)
      .then((d) => {
        if (want.current !== key) return;
        // 活動變少、這頁已經不存在：回最後一頁
        const last = Math.max(0, Math.ceil(d.total / d.pageSize) - 1);
        if (page > last) return setPage(last);
        setData(d);
        // 第一次載入後，其他篩選的第一頁先抓好
        if (cache.current.size === 1 && d.counts)
          for (const f of FILTERS)
            if (f.key !== filter && (f.key === 'all' || d.counts[f.key] > 0))
              load(f.key, 0).catch(() => {});
      })
      .catch((e) => e !== STALE && want.current === key && showError(e))
      .finally(() => want.current === key && setBusy(false));
  }, [page, filter, showError]);

  useEffect(() => {
    if (!data || entered) return;
    const t = setTimeout(() => setEntered(true), 1500);
    return () => clearTimeout(t);
  }, [data, entered]);

  if (!data) return <Loading />;
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const go = (p: number) => {
    setPage(p);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">活動一覽</h1>
        {me.canCreateEvents && (
          <a href="#/new" className="btn btn--primary" title={me.createOnce ? '你有一次建立活動的權限，建立後就用掉' : undefined}>
            {me.createOnce ? '建立活動（限一次）' : '建立活動'}
          </a>
        )}
      </header>

      {data.counts && data.counts.all > 0 && (
        <div className="list-filter" role="group" aria-label="篩選活動">
          {FILTERS.filter((f) => f.key === 'all' || f.key === filter || data.counts![f.key] > 0).map((f) => (
            <button
              key={f.key}
              type="button"
              className={`list-filter__item ${f.key === filter ? 'is-on' : ''}`}
              aria-pressed={f.key === filter}
              onClick={() => {
                setEntered(true);
                setFilter(f.key);
                setPage(0);
                sessionStorage.setItem('kuji_list_filter', f.key);
              }}
            >
              {f.label}
              <small>{data.counts![f.key]}</small>
            </button>
          ))}
        </div>
      )}

      {!data.items.length ? (
        <p className="empty">{filter === 'all' ? '目前沒有可參加的活動' : `沒有${FILTERS.find((f) => f.key === filter)?.label || ''}的活動`}</p>
      ) : (
        <div className={`poster-grid ${busy ? 'is-busy' : ''} ${entered ? 'is-entered' : ''}`}>
          {data.items.map((ev, i) => (
            <EventPoster key={ev.id} ev={ev} i={i} />
          ))}
        </div>
      )}

      {pages > 1 && (
        <nav className="pager-nums" aria-label="分頁">
          <button className="btn btn--small" disabled={page === 0 || busy} onClick={() => go(page - 1)}>
            上一頁
          </button>
          {Array.from({ length: pages }, (_, i) => (
            <button key={i} className={`btn btn--small ${i === page ? 'btn--primary' : 'btn--ghost'}`} disabled={busy} aria-current={i === page ? 'page' : undefined} onClick={() => go(i)}>
              {i + 1}
            </button>
          ))}
          <button className="btn btn--small" disabled={page >= pages - 1 || busy} onClick={() => go(page + 1)}>
            下一頁
          </button>
        </nav>
      )}
    </section>
  );
}

/** 活動卡：海報就是主視覺，旁邊只留必要資訊 */
function EventPoster({ ev, i }: { ev: EventSummary; i: number }) {
  const style = { '--i': i } as React.CSSProperties; // 進場依序貼上
  const cover = safeImg(ev.coverUrl);
  const [zoom, setZoom] = useState(false);
  const closeZoom = useCallback(() => setZoom(false), []);
  const left = ev.drawsLeft ?? (ev.myDraw ? 0 : 1);
  const count = ev.myDrawCount ?? (ev.myDraw ? 1 : 0);
  const cta = !ev.canEnter
    ? ev.status === 'open'
      ? '沒有參加資格'
      : STATUS_LABEL[ev.status]
    : !ev.hasRole && !ev.isAdmin
      ? '限定身分組'
      : ev.status === 'open' && left > 0 && ev.hasRole
        ? count
          ? `再抽 ${left}`
          : '去抽獎'
        : (ev.isAdmin || ev.canView) && ev.status !== 'open'
          ? ev.isAdmin
            ? '管理'
            : '檢視'
          : '看結果';
  const body = (
    <>
      <div className="pcard__poster">
        {cover ? (
          <img src={cover} alt={ev.name} loading="lazy" />
        ) : (
          <div className="pcard__default" aria-hidden="true">
            <span className="pcard__guild">{SPACE.name}</span>
            <span className="pcard__name">{ev.name}</span>
            <span className="pcard__mark">賞</span>
          </div>
        )}
        <span className="pcard__stamp">
          <StatusStamp status={ev.status} />
        </span>
        {ev.testMode && <span className="pcard__test">測試模式</span>}
        {ev.myDraw && (
          <span className="pcard__mine">
            {/* 多張時：張數＋抽到過的最大獎 */}
            <small>{count > 1 ? `你抽到 ${count} 張・最大` : '你抽到'}</small>
            {ev.myDraw.tier}
          </span>
        )}
      </div>
      <div className="pcard__meta">
        <span className="pcard__no">No.{String(ev.no || 0).padStart(3, '0')}</span>
        <b className="pcard__title">{ev.name}</b>
        <span className="pcard__date">
          {fmtDate(ev.startAt)} – {fmtDate(ev.endAt)}
        </span>
        {ev.organizer && (
          <span className="pcard__host" title={`主辦：${ev.organizer.name}`}>
            <span className="pcard__hostlabel">主辦</span>
            <Avatar p={ev.organizer} />
            <GuildIcon guild={ev.organizer.guild} />
            <span className="pcard__hostname">{ev.organizer.name}</span>
          </span>
        )}
        <span className="pcard__cta">{cta}</span>
      </div>
    </>
  );
  if (ev.canEnter)
    return (
      <a className="pcard" href={`#/event/${ev.id}`} title={ev.description || ev.name} style={style}>
        {body}
      </a>
    );
  // 還沒開放、進不去：點卡片放大看海報（沒有海報的照舊不能點）
  if (ev.status === 'upcoming' && cover)
    return (
      <>
        <button type="button" className="pcard is-disabled is-peek" style={style} title={`${ev.name}（點一下看海報）`} onClick={() => setZoom(true)}>
          {body}
        </button>
        {zoom && <ZoomView items={[{ src: cover, caption: ev.name }]} alt={ev.name} onClose={closeZoom} />}
      </>
    );
  return (
    <div className="pcard is-disabled" aria-disabled="true" style={style}>
      {body}
    </div>
  );
}
