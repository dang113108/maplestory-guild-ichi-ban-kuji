import { api } from '../api/client';
import type { LogPage } from '../types';
import { actionLabel, summarizeLog } from '../lib/logText';
import { fmtTime } from '../lib/format';
import { Pager } from '../ui/controls';

/** 公開變更紀錄（所有參加者可見） */
export function PublicLog({ eventId, page, onPage }: { eventId: string; page: LogPage; onPage: (p: LogPage) => void }) {
  return (
    <section className="ledger" aria-label="公開變更紀錄">
      <header className="section-head">
        <h2 className="section-title">公開變更紀錄</h2>
        <span className="section-sub">獎品與規則的每次修改都會記在這裡</span>
      </header>
      {!page.items.length ? (
        <p className="empty">目前沒有任何變更</p>
      ) : (
        <ol className="ledger__list">
          {page.items.map((l, i) => {
            const s = summarizeLog(l);
            return (
              <li key={l.time + i} className="ledger__row">
                <time className="ledger__time">{fmtTime(l.time)}</time>
                <span className="ledger__who">{l.actorName}</span>
                <span className="ledger__what">
                  <b>{actionLabel(l.action)}</b>
                  {s && <span>　{s}</span>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <Pager
        total={page.total}
        offset={page.offset}
        count={page.items.length}
        pageSize={page.pageSize}
        onPage={(off) => api<LogPage>('event.publicLog', { eventId, offset: off }).then(onPage)}
      />
    </section>
  );
}
