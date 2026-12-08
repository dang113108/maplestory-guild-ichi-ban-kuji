import { useState } from 'react';
import { api } from '../api/client';
import type { LogPage } from '../types';
import { actionLabel, LEVEL_LABEL, logLevel, summarizeLog } from '../lib/logText';
import { fmtTime } from '../lib/format';
import { LoadMore, useLogFeed } from '../ui/LogFeed';

/** 公開變更紀錄（所有參加者可見）；預設收起，要看再打開 */
export function PublicLog({ eventId, page, onPage }: { eventId: string; page: LogPage; onPage: (p: LogPage) => void }) {
  const [open, setOpen] = useState(false);
  const feed = useLogFeed(page, (off) => api<LogPage>('event.publicLog', { eventId, offset: off }).then(onPage));
  return (
    <section className="ledger" aria-label="公開變更紀錄">
      <header className="section-head">
        <h2 className="section-title">公開變更紀錄</h2>
        <button type="button" className="ledger__toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? '收起' : '展開'}
        </button>
      </header>
      {!open ? null : !page.items.length ? (
        <p className="empty">目前沒有任何變更</p>
      ) : (
        <ol className="ledger__list">
          {feed.visible.map((l, i) => {
            const s = summarizeLog(l);
            const lv = logLevel(l);
            return (
              <li key={l.time + i} className={`ledger__row lv--${lv}`}>
                <time className="ledger__time">{fmtTime(l.time)}</time>
                <span className="ledger__who">{l.actorName}</span>
                <span className="ledger__what">
                  {LEVEL_LABEL[lv] && <span className={`lv-tag lv-tag--${lv}`}>{LEVEL_LABEL[lv]}</span>}
                  <b>{actionLabel(l.action)}</b>
                  {s && <span>　{s}</span>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {open && <LoadMore feed={feed} />}
    </section>
  );
}
