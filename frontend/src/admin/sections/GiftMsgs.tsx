import { useEffect, useMemo, useRef, useState } from "react";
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
  const server: GiftMsgs = data.giftMsgs || { useDefault: true, lines: [] };
  const { draft, patch, isDirty, reset } = useDraft<GiftMsgs>(
    server,
    "giftMsgs",
    "祝賀訊息",
  );
  const [busy, run] = useBusy();

  // 每句的問題（空白句不算錯，儲存時會略過）
  const errs = draft.lines.map((l) => {
    const c = cleanGiftLine(l);
    return c ? giftLineError(c) : "";
  });
  const filled = draft.lines.map(cleanGiftLine).filter(Boolean);
  const noneLeft = !draft.useDefault && !filled.length;
  const canSave = !errs.some(Boolean) && !noneLeft;
  const save = () =>
    run(() =>
      call(
        "event.setGiftMsgs",
        { useDefault: draft.useDefault, lines: draft.lines },
        "已儲存祝賀訊息",
        "giftMsgs",
      ),
    );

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
    <Panel title="祝賀訊息" desc="拿到加抽的人打開活動頁時，會隨機看到一句。">
      <fieldset className="ro-fieldset" disabled={readOnly}>
        <div className="gift-form">
          <label className="check">
            <input
              type="checkbox"
              checked={draft.useDefault}
              onChange={(e) => patch({ useDefault: e.target.checked })}
            />
            <span>使用預設訊息（{GIFT_DEFAULT_LINES.length} 句）</span>
          </label>
          <details className="gift-defaults">
            <summary>看全部</summary>
            <ol>
              {GIFT_DEFAULT_LINES.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ol>
          </details>

          <h3 className="draws-sub">
            自訂訊息
            <small className="muted">
              （最多 {GIFT_MAX_LINES} 句
              {draft.useDefault ? "，比預設訊息常出現" : ""}）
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
                        placeholder="例如：{{發放人}} 請你再抽 {{加幾抽}} 次"
                        aria-label={`自訂訊息第 ${i + 1} 句`}
                        aria-invalid={!!errs[i]}
                        onFocus={() => setFocus(i)}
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
              不用預設訊息時，至少要有一句自訂訊息。
            </p>
          )}
        </div>
      </fieldset>

      <GiftPreview
        data={data}
        draft={draft}
        focusLine={focus >= 0 ? cleanGiftLine(draft.lines[focus] || "") : ""}
        adminName={adminName}
      />

      <SaveBar
        show={isDirty && !readOnly}
        busy={busy}
        disabled={!canSave}
        onSave={save}
        onDiscard={reset}
        label={canSave ? "儲存祝賀訊息" : "有訊息要修正"}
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
}: {
  data: SectionProps["data"];
  draft: GiftMsgs;
  focusLine: string;
  adminName: string;
}) {
  const [m, setM] = useState<WeatherManifest | null>(null);
  const [fx, setFx] = useState<WeatherEffect | null>(null);
  const [idx, setIdx] = useState(0);
  const [phone, setPhone] = useState(false);
  const [play, setPlay] = useState(0);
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
  // 範例：抽獎人用表上第一個不是自己的人
  const other =
    data.quotaTable?.rows.find((r) => r.name && r.name !== adminName)?.name ||
    "小楓";
  const vars = { by: adminName, me: other, n: 1, left: 2, top };
  const pool = useMemo(() => {
    const custom = draft.lines
      .map(cleanGiftLine)
      .filter((l) => l && !giftLineError(l));
    return [
      ...custom,
      ...(draft.useDefault || !custom.length ? GIFT_DEFAULT_LINES : []),
    ].filter((l) => top || !l.includes("{{最大獎}}"));
  }, [draft, top]);
  // 正在編輯的那句優先；沒有就輪流看全部
  const line =
    focusLine && !giftLineError(focusLine)
      ? focusLine
      : pool[idx % Math.max(1, pool.length)] || "";
  const text = fillGift(line, vars);
  const box = m && fx ? boxOf(m, fx) : undefined;

  return (
    <div className="gift-preview">
      <div className="gift-preview__bar">
        <b className="small">預覽</b>
        <button
          type="button"
          className="btn btn--small btn--ghost"
          disabled={pool.length < 2}
          onClick={() => setIdx((i) => i + 1)}
        >
          換一句
        </button>
        <button
          type="button"
          className="btn btn--small btn--ghost"
          disabled={!m}
          onClick={() =>
            m && setFx(pickEffect(m, text, phone ? PHONE_W : undefined).effect)
          }
        >
          換一個框
        </button>
        <button
          type="button"
          className="btn btn--small btn--ghost"
          aria-pressed={phone}
          onClick={() => {
            setPhone(!phone);
            // 切到手機寬度時，目前的框放不下這句就換一個放得下的（活動頁也會這樣挑）
            if (!phone && m && fx && !boxFits(boxOf(m, fx), text, PHONE_W))
              setFx(pickEffect(m, text, PHONE_W).effect);
          }}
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
        className={`gift-preview__stage ${phone ? "is-phone" : ""}`}
        style={phone ? { width: PHONE_W } : undefined}
      >
        {box ? (
          <NoticeBox box={box} text={text} vw={phone ? PHONE_W : undefined} />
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
