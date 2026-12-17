import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SectionProps } from "../ManagePage";
import { Panel, SaveBar, useDraft } from "../kit";
import { useBusy } from "../../ui/controls";
import {
  Celebration,
  NoticeBox,
  boxFits,
  boxOf,
  fillGift,
  loadWeather,
  pickEffect,
  topLeft,
  type WeatherEffect,
  type WeatherManifest,
} from "../../event/Celebration";
import {
  giftPool,
  GIFT_DEFAULT_LINES,
  GIFT_MAX_LINES,
  GIFT_MAX_SHOWN,
  GIFT_TOKENS,
  type GiftMsgs,
  cleanGiftLine,
  giftLineError,
  giftShownUnits,
} from "../../lib/giftMsg";

const PHONE_W = 390;

/** 加抽祝賀訊息：預設訊息開關＋自訂訊息（可插入變數）＋即時預覽 */
export function GiftPanel({
  data,
  call,
  readOnly,
  adminName,
}: Pick<SectionProps, "data" | "call"> & {
  readOnly: boolean;
  adminName: string;
}) {
  const server: GiftMsgs = data.giftMsgs || { off: [], lines: [] };
  const { draft, setDraft, patch, isDirty, reset } = useDraft<GiftMsgs>(
    server,
    "giftMsgs",
    "加抽訊息",
  );
  const [busy, run] = useBusy();

  // 每句的問題（空白句不算錯，儲存時會略過）
  const errs = draft.lines.map((l) => {
    const c = cleanGiftLine(l);
    return c ? giftLineError(c) : "";
  });
  const filled = draft.lines.map(cleanGiftLine).filter(Boolean);
  const total = GIFT_DEFAULT_LINES.length;
  const enabled = total - draft.off.length;
  const noneLeft = !enabled && !filled.length;
  const toggleDefault = (l: string, on: boolean) =>
    patch({
      off: GIFT_DEFAULT_LINES.filter((x) =>
        x === l ? !on : draft.off.includes(x),
      ),
    });
  // 「全部」勾選框：部分勾選時顯示成半勾
  const allBox = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (allBox.current)
      allBox.current.indeterminate = enabled > 0 && enabled < total;
  }, [enabled, total]);
  // 預覽：正在編輯的自訂訊息，或點了「預覽」的那句預設訊息
  const [peekDefault, setPeekDefault] = useState("");
  const canSave = !errs.some(Boolean) && !noneLeft;
  const save = () =>
    run(async () => {
      const d = await call(
        "event.setGiftMsgs",
        { off: draft.off, lines: draft.lines },
        "已儲存加抽訊息",
        "giftMsgs",
      );
      // 伺服器整理過的內容（去空白句、統一寫法）可能跟原本一樣：直接換成伺服器的版本，儲存列才會收起來
      if (d.giftMsgs) setDraft(d.giftMsgs);
    });

  // 插入變數：插到最後一次編輯的那一句的游標位置
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const [focus, setFocus] = useState(-1);
  const setLine = (i: number, v: string) =>
    patch({ lines: draft.lines.map((x, k) => (k === i ? v : x)) });
  const insert = (tok: string) => {
    const i =
      focus >= 0 && focus < draft.lines.length ? focus : draft.lines.length - 1;
    if (i < 0) return;
    const el = inputs.current[i];
    const cur = draft.lines[i];
    const a = el?.selectionStart ?? cur.length;
    const b = el?.selectionEnd ?? cur.length;
    const t = `{{${tok}}}`;
    setLine(i, cur.slice(0, a) + t + cur.slice(b));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(a + t.length, a + t.length);
    });
  };
  const add = () => {
    patch({ lines: [...draft.lines, ""] });
    setFocus(draft.lines.length);
    requestAnimationFrame(() => inputs.current[draft.lines.length]?.focus());
  };

  return (
    <Panel title="加抽訊息" desc="拿到加抽的人打開活動頁時，會隨機看到一句。">
      <fieldset className="ro-fieldset" disabled={readOnly}>
        <div className="gift-form">
          <label className="check">
            <input
              ref={allBox}
              type="checkbox"
              checked={enabled === total}
              onChange={(e) =>
                patch({ off: e.target.checked ? [] : [...GIFT_DEFAULT_LINES] })
              }
            />
            <span>
              預設訊息（已選 {enabled} / {total} 句）
            </span>
          </label>
          <details className="gift-defaults">
            <summary>逐句選擇</summary>
            <ul>
              {GIFT_DEFAULT_LINES.map((l) => (
                <li key={l} className={draft.off.includes(l) ? "is-off" : ""}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!draft.off.includes(l)}
                      onChange={(e) => toggleDefault(l, e.target.checked)}
                    />
                    <span>{l}</span>
                  </label>
                  <button
                    type="button"
                    className="gift-peek"
                    onClick={() => {
                      setFocus(-1);
                      setPeekDefault(l);
                    }}
                  >
                    預覽
                  </button>
                </li>
              ))}
            </ul>
          </details>

          <h3 className="draws-sub">
            自訂訊息
            <small className="muted">
              （最多 {GIFT_MAX_LINES} 句{enabled ? "，比預設訊息常出現" : ""}）
            </small>
          </h3>
          {draft.lines.length > 0 && (
            <ol className="gift-lines">
              {draft.lines.map((l, i) => {
                const c = cleanGiftLine(l);
                const units = c ? Math.ceil(giftShownUnits(c)) : 0;
                return (
                  <li key={i} className={errs[i] ? "is-bad" : ""}>
                    <div className="gift-line">
                      <input
                        ref={(el) => {
                          inputs.current[i] = el;
                        }}
                        value={l}
                        maxLength={120}
                        placeholder="{{發放人}} 請你再抽 {{加幾抽}} 次"
                        aria-label={`自訂訊息第 ${i + 1} 句`}
                        aria-invalid={!!errs[i]}
                        onFocus={() => {
                          setFocus(i);
                          setPeekDefault("");
                        }}
                        onChange={(e) => setLine(i, e.target.value)}
                      />
                      <span
                        className={`gift-line__count ${units > GIFT_MAX_SHOWN ? "is-over" : ""}`}
                        title="名字最長時的字數"
                      >
                        {units}/{GIFT_MAX_SHOWN}
                      </span>
                      <button
                        type="button"
                        className="btn btn--small btn--ghost"
                        aria-label={`刪除第 ${i + 1} 句`}
                        onClick={() => {
                          patch({
                            lines: draft.lines.filter((_, k) => k !== i),
                          });
                          setFocus(-1);
                        }}
                      >
                        刪除
                      </button>
                    </div>
                    {errs[i] && (
                      <small className="gift-line__err">{errs[i]}</small>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
          {draft.lines.length > 0 && (
            <div className="gift-tokens">
              <span className="small muted">插入：</span>
              {GIFT_TOKENS.map((t) => (
                // 按下時不搶走輸入框的焦點，才知道游標在哪
                <button
                  key={t}
                  type="button"
                  className="bonus-tier"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insert(t)}
                >
                  {t}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className="btn btn--small"
            disabled={draft.lines.length >= GIFT_MAX_LINES}
            onClick={add}
          >
            ＋ 新增一句
          </button>
          {noneLeft && (
            <p className="gift-line__err">
              至少要留一句：勾一句預設訊息，或加一句自訂訊息。
            </p>
          )}
        </div>
      </fieldset>

      <GiftPreview
        data={data}
        draft={draft}
        focusLine={
          focus >= 0 ? cleanGiftLine(draft.lines[focus] || "") : peekDefault
        }
        adminName={adminName}
        onBrowse={() => {
          setFocus(-1);
          setPeekDefault("");
        }}
      />

      <SaveBar
        show={isDirty && !readOnly}
        busy={busy}
        stackKey="giftMsgs"
        disabled={!canSave}
        onSave={save}
        onDiscard={reset}
        label={canSave ? "儲存加抽訊息" : "有訊息要修正"}
      />
    </Panel>
  );
}

/** 預覽：跟活動頁同一套訊息框；可換句、換框、切手機寬度、播完整特效 */
function GiftPreview({
  data,
  draft,
  focusLine,
  adminName,
  onBrowse,
}: {
  data: SectionProps["data"];
  draft: GiftMsgs;
  focusLine: string;
  adminName: string;
  /** 按「換一句」：不再固定顯示正在編輯／點了預覽的那句 */
  onBrowse: () => void;
}) {
  const [m, setM] = useState<WeatherManifest | null>(null);
  const [fx, setFx] = useState<WeatherEffect | null>(null);
  const [idx, setIdx] = useState(0);
  const [phone, setPhone] = useState(false);
  const [play, setPlay] = useState(0);
  // 預覽區的寬度：框的大小照這個寬度算（不是整個視窗），才不會超出預覽區
  const stage = useRef<HTMLDivElement | null>(null);
  const [stageW, setStageW] = useState(0);
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setStageW(Math.max(0, el.clientWidth - 16));
    measure(); // 第一次畫之前先量，避免先用視窗寬度畫出過大的框
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    let alive = true;
    loadWeather()
      .then((w) => {
        if (!alive) return;
        setM(w);
        setFx(pickEffect(w).effect);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const top = topLeft(data.prizes);
  // 範例：發放人是登入的管理員自己；抽獎人從表上其他人輪流換（按「換一句」會換人）
  const others = (data.quotaTable?.rows || [])
    .map((r) => r.name)
    .filter((n) => n && n !== adminName);
  const other = others.length ? others[idx % others.length] : "小楓";
  const vars = { by: adminName, me: other, n: 1, left: 2, top };
  // 跟活動頁同一套挑法（giftPool）：自訂、預設都列出來輪流看
  const pool = useMemo(() => {
    const lines = draft.lines
      .map(cleanGiftLine)
      .filter((l) => l && !giftLineError(l));
    const { custom, def } = giftPool({ off: draft.off, lines }, !!top);
    return [...custom, ...def];
  }, [draft, top]);
  // 正在編輯的那句優先；沒有就輪流看全部
  const line =
    focusLine && !giftLineError(focusLine)
      ? focusLine
      : pool[idx % Math.max(1, pool.length)] || "";
  const text = fillGift(line, vars);
  const box = m && fx ? boxOf(m, fx) : undefined;
  const vw = phone ? PHONE_W : stageW || undefined;
  // 這句放不下目前的框（兩邊裝飾很寬的框）：換一個放得下的，跟活動頁的挑法一樣
  // 挑到的新框也要放得下才換；全部都放不下就不換（避免一直亂跳）
  useEffect(() => {
    if (!m || !fx || !vw || boxFits(boxOf(m, fx), text, vw)) return;
    const next = pickEffect(m, text, vw).effect;
    if (next && next !== fx && boxFits(boxOf(m, next), text, vw)) setFx(next);
  }, [m, fx, text, vw]);

  return (
    <div className="gift-preview">
      <div className="gift-preview__bar">
        <b className="small">預覽</b>
        <button
          type="button"
          className="btn btn--small btn--ghost"
          disabled={pool.length < 2}
          onClick={() => {
            onBrowse();
            setIdx((i) => i + 1);
          }}
        >
          換一句
        </button>
        <button
          type="button"
          className="btn btn--small btn--ghost"
          disabled={!m}
          onClick={() => m && setFx(pickEffect(m, text, vw).effect)}
        >
          換一個框
        </button>
        <button
          type="button"
          className="btn btn--small btn--ghost"
          aria-pressed={phone}
          onClick={() => setPhone(!phone)}
        >
          {phone ? "看電腦寬度" : "看手機寬度"}
        </button>
        <button
          type="button"
          className="btn btn--small"
          disabled={!fx}
          onClick={() => setPlay((k) => k + 1)}
        >
          播放特效
        </button>
      </div>
      <div
        ref={stage}
        className={`gift-preview__stage ${phone ? "is-phone" : ""}`}
        style={phone ? { width: PHONE_W } : undefined}
      >
        {box ? (
          <NoticeBox box={box} text={text} vw={vw} />
        ) : (
          <p className="small muted">{text}</p>
        )}
      </div>
      {!!play && fx && m && (
        <Celebration
          key={play}
          effect={fx}
          box={box}
          text={text}
          onDone={() => setPlay(0)}
        />
      )}
    </div>
  );
}
