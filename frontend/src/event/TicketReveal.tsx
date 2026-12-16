import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, animate, motion, useMotionValue, useTransform } from 'motion/react';
import type { Draw } from '../types';
import { fmtTime, safeImg, tierColor, tierMark } from '../lib/format';
import { BCAST_MSG_LINES, normalizeMsg, wrapMsg } from '../lib/bcastText';
import { BcastLine } from './BcastLine';
import { VariantChooser } from './VariantChooser';
import { ZoomImg } from '../ui/ZoomImg';
import { useUI } from '../ui/AppUI';

/* ------------------------------------------------------------------ */
/* 開籤：把封條往左撕開，露出賞別。                                        */
/* ------------------------------------------------------------------ */

// 開籤時封條下只有賞別與名稱（撕的時候不會先看到圖）。有款式的獎項：完全撕開後，下面才跳出抽到的那一款或讓他挑一款
/** big：抽到 1 獎、second：抽到 2 獎、sp：抽到 SP 賞（和 2 獎同級、銅色），撕開後才有特效（撕開前不會有任何差別，避免提前洩漏） */
export function TicketReveal({
  draw,
  tierIndex,
  big = false,
  second = false,
  sp = false,
  single = false,
  sealImage,
  onClose,
  drawsLeft = 0,
  onAgain,
  onMessage,
  onChoose,
  onPeeled,
  onRefreshChoices,
}: {
  draw: Draw;
  imageUrl?: string;
  tierIndex: number;
  big?: boolean;
  second?: boolean;
  sp?: boolean;
  /** 只有一種（抽到才揭曉）：說「你的獎品」不說「你的款式」 */
  single?: boolean;
  sealImage?: string;
  onClose: () => void;
  /** 多抽：還剩幾次；> 0 時多一個「再抽一張」 */
  drawsLeft?: number;
  onAgain?: () => void;
  /** 抽完留言（特效廣播）；成功回傳存下的內容 */
  onMessage?: (text: string) => Promise<string>;
  /** 自己挑款式：送出後回傳更新後的籤 */
  onChoose?: (variantIds: string[] | 'random') => Promise<Draw>;
  /** 封條撕開了（看到結果）：通知伺服器公開這張籤 */
  onPeeled?: () => void;
  /** 挑款式時被別人挑走：重讀這張籤可挑的款式 */
  onRefreshChoices?: () => Promise<Draw['choices']>;
}) {
  // 挑完款式後換成新的籤（有圖）
  const [got, setGot] = useState<Draw>(draw);
  const silver = second || sp;
  const gotImgs = (got.imageUrls?.length ? got.imageUrls : [got.imageUrl || '']).map(safeImg).filter(Boolean);
  const gallery = gotImgs.map((u, k) => ({ src: u, caption: got.variantNames?.[k] }));
  const [peeled, setPeeled] = useState(false);
  const peeledCb = useRef(onPeeled);
  peeledCb.current = onPeeled;
  useEffect(() => {
    if (peeled) peeledCb.current?.();
  }, [peeled]);
  const downX = useRef<number | null>(null);
  const x = useMotionValue(0);
  const rotate = useTransform(x, [-260, 0], [-14, 0]);
  const shadow = useTransform(x, [-260, 0], [0.5, 0]);
  const color = sp ? 'var(--bronze)' : tierColor(tierIndex);

  // 提示可以撕：碰到封條之前，每隔一陣子自己往左掀一點再彈回。
  // 最多 10px，只會露出結果卡右側的空白內距，不會洩漏內容；一碰到就永久停止
  const touched = useRef(false);
  const stopNudge = useRef<() => void>(() => {});
  useEffect(() => {
    if (peeled || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let ctl: ReturnType<typeof animate> | null = null;
    let timer = 0;
    const loop = (delay: number) => {
      timer = window.setTimeout(() => {
        if (!touched.current) ctl = animate(x, [0, -10, -2, -6, 0], { duration: 1.1, ease: 'easeInOut' });
        loop(2400);
      }, delay);
    };
    loop(900);
    stopNudge.current = () => ctl?.stop();
    return () => {
      clearTimeout(timer);
      ctl?.stop();
    };
  }, [peeled, x]);

  // 還沒廣播就要離開：先問一下是不是真的不留言
  const [msgSent, setMsgSent] = useState(!!draw.message);
  const [msgTyped, setMsgTyped] = useState(false);
  const [leaving, setLeaving] = useState<null | (() => void)>(null);
  // 還沒挑款式就要離開：先問，確定就隨機給（給完留在畫面上讓他看到拿到什麼）
  const [askPick, setAskPick] = useState(false);
  const [randomBusy, setRandomBusy] = useState(false);
  const { showError } = useUI();
  // 提示只在真的還沒挑時顯示：不管從哪條路挑完（直接挑、隨機、重讀），提示都會自己收起
  const showPick = askPick && !!got.variantPending && !!got.choices?.length;
  const guard = (go: () => void) => () => {
    if (got.variantPending && got.choices?.length && onChoose) setAskPick(true);
    else if (onMessage && !msgSent) setLeaving(() => go);
    else go();
  };
  const pickRandom = async () => {
    if (!onChoose) return;
    setRandomBusy(true);
    try {
      setGot(await onChoose('random'));
      setAskPick(false);
    } catch (e) {
      // 多半是剛好挑好了或款式被拿完：顯示原因，重讀可挑的款式
      showError(e);
      const c = await onRefreshChoices?.().catch(() => undefined);
      if (c) setGot((g) => ({ ...g, choices: c }));
    } finally {
      setRandomBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !peeled) return;
      if (showPick) setAskPick(false);
      else if (leaving) setLeaving(null);
      else guard(onClose)();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peeled, onClose, leaving, msgSent, showPick, got]);

  return (
    <motion.div className="reveal" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <div className="reveal__inner">
        <p className={`reveal__kicker ${peeled && big ? 'is-big' : peeled && silver ? 'is-second' : ''} ${peeled && sp ? 'is-sp' : ''}`}>{peeled ? (big ? '大獎！！' : sp ? 'SP 賞！' : second ? '二獎！' : '恭喜！') : '往左撕開封條'}</p>

        {peeled && big && <motion.div className="reveal__rays" aria-hidden="true" initial={{ opacity: 0, scale: 0.4 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.6, ease: 'easeOut' }} />}
        {/* 2 獎：小一級的銀色光芒 */}
        {peeled && silver && <motion.div className={`reveal__rays reveal__rays--silver ${sp ? 'reveal__rays--sp' : ''}`} aria-hidden="true" initial={{ opacity: 0, scale: 0.5 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.5, ease: 'easeOut' }} />}

        <motion.div className="reveal__ticket" initial={{ scale: 0.6, rotate: -8, y: 60 }} animate={{ scale: 1, rotate: -2, y: 0 }} transition={{ type: 'spring', stiffness: 220, damping: 18 }}>
          {/* 底層：結果 */}
          <motion.div
            className={`reveal__result ${peeled && silver ? 'is-second' : ''} ${peeled && sp ? 'is-sp' : ''}`}
            animate={peeled && big ? { scale: [1, 1.1, 0.97, 1.04, 1] } : peeled && silver ? { scale: [1, 1.05, 0.99, 1] } : undefined}
            transition={{ duration: 0.6, delay: 0.25 }}
          >
            <div className="reveal__tier" style={{ backgroundColor: color }}>
              {tierMark(draw.tier)}
            </div>
            <div className="reveal__text">
              <span className="reveal__tiername">{draw.tier}</span>
              <span className="reveal__prize">{(single && got.variantNames?.[0]) || draw.prizeName}</span>
              <span className="reveal__time">{fmtTime(draw.time)}</span>
            </div>
          </motion.div>

          {/* 上層：封條 */}
          <AnimatePresence>
            {!peeled && (
              <motion.button
                type="button"
                className={`reveal__seal ${sealImage ? 'reveal__seal--custom' : ''}`}
                aria-label="撕開封條"
                drag="x"
                dragConstraints={{ left: -320, right: 0 }}
                dragElastic={0}
                // 放手就停在原處（不彈回、不滑行），可以分好幾次慢慢撕
                dragMomentum={false}
                style={{ x, rotate, ...(sealImage ? { backgroundImage: `url("${sealImage}")` } : {}) }}
                onPointerDown={(e) => {
                  downX.current = e.clientX;
                  touched.current = true;
                  stopNudge.current();
                }}
                onDragEnd={(_, info) => {
                  // 累計撕超過一半，或用力往左一甩，就整張撕開
                  if (x.get() < -180 || info.velocity.x < -800) setPeeled(true);
                }}
                // 拖到一半放開時瀏覽器也會送出 click：有移動就不算點擊
                onClick={(e) => {
                  const moved = downX.current !== null && e.detail > 0 && Math.abs(e.clientX - downX.current) > 5;
                  downX.current = null;
                  if (!moved) setPeeled(true);
                }}
                exit={{ x: -560, rotate: -32, opacity: 0, transition: { duration: 0.45, ease: [0.3, 0.7, 0.4, 1] } }}
              >
                {!sealImage && (
                  <>
                    <span className="reveal__seal-band" />
                    <span className="reveal__seal-text">一番賞</span>
                    <span className="reveal__seal-tab">← 撕</span>
                  </>
                )}
                <motion.span className="reveal__seal-shade" style={{ opacity: shadow }} />
              </motion.button>
            )}
          </AnimatePresence>
        </motion.div>

        {peeled && <Confetti level={big ? 2 : silver ? 1 : 0} sp={sp} />}

        {/* 款式：完全撕開後才出現（抽到的那一款，或自己挑一款） */}
        {peeled && gotImgs.length > 0 && (
          <motion.figure className="reveal__got" initial={{ opacity: 0, scale: 0.6, y: -20 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ type: 'spring', stiffness: 260, damping: 16, delay: 0.45 }}>
            <span className="reveal__gotimgs">
              {gotImgs.map((u, k) => (
                <span key={k} className="reveal__gotone" style={{ rotate: `${(k - (gotImgs.length - 1) / 2) * 5}deg` }}>
                  <ZoomImg src={u} alt={got.variantNames?.[k] || '抽到的款式'} caption={got.variantNames?.[k]} gallery={gallery} index={k} />
                  {!single && got.variantNames?.[k] && <small>{got.variantNames[k]}</small>}
                </span>
              ))}
            </span>
            <figcaption>{single ? '你的獎品' : '你的款式'}</figcaption>
          </motion.figure>
        )}
        {peeled && got.variantPending && !!got.choices?.length && onChoose && (
          <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.45 }}>
            <VariantChooser choices={got.choices || []} count={got.chooseCount || 1} distinct={!!got.chooseDistinct} onChoose={async (id) => {
                setGot(await onChoose(id));
                // 從「還沒挑款式」提示回來挑完：提示收起來、換回原本的按鈕
                setAskPick(false);
              }}
              onRefresh={async () => {
                const c = await onRefreshChoices?.();
                if (c) setGot((g) => ({ ...g, choices: c }));
              }}
            />
          </motion.div>
        )}

        {peeled && onMessage && <MessageBox initial={draw.message || ''} onSend={onMessage} onSent={() => {
              setMsgSent(true);
              // 確認提示出現時才按廣播：已經廣播了，提示收起來、換回原本的按鈕
              setLeaving(null);
            }} onTyped={setMsgTyped} />}

        <div className="reveal__actions">
          {peeled && showPick ? (
            <div className="reveal__leave" role="alertdialog" aria-label="還沒挑款式">
              <p>還沒挑款式，離開的話會隨機給，之後不能換</p>
              <div className="reveal__btns">
                <button className="btn btn--primary" autoFocus onClick={() => setAskPick(false)}>
                  回去挑
                </button>
                <button className={`btn btn--ghost ${randomBusy ? 'is-busy' : ''}`} disabled={randomBusy} onClick={pickRandom}>
                  隨機給我
                </button>
              </div>
            </div>
          ) : peeled && leaving ? (
            <div className="reveal__leave" role="alertdialog" aria-label="還沒廣播">
              <p>{msgTyped ? '留言還沒送出，確定不廣播？' : '還沒留言，確定不廣播？'}</p>
              <div className="reveal__btns">
                <button
                  className="btn btn--primary"
                  autoFocus
                  onClick={() => {
                    setLeaving(null);
                    setTimeout(() => document.querySelector<HTMLTextAreaElement>('.reveal__msg textarea')?.focus(), 0);
                  }}
                >
                  回去留言
                </button>
                <button className="btn btn--ghost" onClick={leaving}>
                  不留言，繼續
                </button>
              </div>
            </div>
          ) : peeled ? (
            <motion.div className="reveal__btns" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.35 }}>
              {/* 還有次數：直接回籤箱抽下一張，不捲到中獎牆 */}
              {drawsLeft > 0 && onAgain && (
                <button className="btn btn--primary btn--big" onClick={guard(onAgain)} autoFocus>
                  再抽一張<small>還有 {drawsLeft} 次</small>
                </button>
              )}
              <button className={`btn btn--big ${drawsLeft > 0 && onAgain ? 'btn--ghost' : 'btn--primary'}`} onClick={guard(onClose)} autoFocus={!(drawsLeft > 0 && onAgain)}>
                貼到中獎牆
              </button>
            </motion.div>
          ) : (
            <button className="btn btn--ghost" onClick={() => setPeeled(true)}>
              直接打開
            </button>
          )}
        </div>
      </div>
    </motion.div>
  );
}


