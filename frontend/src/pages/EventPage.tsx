import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { api, ApiError } from '../api/client';
import { connectLive } from '../api/live';
import type { Draw, DrawResult, EventDetail, Me, Prize } from '../types';
import { fmtTime, prizeColor, prizeCover, prizeRanks, safeImg, shownPrizeName, STATUS_LABEL, tierMark } from '../lib/format';
import { useUI } from '../ui/AppUI';
import { StatusStamp } from '../ui/controls';
import { Crew } from '../ui/Crew';
import { ChunkBoundary } from '../ui/ChunkBoundary';
import { hasWebGL } from '../lib/chunks';
import { Loading } from '../App';
import { PrizePoster } from '../event/PrizePoster';
import { ZoomImg } from '../ui/ZoomImg';
import { WinnerBoard } from '../event/WinnerBoard';
import { PublicLog } from '../event/PublicLog';
import { TicketReveal } from '../event/TicketReveal';
import { Broadcast } from '../event/Broadcast';
import { BcastLog } from '../event/BcastLog';
import { BCAST_BGS } from '../event/bcastBgs';
import { BonusGiftFx, FxLoop, topLeft } from '../event/Celebration';

/** 活動頁自動更新的間隔 */
const POLL_MS = 60_000;
const POLL_LIVE_MS = 5 * 60_000;

