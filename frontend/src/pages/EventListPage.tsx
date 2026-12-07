import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { EventSummary, Me } from '../types';
import { fmtDate, safeImg, STATUS_LABEL } from '../lib/format';
import { useUI } from '../ui/AppUI';
import { PermTag, StatusStamp } from '../ui/controls';
import { Loading } from '../App';

export function EventListPage({ me }: { me: Me }) {
  const { showError } = useUI();
  const [events, setEvents] = useState<EventSummary[] | null>(null);

  useEffect(() => {
    api<EventSummary[]>('events.list').then(setEvents).catch(showError);
  }, [showError]);

  if (!events) return <Loading />;

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">活動一覽</h1>
        {me.isOwner && (
          <a href="#/settings" className="btn btn--primary">
            建立活動
          </a>
        )}
      </header>

      {!events.length ? (
        <p className="empty">目前沒有可以參加的活動</p>
      ) : (
        <div className="event-grid">
          {events.map((ev, i) => (
            <EventStub key={ev.id} ev={ev} index={i} />
          ))}
        </div>
      )}
    </section>
  );
}

/** 活動卡：做成撕線票根的樣子 */
function EventStub({ ev, index }: { ev: EventSummary; index: number }) {
  const cover = safeImg(ev.coverUrl);
  const label = ev.status === 'open' ? '進入抽獎' : ev.isAdmin ? '進入管理' : '查看結果';
  const reason = ev.status === 'open' ? '沒有參加資格' : STATUS_LABEL[ev.status];
  const body = (
    <>
      <div className="stub__main">
        <div className="stub__cover">{cover ? <img src={cover} alt="" loading="lazy" /> : <span className="stub__cover-mark">賞</span>}</div>
        <div className="stub__info">
          <StatusStamp status={ev.status} />
          <h2 className="stub__title">{ev.name}</h2>
          <p className="stub__date">
            {fmtDate(ev.startAt)} — {fmtDate(ev.endAt)}
          </p>
          {ev.description && <p className="stub__desc">{ev.description}</p>}
          <p className="stub__admins">
            {ev.admins.map((a) => (
              <span key={a.discordId} className="stub__admin">
                {a.name || a.discordId}
                {a.isOwner ? <PermTag kind="owner" /> : null}
              </span>
            ))}
          </p>
        </div>
      </div>
      <div className="stub__tear">
        <span className="stub__no">No.{String(index + 1).padStart(3, '0')}</span>
        {ev.myDraw ? (
          <span className="stub__result">
            <b>{ev.myDraw.tier}</b>
            <small>{ev.myDraw.prizeName}</small>
          </span>
        ) : (
          <span className="stub__cta">{ev.canEnter ? label : reason}</span>
        )}
      </div>
    </>
  );
  return ev.canEnter ? (
    <a className="stub" href={`#/event/${ev.id}`}>
      {body}
    </a>
  ) : (
    <div className="stub is-disabled" aria-disabled="true">
      {body}
    </div>
  );
}
