import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { api, ApiError } from '../api/client';
import type { DrawResult, EventDetail, Me } from '../types';
import { fmtTime, safeImg, STATUS_LABEL, tierColor, tierMark } from '../lib/format';
import { useUI } from '../ui/AppUI';
import { PermTag, StatusStamp } from '../ui/controls';
import { Loading } from '../App';
import { PrizePoster } from '../event/PrizePoster';
import { WinnerBoard } from '../event/WinnerBoard';
import { PublicLog } from '../event/PublicLog';
import { TicketReveal } from '../event/TicketReveal';

const KujiStage = lazy(() => import('../event/stage/KujiStage'));

function hasWebGL(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

export function EventPage({ eventId, me, preview }: { eventId: string; me: Me; preview: boolean }) {
  const { ask, toast, showError } = useUI();
  const [d, setD] = useState<EventDetail | null>(null);
  const [reveal, setReveal] = useState<DrawResult | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [fresh, setFresh] = useState<string>();
  const pending = useRef<DrawResult | null>(null);
  const webgl = useMemo(hasWebGL, []);

  const load = useCallback(
    () =>
      api<EventDetail>('event.get', { eventId })
        .then(setD)
        .catch((e) => {
          showError(e);
          if (!/^AUTH_/.test(e.code)) location.hash = '#/';
        }),
    [eventId, showError],
  );
  useEffect(() => {
    load();
  }, [load]);

  const isAdmin = !!d && (d.perms.prize || d.perms.access);
  const asMember = preview && isAdmin; // 預覽：顯示還沒抽過的一般成員看到的畫面

  /** 使用者點了一張籤 */
  const onPick = useCallback(async (): Promise<boolean> => {
    if (!d) return false;
    if (asMember) {
      toast('預覽中無法抽獎');
      return false;
    }
    if (d.myDraw) {
      toast('你已經抽過這個活動了');
      return false;
    }
    if (d.event.status !== 'open') {
      toast(`${STATUS_LABEL[d.event.status]}，目前不開放抽獎`);
      return false;
    }
    if (!d.hasRole) {
      toast(needRoles(d.requiredRoles), true);
      return false;
    }
    const ok = await ask('每個活動每人只能抽一次，就抽這張嗎？', [{ label: '就這張！', value: true, tone: 'primary' }], '再挑一下');
    if (!ok) return false;
    setDrawing(true);
    try {
      pending.current = await api<DrawResult>('event.draw', { eventId });
      return true;
    } catch (e) {
      // 人多時：第一次其實抽成功了、只是回應沒收到，自動重送後才拿到 ALREADY_DRAWN → 把那張籤拿回來照常開
      if (e instanceof ApiError && e.code === 'ALREADY_DRAWN') {
        const g = await api<EventDetail>('event.get', { eventId }).catch(() => null);
        if (g?.myDraw) {
          const prize = g.prizes.find((p) => p.id === g.myDraw!.prizeId);
          pending.current = { draw: g.myDraw, imageUrl: prize?.imageUrl || '', prizes: g.prizes };
          return true;
        }
      }
      showError(e);
      if (e instanceof ApiError && ['ALREADY_DRAWN', 'SOLD_OUT', 'EVENT_CLOSED', 'FORBIDDEN'].includes(e.code)) load();
      return false;
    } finally {
      setDrawing(false);
    }
  }, [d, asMember, ask, toast, showError, eventId, load]);

  const onArrived = useCallback(() => {
    if (pending.current) setReveal(pending.current);
  }, []);

  /** 開完籤：更新海報、貼上中獎牆 */
  const finishReveal = useCallback(() => {
    const r = pending.current;
    pending.current = null;
    setReveal(null);
    if (!r || !d) return;
    setFresh(r.draw.time);
    setD({ ...d, myDraw: r.draw, prizes: r.prizes, canDraw: false, publicDraws: [{ time: r.draw.time, name: r.draw.name, tier: r.draw.tier, prizeName: r.draw.prizeName }, ...d.publicDraws] });
    setTimeout(() => document.querySelector('.board')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 120);
    api<EventDetail>('event.get', { eventId })
      .then((g) => setD((cur) => (cur ? { ...cur, publicLog: g.publicLog, publicDraws: g.publicDraws } : g)))
      .catch(() => {});
  }, [d, eventId]);

  if (!d) return <Loading />;

  const ev = d.event;
  const theme = ev.theme || {};
  const left = d.prizes.reduce((s, p) => s + p.remaining, 0);
  const total = d.prizes.reduce((s, p) => s + p.total, 0);
  const myDraw = asMember ? null : d.myDraw;
  const myIdx = myDraw ? d.prizes.findIndex((p) => p.id === myDraw.prizeId) : -1;
  const myImg = myIdx >= 0 ? d.prizes[myIdx].imageUrl : '';
  const cover = safeImg(ev.coverUrl);

  const hint = asMember
    ? '預覽中：點籤不會抽獎'
    : myDraw
      ? '你已經抽過了，可以轉轉看箱子'
      : ev.status !== 'open'
        ? `${STATUS_LABEL[ev.status]}・目前不開放抽獎`
        : !d.hasRole
          ? needRoles(d.requiredRoles)
          : left
            ? '拖曳轉動籤箱・點一張籤抽出來'
            : '籤已經全部抽完了';

  return (
    <section className="page event">
      {asMember && (
        <div className="preview-banner">
          <span>預覽模式：一般成員看到的畫面{ev.status === 'upcoming' ? '（活動尚未開始，成員目前還無法進入）' : ''}</span>
          <a className="btn btn--small" href={`#/event/${ev.id}/manage`}>
            結束預覽
          </a>
        </div>
      )}

      <div className="event-top">
        <a href="#/" className="back">
          ← 活動一覽
        </a>
        {isAdmin && !asMember && (
          <a className="btn" href={`#/event/${ev.id}/manage`}>
            管理後台
          </a>
        )}
      </div>

      <header className="hero">
        {cover && <img className="hero__cover" src={cover} alt="" />}
        <div className="hero__text">
          <StatusStamp status={ev.status} />
          <h1 className="hero__title">{ev.name}</h1>
          <p className="hero__date">
            {fmtTime(ev.startAt)} ～ {fmtTime(ev.endAt)}
          </p>
          {ev.description && <p className="hero__desc">{ev.description}</p>}
          <p className="hero__admins">
            管理員：
            {d.admins.map((a) => (
              <span key={a.discordId} className="hero__admin">
                {a.name || a.discordId}
                {a.isOwner && <PermTag kind="owner" />}
              </span>
            ))}
          </p>
        </div>
      </header>

      <div className="event-main">
        <div className="event-stage">
          {webgl ? (
            <Suspense fallback={<div className="stage stage--loading" />}>
              <KujiStage count={left} title={ev.name} theme={theme} onPick={onPick} onArrived={onArrived} hint={hint} />
            </Suspense>
          ) : (
            <FlatBox left={left} hint={hint} onDraw={async () => (await onPick()) && onArrived()} />
          )}
          {drawing && <div className="stage__busy">抽籤中…</div>}
        </div>

        <aside className="event-side">
          <div className="counter">
            <span className="counter__label">剩餘</span>
            <FlipNum n={left} />
            <span className="counter__total">/ {total} 張</span>
          </div>
          {myDraw ? (
            <div className="my-ticket">
              <span className="my-ticket__label">你的籤</span>
              <span className="my-ticket__tier" style={{ backgroundColor: tierColor(myIdx) }}>
                {tierMark(myDraw.tier)}
              </span>
              <span className="my-ticket__name">
                <b>{myDraw.tier}</b> {myDraw.prizeName}
              </span>
              {safeImg(myImg) && <img src={safeImg(myImg)} alt="" />}
              <span className="sub">{fmtTime(myDraw.time)}</span>
            </div>
          ) : (
            <div className="how">
              <h2 className="how__title">抽法</h2>
              <ol>
                <li>拖曳籤箱轉一轉，或按「搖一搖」</li>
                <li>從箱子裡點一張喜歡的籤</li>
                <li>撕開封條看結果</li>
              </ol>            </div>
          )}
        </aside>
      </div>

      <PrizePoster prizes={d.prizes} eventName={ev.name} myPrizeId={myDraw?.prizeId} headImage={safeImg(theme.posterHead)} />
      <WinnerBoard draws={d.publicDraws} prizes={d.prizes} myName={me.user.name} highlightTime={fresh} bgImage={safeImg(theme.boardBg)} />
      <PublicLog eventId={ev.id} page={d.publicLog} onPage={(p) => setD({ ...d, publicLog: p })} />

      <AnimatePresence>
        {reveal && (
          <TicketReveal
            draw={reveal.draw}
            imageUrl={reveal.imageUrl}
            tierIndex={reveal.prizes.findIndex((p) => p.id === reveal.draw.prizeId)}
            // 最高賞：獎品清單的第一項（只有一種獎品時不算）
            big={reveal.prizes.length > 1 && reveal.prizes[0]?.id === reveal.draw.prizeId}
            sealImage={safeImg(theme.seal)}
            onClose={finishReveal}
          />
        )}
      </AnimatePresence>
    </section>
  );
}

/** 剩餘張數：數字變動時像翻牌一樣往下翻一格 */
function FlipNum({ n }: { n: number }) {
  return (
    <span className="counter__num flipnum" aria-live="polite">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={n}
          className="flipnum__v"
          initial={{ y: '-90%', rotateX: 80, opacity: 0 }}
          animate={{ y: 0, rotateX: 0, opacity: 1 }}
          exit={{ y: '90%', rotateX: -80, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 320, damping: 20 }}
        >
          {n}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** 不支援 WebGL 時的簡易版 */
function FlatBox({ left, hint, onDraw }: { left: number; hint: string; onDraw: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="stage stage--flat">
      <div className="flatbox">
        <span className="flatbox__label">一番賞</span>
        <span className="flatbox__count">殘 {left}</span>
      </div>
      <div className="stage__bar">
        <span className="stage__hint">{hint}</span>
        <button
          className={`btn btn--primary ${busy ? 'is-busy' : ''}`}
          disabled={busy || !left}
          onClick={async () => {
            setBusy(true);
            await onDraw();
            setBusy(false);
          }}
        >
          抽一張
        </button>
      </div>
    </div>
  );
}

function needRoles(roles?: string[]) {
  return roles && roles.length ? `需要身分組：${roles.join('、')}` : '你沒有參加這個活動的資格';
}