/** 抽完留一句話：會出現在活動頁的特效廣播。只有這個時候能留，每張籤一次 */
function MessageBox({ initial, onSend, onSent, onTyped }: { initial: string; onSend: (text: string) => Promise<string>; onSent: () => void; onTyped: (has: boolean) => void }) {
  const [text, setText] = useState('');
  const [sent, setSent] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const lines = wrapMsg(text);
  const over = lines.length > BCAST_MSG_LINES;
  const ok = lines.length > 0 && !over;

  return (
    <motion.form
      className="reveal__msg"
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.3 }}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!ok || busy) return;
        setBusy(true);
        setErr('');
        try {
          setSent(await onSend(normalizeMsg(text)));
          onSent();
        } catch (ex) {
          setErr(ex instanceof Error ? ex.message : '留言失敗');
        } finally {
          setBusy(false);
        }
      }}
    >
      {sent ? (
        <p className="reveal__msg-sent">
          <span aria-hidden="true">📣</span> 已廣播：{wrapMsg(sent).join(' ')}
        </p>
      ) : (
        <>
          <div className="reveal__msg-row">
            {/* 廣播框是固定的格子：留言最多三行，可以自己換行 */}
            <textarea
              value={text}
              rows={2}
              maxLength={120}
              placeholder="留言廣播（選填，最多 3 行）"
              aria-label="留言（會公開顯示在特效廣播，最多三行）"
              onChange={(e) => {
                setText(e.target.value);
                onTyped(!!e.target.value.trim());
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') e.stopPropagation();
                // 已經三行就不能再換行
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && wrapMsg(text + '\nx').length > BCAST_MSG_LINES) e.preventDefault();
              }}
            />
            <button type="submit" className={`btn ${busy ? 'is-busy' : ''}`} disabled={!ok}>
              廣播
            </button>
          </div>
          {/* 廣播預覽：跟右上角廣播框同樣的排版（一行 8 個字、三行） */}
          <div className={`reveal__msg-preview ${over ? 'is-over' : ''}`} aria-label="廣播預覽">
            {[0, 1, 2].map((k) => (
              <BcastLine key={k} text={lines[k] || ''} />
            ))}
            {lines.slice(3).map((l, k) => (
              <BcastLine key={'x' + k} text={l} className="is-extra" />
            ))}
          </div>
          <small className={over ? 'is-over' : ''}>
            {err || (over ? `超過三行了（${lines.length}/${BCAST_MSG_LINES} 行），紅字放不下` : `廣播預覽・只有現在能留言・會公開`)}
          </small>
        </>
      )}
    </motion.form>
  );
}