const KujiStage = lazy(() => import('../event/stage/KujiStage'));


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

  // 籤箱的自訂圖：拿到活動資料就先下載（和籤箱程式同時抓），用跟籤箱一樣的跨網域模式，才會共用快取
  const boxNetUrl = safeImg(d?.event.theme?.boxNet);
  const ticketImgUrl = safeImg(d?.event.theme?.ticket);
  const preloaded = useRef<HTMLImageElement[]>([]); // 留著參考，下載中不會被回收
  useEffect(() => {
    if (!webgl) return;
    for (const u of [boxNetUrl, ticketImgUrl]) {
      if (!u) continue;
      const img = new Image();
      preloaded.current.push(img);
      img.crossOrigin = 'anonymous';
      img.referrerPolicy = 'no-referrer';
      img.src = u;
    }
  }, [webgl, boxNetUrl, ticketImgUrl]);

  // 自動更新：別人抽完、留言後不用重新整理就看得到（中獎牆、剩餘張數、特效廣播）。
  // 只在畫面開著、自己沒在抽或開籤時更新；切回這個分頁時馬上更新一次。失敗就安靜略過，下次再試。
  const busy = useRef(false);
  busy.current = drawing || !!reveal || !!pending.current;
  // 同一個瀏覽器開了好幾個分頁：自己抽完、挑完款式就通知其他分頁重新讀（抽數、我的籤）
  const tabs = useRef<BroadcastChannel | null>(null);
  const tellTabs = useCallback(() => tabs.current?.postMessage('mine'), []);
  /** 抽完、開完籤後：期間錯過的推送補讀一次 */
  const catchUp = useRef<() => void>(() => {});
  useEffect(() => {
    if (!drawing && !reveal) catchUp.current();
  }, [drawing, reveal]);
  /** 強制整份重讀（下面的即時更新裡設定） */
  const forceRefetch = useRef<() => void>(() => {});
  // 預告的全體加抽：到生效時間重讀一次（拿到新的可抽次數）；大家錯開 0～3 秒
  const nextBonusAt = Math.min(...(d?.bonus || []).filter((b) => !b.live).map((b) => Date.parse(b.at)), Infinity);
  useEffect(() => {
    if (!Number.isFinite(nextBonusAt)) return;
    const wait = nextBonusAt - Date.now() + 500 + Math.random() * 3000;
    if (wait > 2 ** 31 - 1) return;
    // 伺服器（房間鬧鐘）也會叫大家重讀；這裡是備援。裝置時鐘比伺服器快時第一次可能太早：之後每 20 秒再讀，最多 3 次（生效後 nextBonusAt 變了就停）
    const ts = [0, 1, 2, 3].map((k) => window.setTimeout(() => forceRefetch.current(), Math.max(0, wait) + k * 20_000));
    return () => ts.forEach((t) => window.clearTimeout(t));
  }, [nextBonusAt]);
  // 即時更新：別人抽完一兩秒內就推過來（Cloudflare 版才有）；定時更新留著當備援
  useEffect(() => {
    let alive = true;
    let last = Date.now();
    let dirty = false; // 有推送但當下不能套用（分頁在背景、自己正在抽）：之後補讀一次
    const refresh = () => {
      if (document.hidden || busy.current) return;
      last = Date.now();
      dirty = false;
      api<EventDetail | { unchanged: true; version: number }>('event.get', { eventId, version: version.current })
        .then((r) => {
          if (!alive || busy.current || 'unchanged' in r) return;
          const g = accept(r);
          // 變更紀錄已經按「載入更多」看了比較多筆時，保留目前看的，不要跳回第一頁
          setD((cur) => (cur && cur.publicLog.items.length > g.publicLog.items.length ? { ...g, publicLog: cur.publicLog } : g));
        })
        .catch((e) => {
          // 沒資格看了（身分組被拿掉、活動限定改了、活動被刪）：不用再收推送
          if (e instanceof ApiError && ['FORBIDDEN', 'NOT_FOUND'].includes(e.code)) live.close();
        });
    };
    /** 強制整份重讀；現在不方便（背景、正在抽）就記著，之後補 */
    const refetch = () => {
      if (!alive) return;
      if (document.hidden || busy.current) {
        dirty = true;
        return;
      }
      version.current = undefined;
      refresh();
    };
    catchUp.current = () => {
      if (dirty) refetch();
    };
    forceRefetch.current = refetch;
    let refetchTimer = 0;
    const live = connectLive(eventId, (m) => {
      if (!alive) return;
      // 有人抽了沒開、時間到了：讀一次（就算在背景），伺服器公開後會推給大家。剛打開還在載入就不用（載入本身就會公開）
      if (m?.poke) {
        if (version.current === undefined) return;
        if (!document.hidden && !busy.current) return refresh();
        return void api('event.get', { eventId, version: version.current }).catch((e) => {
          if (e instanceof ApiError && ['FORBIDDEN', 'NOT_FOUND'].includes(e.code)) live.close();
        });
      }
      if (typeof m?.v !== 'number') return;
      // 「請重讀」不看版本號（推送可能先後顛倒）；整個活動的人同時收到，錯開 0～1.5 秒，連續收到只讀一次
      if (m.refetch || !m.pub) {
        if (!refetchTimer) refetchTimer = window.setTimeout(() => ((refetchTimer = 0), refetch()), Math.random() * 1500);
        return;
      }
      // 資料：版本號沒變新就略過
      if (version.current !== undefined && m.v <= version.current) return;
      if (document.hidden || busy.current) {
        dirty = true;
        return;
      }
      const pub = m.pub;
      version.current = m.v;
      setD((cur) =>
        cur
          ? { ...cur, ...mergeClaims(cur, pub.publicDraws), version: m.v, prizes: pub.prizes, admins: pub.admins, publicDraws: pub.publicDraws, bonus: pub.bonus ?? cur.bonus, publicLog: cur.publicLog.items.length > pub.publicLog.items.length ? cur.publicLog : pub.publicLog }
          : cur,
      );
    });
    const ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`kuji-event-${eventId}`) : null;
    tabs.current = ch;
    if (ch)
      ch.onmessage = () => {
        if (document.hidden || busy.current) dirty = true;
        else {
          version.current = undefined; // 個人狀態變了，版本號不一定變：強制重讀
          refresh();
        }
      };
    // 定時更新：即時連線正常時只當備援，5 分鐘一次；斷線時 1 分鐘一次
    const t = window.setInterval(() => {
      if (live.connected() && Date.now() - last < POLL_LIVE_MS) return;
      refresh();
    }, POLL_MS);
    const onVis = () => {
      if (document.hidden) return;
      live.wake();
      if (dirty) version.current = undefined;
      if (dirty || Date.now() - last > 5000) refresh();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      catchUp.current = () => {};
      clearTimeout(refetchTimer);
      live.close();
      ch?.close();
      tabs.current = null;
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [eventId, accept]);

  const isAdmin = !!d && (d.perms.prize || d.perms.access);
  const canView = isAdmin || !!d?.perms.view; // 擁有者：唯讀也能進後台看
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
      toast(quota > 1 ? '抽獎次數用完了' : '你已經抽過了');
      return false;
    }
    if (d.event.status !== 'open') {
      toast(`${STATUS_LABEL[d.event.status]}，目前不開放抽獎`);
      // 畫面還是「尚未開始」但時間已經到了：重讀一次就能抽
      if (d.event.status === 'upcoming' && Date.now() >= Date.parse(d.event.startAt)) load();
      return false;
    }
    if (!d.hasRole) {
      toast(needRoles(d.requiredRoles), true);
      return false;
    }
    const question = quota > 1 ? `還可抽 ${drawsLeftOf(d)} 次，就抽這張嗎？` : '每人限抽一次，就抽這張嗎？';
    const ok = await ask(question, [{ label: '就這張！', value: true, tone: 'primary' }], '再挑一下');
    if (!ok) return false;
    setDrawing(true);
    try {
      // 這次抽獎的編號：人多自動重送時沿用，後端看到同一個編號只會回傳同一張，不會多扣一抽
      pending.current = await api<DrawResult>('event.draw', { eventId, reqId: newReqId() });
      tellTabs();
      return true;
    } catch (e) {
      showError(e);
      if (e instanceof ApiError && ['ALREADY_DRAWN', 'SOLD_OUT', 'EVENT_CLOSED', 'FORBIDDEN'].includes(e.code)) load();
      return false;
    } finally {
      setDrawing(false);
    }
  }, [d, asMember, ask, toast, showError, eventId, load, tellTabs]);

  /** 自己挑款式：送出後更新我的籤、獎品數量；中獎牆另外重新讀取 */
  const chooseVariant = useCallback(
    async (drawId: string, variantIds: string[] | 'random'): Promise<Draw> => {
      const r = await api<{ draw: Draw; prizes: Prize[] }>('draw.chooseVariant', { eventId, drawId, variantIds });
      tellTabs();
      if (pending.current?.draw.id === drawId) pending.current = { ...pending.current, draw: { ...pending.current.draw, ...r.draw, choices: undefined }, prizes: r.prizes };
      setD((cur) => (cur ? { ...cur, prizes: r.prizes, myDraws: myDrawsOf(cur).map((x) => (x.id === drawId ? { ...x, ...r.draw, choices: undefined } : x)), myDraw: cur.myDraw?.id === drawId ? { ...cur.myDraw, ...r.draw } : cur.myDraw } : cur));
      if (!pending.current) api<EventDetail>('event.get', { eventId }).then((g) => setD(accept(g))).catch(() => {});
      return r.draw;
    },
    [eventId, accept, tellTabs],
  );

  // 開籤後才上中獎牆：撕開封條時通知伺服器（失敗再試一次；真的沒送到，伺服器 3 分鐘後也會自動公開）
  const opened = useRef(new Set<string>());
  /** 送出中的開籤通知（開完籤要等它送到再重讀，不然中獎牆會少這張） */
  const revealing = useRef(new Map<string, Promise<unknown>>());
  const openDraw = useCallback(
    (x: Draw) => {
      if (!x.held || !x.id || opened.current.has(x.id)) return;
      opened.current.add(x.id);
      const send = () => api('draw.reveal', { eventId, drawId: x.id }).then(tellTabs);
      const job = send()
        .catch(() => new Promise((ok) => window.setTimeout(ok, 3000)).then(send))
        .catch(() => {});
      revealing.current.set(x.id, job);
    },
    [eventId, tellTabs],
  );
  /** 這個分頁可以顯示結果的籤：已公開的，或在這個分頁開過的（別的分頁抽了還沒開的先不顯示結果） */
  const seen = (x: Draw) => !x.held || (!!x.id && opened.current.has(x.id));

  // 開籤畫面外還有沒挑款式的籤（例如開籤時關掉分頁）：一律隨機給，不能之後再挑
  const autoPicked = useRef(new Set<string>());
  useEffect(() => {
    if (!d || reveal || pending.current) return;
    const left = (d.myDraws || []).filter((x) => x.variantPending && x.id && !autoPicked.current.has(x.id) && (!x.held || opened.current.has(x.id)));
    if (!left.length) return;
    left.forEach((x) => autoPicked.current.add(x.id!));
    Promise.all(left.map((x) => chooseVariant(x.id!, 'random')))
      .then(() => toast(`沒挑款式的籤已隨機給 ${left.length} 張`))
      .catch(showError);
  }, [d, reveal, chooseVariant, toast, showError]);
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
    const byTime = (a: { time: string }, b: { time: string }) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0);
    const mine = [r.draw, ...myDrawsOf(d).filter((x) => x.id !== r.draw.id)].sort(byTime);
    setD({ ...d, myDraw: mine[0], myDraws: mine, drawsLeft, prizes: r.prizes, canDraw: drawsLeft > 0, publicDraws: [{ time: r.draw.time, name: r.draw.name, tier: r.draw.tier, prizeName: r.draw.prizeName, ...(r.draw.message ? { message: r.draw.message } : {}), ...(r.draw.guild ? { guild: r.draw.guild } : {}), ...(r.draw.imageUrl ? { imageUrl: r.draw.imageUrl, imageUrls: r.draw.imageUrls, variantNames: r.draw.variantNames } : {}), ...(r.draw.variantPending ? { variantPending: true } : {}) }, ...d.publicDraws.filter((x) => !(x.time === r.draw.time && x.name === r.draw.name))].sort(byTime) });
    // 再抽一張：留在籤箱（確保籤箱在畫面內）；否則捲到中獎牆看結果
    setTimeout(() => document.querySelector(again ? '.event-stage' : '.board')?.scrollIntoView({ behavior: 'smooth', block: again ? 'center' : 'start' }), 120);
    // 開籤通知送到後整份重讀（開籤期間別人抽、管理員改設定也一起補上）
    Promise.resolve(r.draw.id ? revealing.current.get(r.draw.id) : undefined)
      .then(() => api<EventDetail>('event.get', { eventId }))
      .then((g) => {
        if (pending.current) return;
        const n = accept(g);
        setD((cur) => (cur && cur.publicLog.items.length > n.publicLog.items.length ? { ...n, publicLog: cur.publicLog } : n));
      })
      .catch(() => {});
  }, [d, eventId, accept]);

  if (!d) return <Loading />;

  const ev = d.event;
  const theme = ev.theme || {};
  const left = d.prizes.reduce((s, p) => s + p.remaining, 0);
  const total = d.prizes.reduce((s, p) => s + p.total, 0);
  const myDraws = asMember ? [] : myDrawsOf(d).filter(seen);
  // 還沒開的籤（別的分頁抽的、開籤時重新整理）：按一下走開籤流程
  const unopened = asMember || reveal ? [] : myDrawsOf(d).filter((x) => !seen(x));
  const openUnopened = () => {
    const x = unopened[unopened.length - 1]; // 最早的一張
    if (!x || pending.current) return;
    const p = d.prizes.find((q) => q.id === x.prizeId);
    pending.current = { draw: x, imageUrl: x.imageUrl || (p && !x.variantPending ? prizeCover(p) : ''), prizes: d.prizes, drawsLeft: drawsLeftOf(d) };
    setReveal(pending.current);
  };
  const myDraw = myDraws[0] || null; // 最新一張
  // 開始發獎了（有人領過）才提示自己還有幾張沒領
  const claimStarted = d.publicDraws.some((x) => x.claim) || myDraws.some((x) => x.claim);
  const myIdx = myDraw ? d.prizes.findIndex((p) => p.id === myDraw.prizeId) : -1;
  // 有款式：顯示抽到的那一款；否則顯示獎項圖
  // 還沒挑款式：不顯示圖（避免以為拿到封面那款）；保密款式沒挑前也一樣
  const myImg = myDraw?.imageUrl || (myIdx >= 0 && !myDraw?.variantPending ? prizeCover(d.prizes[myIdx]) : '');
  const cover = safeImg(ev.coverUrl);
  const quota = asMember ? ev.drawsPerUser ?? 1 : quotaOf(d);
  const drawsLeft = asMember ? quota : drawsLeftOf(d);

  const revealRank = reveal ? prizeRanks(reveal.prizes)[reveal.prizes.findIndex((p) => p.id === reveal.draw.prizeId)] || '' : '';

  const hint = asMember
    ? '預覽中：點籤不會抽獎'
    : myDrawsOf(d).length && drawsLeft <= 0
      ? quota > 1
        ? '抽獎次數用完了，可以轉轉看箱子'
        : '你已經抽過了，可以轉轉看箱子'
      : ev.status !== 'open'
        ? `${STATUS_LABEL[ev.status]}・目前不開放抽獎`
        : !d.hasRole
          ? needRoles(d.requiredRoles)
          : !left
            ? '籤已經全部抽完了'
            : drawsLeft <= 0
              ? '你沒有抽獎次數'
              : myDraws.length
                ? `還可以抽 ${drawsLeft} 次・再點一張籤`
                : '拖曳轉動籤箱・點一張籤抽出來';

  return (
    <section className="page event">
      {import.meta.env.DEV && new URLSearchParams(location.search).has('fxloop') ? (
        <FxLoop top={topLeft(d.prizes)} msgs={d.bonusGift?.msgs} />
      ) : (
        !asMember && d.canDraw && <BonusGiftFx gift={d.bonusGift} top={topLeft(d.prizes)} me={me.user.name} drawsLeft={drawsLeft} />
      )}
      {asMember && (
        <div className="preview-banner">
          <span>預覽成員畫面{ev.status === 'upcoming' ? '（活動還沒開始，成員還進不來）' : ''}</span>
          <a className="btn btn--small" href={`#/event/${ev.id}/manage`}>
            結束預覽
          </a>
        </div>
      )}

      <div className="event-top">
        <a href="#/" className="back">
          <span className="back__arrow" aria-hidden="true">
            <svg viewBox="0 0 16 16" width="14" height="14">
              <path d="M10 3 5 8l5 5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          <span className="back__text">
            <small>BACK</small>
            活動一覽
          </span>
        </a>
        {canView && !asMember && (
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
          <div className="hero__crew">
            {d.organizer && <Crew label="主辦" tone="host" people={[{ ...d.organizer, isOwner: d.admins.some((a) => a.isOwner && a.discordId === d.organizer?.discordId) }]} />}
            {/* 主辦者已經單獨列出，管理員這排不再重複 */}
            <Crew label="管理員" tone="staff" people={d.admins.filter((a) => a.discordId !== d.organizer?.discordId)} />
          </div>
        </div>
      </header>

      {ev.testMode && (
        <div className="test-banner" role="status">
          <b>測試模式</b>
          <span>只有管理員看得到。</span>
        </div>
      )}

      <div className="event-main">
        <div className="event-stage">
          {webgl ? (
            <ChunkBoundary className="stage">
              <Suspense fallback={<div className="stage stage--loading" />}>
                <KujiStage count={left} title={ev.name} theme={theme} onPick={onPick} onArrived={onArrived} hint={hint} />
              </Suspense>
            </ChunkBoundary>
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
          {/* 有資格就顯示（還沒抽過、只有 1 抽也提示） */}
          {quota >= 1 && ev.status === 'open' && (asMember || d.hasRole) && (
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
          {ev.status === 'open' && (d.bonus || []).length > 0 && (
            <ul className="bonus-notice">
              {d.bonus!.map((b, i) => (
                <li key={i}>
                  {!b.live && <span>{fmtTime(b.at)} 起</span>}
                  <b>全體加抽 +{b.n}</b>
                  {b.tiers.length > 0 && (
                    <small>
                      {b.live ? '' : '之前'}抽中 {b.tiers.join('、')} 的除外
                      {b.live && b.excluded.length > 0 ? `：${b.excluded.join('、')}${(b.excludedCount ?? 0) > b.excluded.length ? ` 等 ${b.excludedCount} 人` : ''}` : ''}
                    </small>
                  )}
                </li>
              ))}
            </ul>
          )}
          {unopened.length > 0 && (
            <button className="btn btn--primary unopened-btn" onClick={openUnopened}>
              你有 {unopened.length} 張籤還沒開・開籤
            </button>
          )}
          {myDraw ? (
            <div className="my-ticket">
              {myDraw.claim && <span className={`my-ticket__claim is-${myDraw.claim}`}>{myDraw.claim === 'done' ? '已領' : '已寄出'}</span>}
              <span className="my-ticket__label">{myDraws.length > 1 ? '最新一張' : '你的籤'}</span>
              <span className="my-ticket__tier" style={{ backgroundColor: prizeColor(d.prizes, myIdx) }}>
                {tierMark(myDraw.tier)}
              </span>
              <span className="my-ticket__name">
                <b>{myDraw.tier}</b> {shownPrizeName(myDraw, myIdx >= 0 ? d.prizes[myIdx] : null)}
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
                  <span className="my-ticket__total">
                    共 {myDraws.length} 張
                    {claimStarted && <ClaimLeft draws={myDraws} />}
                  </span>
                  {/* 同一種獎合併成一行（依獎品順序，大獎在前），抽很多張也不會拉很長 */}
                  <ul className="my-ticket__all" aria-label="你抽到的全部">
                    {groupDraws(myDraws, d.prizes).map((g) => (
                      <li key={g.key} className={g.done === g.n ? 'is-done' : ''}>
                        <span className="my-ticket__chip" style={{ backgroundColor: prizeColor(d.prizes, g.idx) }}>
                          {tierMark(g.tier)}
                        </span>
                        <span className="my-ticket__pname">
                          <b>{g.tier}</b> {g.prizeName}
                        </span>
                        {g.n > 1 && <b className="my-ticket__count">×{g.n}</b>}
                        {(g.done > 0 || g.sent > 0) && (
                          <span className="my-ticket__got">
                            {g.done === g.n ? '已領' : [g.done > 0 && `已領 ${g.done}`, g.sent > 0 && `已寄出 ${g.sent}`].filter(Boolean).join('・')}
                          </span>
                        )}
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
                <li>點一張喜歡的籤</li>
                <li>撕開封條看結果</li>
              </ol>            </div>
          )}
        </aside>
      </div>

      <Broadcast draws={d.publicDraws} prizes={d.prizes} bgs={BCAST_BGS} />
      <BcastLog draws={d.publicDraws} prizes={d.prizes} />
      <PrizePoster prizes={d.prizes} eventName={ev.name} myPrizeIds={myDraws.map((m) => m.prizeId || '')} headImage={safeImg(theme.posterHead)} />
      <WinnerBoard draws={d.publicDraws} prizes={d.prizes} myName={me.user.name} highlightTime={fresh} bgImage={safeImg(theme.boardBg)} />
      <PublicLog eventId={ev.id} page={d.publicLog} onPage={(p) => setD({ ...d, publicLog: p })} />

      <AnimatePresence>
        {reveal && (
          <TicketReveal
            key={reveal.draw.id || reveal.draw.time}
            draw={reveal.draw}
            imageUrl={reveal.imageUrl}
            tierIndex={reveal.prizes.findIndex((p) => p.id === reveal.draw.prizeId)}
            // 名次：1 獎、2 獎、SP 賞（規則見 prizeRanks）
            big={revealRank === 'first'}
            second={revealRank === 'second'}
            sp={revealRank === 'sp'}
            single={(reveal.prizes.find((p) => p.id === reveal.draw.prizeId)?.variantCount ?? 0) <= 1}
            onChoose={(ids) => chooseVariant(reveal.draw.id || '', ids)}
            onPeeled={() => openDraw(reveal.draw)}
            onRefreshChoices={async () => myDrawsOf(await api<EventDetail>('event.get', { eventId })).find((x) => x.id === reveal.draw.id)?.choices}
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

/**
 * 推送來的中獎牆帶著領獎狀態：自己的籤用「時間＋名字」對上中獎牆那張，更新已領／已寄出（改回還沒領也要清掉）。
 * 還沒公開的籤不在中獎牆上，維持原樣
 */
function mergeClaims(cur: EventDetail, pub: Draw[]): Partial<EventDetail> {
  const claimOf = new Map(pub.map((x) => [x.time + '|' + x.name, x.claim]));
  const fix = (x: Draw): Draw => {
    const k = x.time + '|' + x.name;
    if (!claimOf.has(k)) return x;
    const c = claimOf.get(k);
    if ((x.claim || undefined) === (c || undefined)) return x;
    const { claim: _old, ...rest } = x;
    return c ? { ...rest, claim: c } : rest;
  };
  return { ...(cur.myDraws ? { myDraws: cur.myDraws.map(fix) } : {}), ...(cur.myDraw ? { myDraw: fix(cur.myDraw) } : {}) };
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

/** 自己還有幾張沒領／已寄出 */
function ClaimLeft({ draws }: { draws: Draw[] }) {
  const open = draws.filter((x) => !x.claim).length;
  const sent = draws.filter((x) => x.claim === 'sent').length;
  if (!open && !sent) return <b className="my-ticket__left is-done">・全部領完了</b>;
  return <b className="my-ticket__left">{[open > 0 && `・還有 ${open} 張沒領`, sent > 0 && `・${sent} 張已寄出`].filter(Boolean).join('')}</b>;
}

/** 我的籤依獎品合併：大獎（獎品清單前面）在前；獎品已被刪除的排最後 */
function groupDraws(draws: Draw[], prizes: Prize[]) {
  const map = new Map<string, { key: string; tier: string; prizeName: string; idx: number; n: number; done: number; sent: number }>();
  for (const m of draws) {
    const key = m.prizeId || `${m.tier}|${m.prizeName}`;
    let g = map.get(key);
    if (!g) {
      const idx = prizes.findIndex((p) => p.id === m.prizeId);
      g = { key, tier: m.tier, prizeName: shownPrizeName(m, idx >= 0 ? prizes[idx] : null), idx, n: 0, done: 0, sent: 0 };
      map.set(key, g);
    }
    g.n++;
    if (m.claim === 'done') g.done++;
    else if (m.claim === 'sent') g.sent++;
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
  return roles && roles.length ? `需要身分組：${roles.join('、')}` : '沒有參加資格';
}
