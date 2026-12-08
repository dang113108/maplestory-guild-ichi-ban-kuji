import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { api, ApiError } from '../api/client';
import type { Draw, DrawResult, EventDetail, Me, Prize } from '../types';
import { fmtTime, prizeColor, prizeCover, prizeRanks, safeImg, STATUS_LABEL, tierMark } from '../lib/format';
import { VariantChooser } from '../event/VariantChooser';
import { useUI } from '../ui/AppUI';
import { PermTag, StatusStamp } from '../ui/controls';
import { Loading } from '../App';
import { PrizePoster } from '../event/PrizePoster';
import { ZoomImg } from '../ui/ZoomImg';
import { WinnerBoard } from '../event/WinnerBoard';
import { PublicLog } from '../event/PublicLog';
import { TicketReveal } from '../event/TicketReveal';
import { Broadcast } from '../event/Broadcast';
import { BCAST_BGS } from '../event/bcastBgs';

/** 活動頁自動更新的間隔 */
const POLL_MS = 60_000;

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

  // 後端回傳的活動版本號：自動更新時帶上，沒變就只回 {unchanged: true}（新後端才有；GAS 版沒有這個欄位）
  const version = useRef<number | undefined>(undefined);
  const accept = useCallback((g: EventDetail) => {
    version.current = g.version;
    return g;
  }, []);

  const load = useCallback(
    () =>
      api<EventDetail>('event.get', { eventId })
        .then((g) => setD(accept(g)))
        .catch((e) => {
          showError(e);
          if (!/^AUTH_/.test(e.code)) location.hash = '#/';
        }),
    [eventId, showError, accept],
  );
  useEffect(() => {
    load();
  }, [load]);

  // 自動更新：別人抽完、留言後不用重新整理就看得到（中獎牆、剩餘張數、特效廣播）。
  // 只在畫面開著、自己沒在抽或開籤時更新；切回這個分頁時馬上更新一次。失敗就安靜略過，下次再試。
  const busy = useRef(false);
  busy.current = drawing || !!reveal || !!pending.current;
  useEffect(() => {
    let alive = true;
    let last = Date.now();
    const refresh = () => {
      if (document.hidden || busy.current) return;
      last = Date.now();
      api<EventDetail | { unchanged: true; version: number }>('event.get', { eventId, version: version.current })
        .then((r) => {
          if (!alive || busy.current || 'unchanged' in r) return;
          const g = accept(r);
          // 變更紀錄已經按「載入更多」看了比較多筆時，保留目前看的，不要跳回第一頁
          setD((cur) => (cur && cur.publicLog.items.length > g.publicLog.items.length ? { ...g, publicLog: cur.publicLog } : g));
        })
        .catch(() => {});
    };
    const t = window.setInterval(refresh, POLL_MS);
    const onVis = () => !document.hidden && Date.now() - last > 5000 && refresh();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [eventId, accept]);

  const isAdmin = !!d && (d.perms.prize || d.perms.access);
  const asMember = preview && isAdmin; // 預覽：顯示還沒抽過的一般成員看到的畫面

  /** 使用者點了一張籤 */
  const onPick = useCallback(async (): Promise<boolean> => {
    if (!d) return false;
    if (asMember) {
      toast('預覽中無法抽獎');
      return false;
    }
    const quota = quotaOf(d);
    if (drawsLeftOf(d) <= 0) {
      toast(quota > 1 ? '你的抽獎次數已經用完了' : '你已經抽過這個活動了');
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
    const question = quota > 1 ? `你還可以抽 ${drawsLeftOf(d)} 次，就抽這張嗎？` : '每個活動每人只能抽一次，就抽這張嗎？';
    const ok = await ask(question, [{ label: '就這張！', value: true, tone: 'primary' }], '再挑一下');
    if (!ok) return false;
    setDrawing(true);
    try {
      // 這次抽獎的編號：人多自動重送時沿用，後端看到同一個編號只會回傳同一張，不會多扣一抽
      pending.current = await api<DrawResult>('event.draw', { eventId, reqId: newReqId() });
      return true;
    } catch (e) {
      showError(e);
      if (e instanceof ApiError && ['ALREADY_DRAWN', 'SOLD_OUT', 'EVENT_CLOSED', 'FORBIDDEN'].includes(e.code)) load();
      return false;
    } finally {
      setDrawing(false);
    }
  }, [d, asMember, ask, toast, showError, eventId, load]);

  /** 自己挑款式：送出後更新我的籤、獎品數量；中獎牆另外重新讀取 */
  const [choosing, setChoosing] = useState<Draw | null>(null);
  const chooseVariant = useCallback(
    async (drawId: string, variantIds: string[]): Promise<Draw> => {
      const r = await api<{ draw: Draw; prizes: Prize[] }>('draw.chooseVariant', { eventId, drawId, variantIds });
      if (pending.current?.draw.id === drawId) pending.current = { ...pending.current, draw: { ...pending.current.draw, ...r.draw, choices: undefined }, prizes: r.prizes };
      setD((cur) => (cur ? { ...cur, prizes: r.prizes, myDraws: myDrawsOf(cur).map((x) => (x.id === drawId ? { ...x, ...r.draw, choices: undefined } : x)), myDraw: cur.myDraw?.id === drawId ? { ...cur.myDraw, ...r.draw } : cur.myDraw } : cur));
      if (!pending.current) api<EventDetail>('event.get', { eventId }).then((g) => setD(accept(g))).catch(() => {});
      return r.draw;
    },
    [eventId, accept],
  );

  const onArrived = useCallback(() => {
    if (pending.current) setReveal(pending.current);
  }, []);

  /** 開完籤：更新海報、貼上中獎牆 */
  const finishReveal = useCallback((again = false) => {
    const r = pending.current;
    pending.current = null;
    setReveal(null);
    if (!r || !d) return;
    setFresh(r.draw.time);
    const drawsLeft = r.drawsLeft ?? 0;
    setD({ ...d, myDraw: r.draw, myDraws: [r.draw, ...myDrawsOf(d).filter((x) => x.id !== r.draw.id)],drawsLeft, prizes: r.prizes, canDraw: drawsLeft > 0, publicDraws: [{ time: r.draw.time, name: r.draw.name, tier: r.draw.tier, prizeName: r.draw.prizeName, ...(r.draw.message ? { message: r.draw.message } : {}), ...(r.draw.guild ? { guild: r.draw.guild } : {}), ...(r.draw.imageUrl ? { imageUrl: r.draw.imageUrl } : {}) }, ...d.publicDraws] });
    // 再抽一張：留在籤箱（確保籤箱在畫面內）；否則捲到中獎牆看結果
    setTimeout(() => document.querySelector(again ? '.event-stage' : '.board')?.scrollIntoView({ behavior: 'smooth', block: again ? 'center' : 'start' }), 120);
    api<EventDetail>('event.get', { eventId })
      .then((g) => setD((cur) => (cur ? { ...cur, version: g.version, publicLog: g.publicLog, publicDraws: g.publicDraws } : accept(g))))
      .catch(() => {});
  }, [d, eventId]);

  if (!d) return <Loading />;

  const ev = d.event;
  const theme = ev.theme || {};
  const left = d.prizes.reduce((s, p) => s + p.remaining, 0);
  const total = d.prizes.reduce((s, p) => s + p.total, 0);
  const myDraws = asMember ? [] : myDrawsOf(d);
  const myDraw = myDraws[0] || null; // 最新一張
  const myIdx = myDraw ? d.prizes.findIndex((p) => p.id === myDraw.prizeId) : -1;
  const myPendings = myDraws.filter((x) => x.variantPending && x.choices?.length);
  // 有款式：顯示抽到的那一款；否則顯示獎項圖
  // 還沒挑款式：不顯示圖（避免以為拿到封面那款）；保密款式沒挑前也一樣
  const myImg = myDraw?.imageUrl || (myIdx >= 0 && !myDraw?.variantPending ? prizeCover(d.prizes[myIdx]) : '');
  const cover = safeImg(ev.coverUrl);
  const quota = asMember ? ev.drawsPerUser ?? 1 : quotaOf(d);
  const drawsLeft = asMember ? quota : drawsLeftOf(d);

  const revealRank = reveal ? prizeRanks(reveal.prizes)[reveal.prizes.findIndex((p) => p.id === reveal.draw.prizeId)] || '' : '';

  const hint = asMember
    ? '預覽中：點籤不會抽獎'
    : myDraws.length && drawsLeft <= 0
      ? quota > 1
        ? '抽獎次數用完了，可以轉轉看箱子'
        : '你已經抽過了，可以轉轉看箱子'
      : ev.status !== 'open'
        ? `${STATUS_LABEL[ev.status]}・目前不開放抽獎`
        : !d.hasRole
          ? needRoles(d.requiredRoles)
          : !left
            ? '籤已經全部抽完了'
            : myDraws.length
              ? `還可以抽 ${drawsLeft} 次・再點一張籤`
              : '拖曳轉動籤箱・點一張籤抽出來';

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
        {cover && <ZoomImg className="hero__cover" src={cover} alt={`${ev.name} 海報`} />}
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
          {quota > 1 && ev.status === 'open' && (
            <div className={`draws-left ${drawsLeft ? '' : 'is-empty'}`}>
              {drawsLeft ? (
                <>
                  還可以抽 <b>{drawsLeft}</b> 次
                </>
              ) : (
                '抽獎次數已用完'
              )}
              <small>共 {quota} 次</small>
            </div>
          )}
          {/* 還沒挑款式的籤：各自一行，跟「最新一張」分開 */}
          {myPendings.length > 0 && (
            <div className="my-pending">
              <span className="my-pending__title">待挑款式</span>
              <ul>
                {myPendings.map((x) => (
                  <li key={x.id}>
                    <span className="my-ticket__chip" style={{ backgroundColor: prizeColor(d.prizes, d.prizes.findIndex((p) => p.id === x.prizeId)) }}>
                      {tierMark(x.tier)}
                    </span>
                    <span className="my-ticket__pname">
                      <b>{x.tier}</b> {x.prizeName}
                    </span>
                    <button type="button" className="btn btn--small btn--primary" onClick={() => setChoosing(x)}>
                      挑選
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {myDraw ? (
            <div className="my-ticket">
              <span className="my-ticket__label">{myDraws.length > 1 ? '最新一張' : '你的籤'}</span>
              <span className="my-ticket__tier" style={{ backgroundColor: prizeColor(d.prizes, myIdx) }}>
                {tierMark(myDraw.tier)}
              </span>
              <span className="my-ticket__name">
                <b>{myDraw.tier}</b> {myDraw.prizeName}
              </span>
              {(myDraw.imageUrls?.length ?? 0) > 1 ? (
                <span className="my-ticket__imgs">
                  {myDraw.imageUrls!.map(safeImg).filter(Boolean).map((u, k) => (
                    <img key={k} src={u} alt="" />
                  ))}
                </span>
              ) : (
                safeImg(myImg) && <img src={safeImg(myImg)} alt="" />
              )}
              <span className="sub">{fmtTime(myDraw.time)}</span>
              {myDraws.length > 1 && (
                <>
                  <span className="my-ticket__total">共 {myDraws.length} 張</span>
                  {/* 同一種獎合併成一行（依獎品順序，大獎在前），抽很多張也不會拉很長 */}
                  <ul className="my-ticket__all" aria-label="你抽到的全部">
                    {groupDraws(myDraws, d.prizes).map((g) => (
                      <li key={g.key}>
                        <span className="my-ticket__chip" style={{ backgroundColor: prizeColor(d.prizes, g.idx) }}>
                          {tierMark(g.tier)}
                        </span>
                        <span className="my-ticket__pname">
                          <b>{g.tier}</b> {g.prizeName}
                        </span>
                        {g.n > 1 && <b className="my-ticket__count">×{g.n}</b>}
                      </li>
                    ))}
                  </ul>
                </>
              )}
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

      <Broadcast draws={d.publicDraws} prizes={d.prizes} bgs={BCAST_BGS} />
      <PrizePoster prizes={d.prizes} eventName={ev.name} myPrizeIds={myDraws.map((m) => m.prizeId || '')} headImage={safeImg(theme.posterHead)} />
      <WinnerBoard draws={d.publicDraws} prizes={d.prizes} myName={me.user.name} highlightTime={fresh} bgImage={safeImg(theme.boardBg)} />
      <PublicLog eventId={ev.id} page={d.publicLog} onPage={(p) => setD({ ...d, publicLog: p })} />

      {/* 開籤時沒挑款式：之後從側欄「挑選款式」補挑 */}
      {choosing && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="挑選款式" onClick={(e) => e.target === e.currentTarget && setChoosing(null)}>
          <div className="modal__sheet paper">
            <p>
              <b>{choosing.tier}</b> {choosing.prizeName}
            </p>
            <VariantChooser
              choices={choosing.choices || []}
              count={choosing.chooseCount || 1}
              distinct={!!choosing.chooseDistinct}
              onChoose={async (id) => {
                await chooseVariant(choosing.id || '', id);
                setChoosing(null);
                toast('已選好款式');
              }}
            />
            <button type="button" className="btn btn--ghost" onClick={() => setChoosing(null)}>
              之後再挑
            </button>
          </div>
        </div>
      )}

      <AnimatePresence>
        {reveal && (
          <TicketReveal
            draw={reveal.draw}
            imageUrl={reveal.imageUrl}
            tierIndex={reveal.prizes.findIndex((p) => p.id === reveal.draw.prizeId)}
            // 名次：1 獎、2 獎、SP 賞（規則見 prizeRanks）
            big={revealRank === 'first'}
            second={revealRank === 'second'}
            sp={revealRank === 'sp'}
            onChoose={(ids) => chooseVariant(reveal.draw.id || '', ids)}
            sealImage={safeImg(theme.seal)}
            onClose={() => finishReveal(false)}
            drawsLeft={reveal.drawsLeft ?? 0}
            onAgain={() => finishReveal(true)}
            onMessage={async (text) => {
              const res = await api<{ message: string }>('draw.message', { eventId, drawId: reveal.draw.id, message: text });
              // 記在這次的結果上，關掉開籤畫面時一起貼到中獎牆／特效廣播
              if (pending.current) pending.current = { ...pending.current, draw: { ...pending.current.draw, message: res.message } };
              return res.message;
            }}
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

/* 多抽：舊版後端沒有這些欄位時，當成每人一抽 */
function myDrawsOf(d: EventDetail): Draw[] {
  return d.myDraws ?? (d.myDraw ? [d.myDraw] : []);
}
function quotaOf(d: EventDetail): number {
  return d.drawQuota ?? 1;
}
function drawsLeftOf(d: EventDetail): number {
  return d.drawsLeft ?? (d.myDraw ? 0 : 1);
}

/** 我的籤依獎品合併：大獎（獎品清單前面）在前；獎品已被刪除的排最後 */
function groupDraws(draws: Draw[], prizes: Prize[]) {
  const map = new Map<string, { key: string; tier: string; prizeName: string; idx: number; n: number }>();
  for (const m of draws) {
    const key = m.prizeId || `${m.tier}|${m.prizeName}`;
    const g = map.get(key);
    if (g) g.n++;
    else map.set(key, { key, tier: m.tier, prizeName: m.prizeName, idx: prizes.findIndex((p) => p.id === m.prizeId), n: 1 });
  }
  return [...map.values()].sort((a, b) => (a.idx < 0 ? 1e9 : a.idx) - (b.idx < 0 ? 1e9 : b.idx));
}

function newReqId(): string {
  // randomUUID 只在 https 下有；本機區網測試（http）退回 getRandomValues
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

function needRoles(roles?: string[]) {
  return roles && roles.length ? `需要身分組：${roles.join('、')}` : '你沒有參加這個活動的資格';
}