const CONFETTI_COLORS = ['#c8372d', '#23395b', '#d9a521', '#2f6b4f', '#f6ecd6'];
const SILVER_COLORS = ['#e5e7eb', '#ffffff', '#a9afba', '#23395b', '#cfd3db'];
const BRONZE_COLORS = ['#f0c9a0', '#c98a55', '#9a5b2e', '#fff1e0', '#6b3a1a'];

/** level：0 一般、1 二獎（銀色、多一點）、2 一獎（滿天、兩波） */
function Confetti({ level, sp = false }: { level: 0 | 1 | 2; sp?: boolean }) {
  const big = level === 2;
  const pieces = useMemo(
    () =>
      Array.from({ length: [36, 72, 120][level] }, (_, i) => ({
        id: i,
        x: (Math.random() - 0.5) * [700, 900, 1100][level],
        y: 260 + Math.random() * [280, 350, 420][level],
        r: (Math.random() - 0.5) * 720,
        d: 1.1 + Math.random() * 0.9,
        delay: Math.random() * 0.15 + (big && i % 2 ? 0.45 : 0), // 大獎：分兩波
        c: (level === 1 ? (sp ? BRONZE_COLORS : SILVER_COLORS) : CONFETTI_COLORS)[i % CONFETTI_COLORS.length],
        w: 6 + Math.random() * 8,
      })),
    [level, big, sp],
  );
  return (
    <div className="confetti" aria-hidden="true">
      {pieces.map((p) => (
        <motion.span
          key={p.id}
          className="confetti__bit"
          style={{ backgroundColor: p.c, width: p.w, height: p.w * 0.6 }}
          initial={{ x: 0, y: -40, rotate: 0, opacity: 1 }}
          animate={{ x: p.x, y: p.y, rotate: p.r, opacity: 0 }}
          transition={{ duration: p.d, delay: p.delay, ease: [0.2, 0.6, 0.4, 1] }}
        />
      ))}
    </div>
  );
}
