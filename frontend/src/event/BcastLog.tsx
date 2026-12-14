import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { Draw, Prize } from "../types";
import { normalizeMsg } from "../lib/bcastText";
import { prizeCover, safeImg, shownPrizeName } from "../lib/format";
import { guildOf, SPACE } from "../space";

/**
 * 廣播紀錄：左下角，預設收起；展開後像遊戲裡的聊天視窗，一行一則。
 * 內容只有抽獎後留下的廣播（不能打字聊天）。
 * 每則用一種喇叭樣式：由這張籤本身算出來（抽籤時間＋名字），每個人看到的都一樣、重新整理也不變，
 * 不用另外存資料庫；跟右上角特效廣播的隨機背景無關。
 */

/** 喇叭樣式：底色、文字色、道具名稱的顏色、前後的小圖示 */
export interface HornStyle {
  key: string;
  label: string;
  bg: string;
  fg: string;
  item: string;
  icon?: string;
}
export const HORNS: HornStyle[] = [
  {
    key: "normal",
    label: "一般喇叭",
    bg: "#5b9df2",
    fg: "#10151f",
    item: "#3a1d7a",
  },
  {
    key: "red",
    label: "紅喇叭",
    bg: "#a8ccf5",
    fg: "#1d3a6e",
    item: "#7a1d5a",
  },
  {
    key: "world",
    label: "世界喇叭",
    bg: "#a3cd5e",
    fg: "#121a08",
    item: "#5a1d8a",
  },
  {
    key: "item",
    label: "道具喇叭",
    bg: "#f6cd57",
    fg: "#231a05",
    item: "#5b1fa0",
  },
  {
    key: "power",
    label: "高效能喇叭",
    bg: "#c99dbb",
    fg: "#4a1636",
    item: "#2d1a7a",
  },
  {
    key: "heart",
    label: "愛心喇叭",
    bg: "#f1eef0",
    fg: "#b4258f",
    item: "#6a1fa8",
    icon: "❤",
  },
  {
    key: "skull",
    label: "骷髏喇叭",
    bg: "#e45450",
    fg: "#130707",
    item: "#1a0538",
    icon: "💀",
  },
  {
    key: "cake",
    label: "蛋糕喇叭",
    bg: "#ec6f97",
    fg: "#2a0d18",
    item: "#3d0f6e",
    icon: "🎂",
  },
  {
    key: "pie",
    label: "派餅喇叭",
    bg: "#fbf684",
    fg: "#2a2408",
    item: "#5b1fa0",
    icon: "🥧",
  },
  {
    key: "hot",
    label: "炎熱喇叭",
    bg: "#2e2a2d",
    fg: "#f28bd9",
    item: "#ffd36b",
  },
];

/** 同一張籤永遠得到同一種（FNV-1a 雜湊），看起來是隨機的 */
export function hornOf(d: { time: string; name: string }): HornStyle {
  let h = 0x811c9dc5;
  const s = `${d.time}|${d.name}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return HORNS[(h >>> 0) % HORNS.length];
}

/** 最多顯示幾則（最新的），太多會讓展開變慢 */
const MAX = 200;

type Item = { d: Draw; no: number; key: string };
/** 點賞別或道具跳出的小圖卡 */
type Peek = {
  title: string;
  pics: { url: string; name: string }[];
  x: number;
  top: number;
  bottom: number;
};

/** 這張籤要顯示的道具：名稱、一抽幾個、點下去看的圖（款式名字跟著圖） */
function itemOf(d: Draw, p: Prize | null) {
  const urls = (
    d.imageUrls?.length ? d.imageUrls : d.imageUrl ? [d.imageUrl] : []
  ).map((u) => safeImg(u));
  const pics = urls
    .map((url, i) => ({ url, name: d.variantNames?.[i] || "" }))
    .filter((x) => x.url);
  // 還沒挑款式不放封面（像是拿到封面那款）；沒有款式圖才用獎項封面
  if (!pics.length && !d.variantPending && p && prizeCover(p))
    pics.push({ url: prizeCover(p), name: "" });
  return { name: shownPrizeName(d, p), count: urls.length, pics };
}

export function BcastLog({
  draws,
  prizes,
}: {
  draws: Draw[];
  prizes: Prize[];
}) {
  const [open, setOpen] = useState(false);
  // draws 新的在前；編號跟中獎牆一樣（最早一張是 No.001）
  const items = useMemo(() => {
    const out: Item[] = [];
    draws.forEach((d, i) => {
      if (d.message && out.length < MAX)
        out.push({ d, no: draws.length - i, key: d.time + d.name });
    });
    return out.reverse(); // 聊天視窗：舊的在上、新的在下
  }, [draws]);
  const prizeOf = (d: Draw) =>
    prizes.find((x) => x.tier === d.tier && x.name === d.prizeName) || null;

  // 收起時有新廣播：按鈕上顯示幾則沒看。
  // 記「看過哪幾則」而不是「看到哪一則」：留言是開籤後才寫的，早抽的人晚留言會插在中間；
  // 管理員刪掉留言時那則也會消失，用位置算都會不準
  const sig = items.map((x) => x.key).join("\n");
  const [seen, setSeen] = useState(() => new Set(items.map((x) => x.key)));
  useEffect(() => {
    if (open) setSeen(new Set(sig.split("\n")));
  }, [open, sig]);
  const fresh = open
    ? 0
    : items.reduce((n, x) => n + (seen.has(x.key) ? 0 : 1), 0);

  // 展開、或有新的一則：在最底下就跟著捲到底；往上翻舊的時候不拉回去，改在下面提示「有新廣播」
  const list = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const [below, setBelow] = useState(false);
  // 只有最後一則換了才算「下面有新的」：晚留言插在中間、刪留言、超過上限擠掉最舊的都不算
  const lastKey = items.length ? items[items.length - 1].key : "";
  const prevLast = useRef(lastKey);
  /** 程式自己捲的（跟著新廣播捲到底）：不要當成使用者在捲而關掉圖卡 */
  const autoScroll = useRef(false);
  useLayoutEffect(() => {
    const el = list.current;
    const newer = prevLast.current !== lastKey;
    prevLast.current = lastKey;
    if (!el) return;
    if (atBottom.current) {
      if (el.scrollTop !== el.scrollHeight - el.clientHeight)
        autoScroll.current = true;
      el.scrollTop = el.scrollHeight;
    } else if (newer) setBelow(true);
  }, [open, sig, lastKey]);

  const [peek, setPeek] = useState<Peek | null>(null);
  // 量圖卡實際高度再決定放上面還是下面，兩邊都放不下就貼著畫面底
  const peekEl = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = peekEl.current;
    if (!el || !peek) return;
    const h = el.offsetHeight;
    const vh = window.innerHeight;
    el.style.top = `${peek.top - 6 - h >= 8 ? peek.top - 6 - h : peek.bottom + 6 + h <= vh - 8 ? peek.bottom + 6 : Math.max(8, vh - 8 - h)}px`;
  }, [peek]);
  useEffect(() => {
    if (!peek) return;
    const close = () => setPeek(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("pointerdown", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [peek]);
  useEffect(() => {
    if (!open) setPeek(null);
  }, [open]);
  const show = (
    e: ReactMouseEvent<HTMLElement>,
    title: string,
    pics: Peek["pics"],
  ) => {
    const r = e.currentTarget.getBoundingClientRect();
    // 估圖卡寬度，靠右的時候往左挪，不要被畫面右緣切掉或擠成兩排
    const w = Math.min(
      pics.length > 1 ? pics.length * 102 + 6 : 174,
      window.innerWidth - 16,
    );
    setPeek({
      title,
      pics,
      x: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)),
      top: r.top,
      bottom: r.bottom,
    });
  };

  // 有收起列時，頁面最底下留出它的高度，頁尾（版本號、連結）不會被蓋住
  const hasBar = items.length > 0;
  useEffect(() => {
    if (!hasBar) return;
    document.body.classList.add("has-blog");
    return () => document.body.classList.remove("has-blog");
  }, [hasBar]);

  if (!items.length) return null;

  const label = SPACE.guildTags.length ? "聯盟廣播" : "公會廣播";
  const last = items[items.length - 1];
  const lastHorn = hornOf(last.d);

  if (!open)
    return (
      <>
        <button
          type="button"
          className="blog-mini"
          onClick={() => {
            atBottom.current = true;
            setBelow(false);
            setOpen(true);
          }}
          aria-expanded="false"
          aria-label={`展開${label}${fresh ? `，${fresh} 則新廣播` : ""}，最新：${last.d.name}：${normalizeMsg(last.d.message || "")}`}
        >
          <span className="blog__tab">{label}</span>
          {/* 最新一則：用它自己的喇叭顏色，有新的進來時閃一下 */}
          <span
            key={last.key}
            className={`blog-mini__last ${fresh ? "is-new" : ""}`}
            style={{ backgroundColor: lastHorn.bg, color: lastHorn.fg }}
          >
            <b>{last.d.name}</b> :{" "}
            {normalizeMsg(last.d.message || "").replace(/\n/g, " ")}
          </span>
          {fresh > 0 && (
            <b className="blog-mini__new">{fresh > 99 ? "99+" : fresh}</b>
          )}
          <span className="blog__btn" aria-hidden="true">
            +
          </span>
        </button>
      </>
    );

  return (
    <section className="blog" aria-label={label}>
      <ol
        ref={list}
        className="blog__list"
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current =
            el.scrollHeight - el.scrollTop - el.clientHeight < 8;
          if (atBottom.current) setBelow(false);
          if (autoScroll.current) autoScroll.current = false;
          else setPeek(null);
        }}
      >
        {items.map(({ d, no, key }) => {
          const h = hornOf(d);
          const p = prizeOf(d);
          const g = guildOf(d.guild);
          const it = itemOf(d, p);
          const cover = p ? prizeCover(p) : "";
          return (
            <li
              key={key}
              className={`blog__row is-${h.key}`}
              style={{
                backgroundColor: h.bg,
                color: h.fg,
                ["--item" as string]: h.item,
              }}
              title={h.label}
            >
              {g && <img className="blog__guild" src={g.icon} alt={g.label} />}
              <b className="blog__name">{d.name}</b>
              <span className="blog__no">No.{String(no).padStart(3, "0")}</span>
              <span className="blog__colon">:</span>
              {h.icon && (
                <span className="blog__icon" aria-hidden="true">
                  {h.icon}
                </span>
              )}
              {/* 賞別：看這個賞的封面；道具：看抽到的那幾款 */}
              {cover ? (
                <button
                  type="button"
                  className="blog__item"
                  aria-haspopup="dialog"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) =>
                    show(e, `${d.tier}　${p?.name || d.prizeName}`, [
                      { url: cover, name: "" },
                    ])
                  }
                >
                  [{d.tier}]
                </button>
              ) : (
                <span className="blog__item">[{d.tier}]</span>
              )}{" "}
              {it.pics.length ? (
                <button
                  type="button"
                  className="blog__item"
                  aria-haspopup="dialog"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) =>
                    show(
                      e,
                      `${it.name}${it.count > 1 ? ` ×${it.count}` : ""}`,
                      it.pics,
                    )
                  }
                >
                  [{it.name}
                  {it.count > 1 && (
                    <span className="blog__count"> ×{it.count}</span>
                  )}
                  ]
                </button>
              ) : (
                <span className="blog__item">
                  [{it.name}
                  {it.count > 1 && (
                    <span className="blog__count"> ×{it.count}</span>
                  )}
                  ]
                </span>
              )}{" "}
              <span className="blog__msg">
                {normalizeMsg(d.message || "").replace(/\n/g, " ")}
              </span>
              {h.icon && (
                <span className="blog__icon" aria-hidden="true">
                  {h.icon}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {below && (
        <button
          type="button"
          className="blog__jump"
          onClick={() => {
            const el = list.current;
            if (el) el.scrollTop = el.scrollHeight;
            atBottom.current = true;
            setBelow(false);
          }}
        >
          ▼ 有新廣播
        </button>
      )}
      <div className="blog__bar">
        <span className="blog__tab">{label}</span>
        <span className="blog__note">抽獎後可以留言廣播</span>
        <button
          type="button"
          className="blog__btn"
          onClick={() => setOpen(false)}
          aria-label="收起廣播紀錄"
          title="收起"
        >
          <span aria-hidden="true">–</span>
        </button>
      </div>
      {peek && (
        <div
          ref={peekEl}
          className={`blog-peek ${peek.pics.length > 1 ? "is-many" : ""}`}
          style={{ left: peek.x }}
          onPointerDown={(e) => e.stopPropagation()}
          role="dialog"
          aria-label={peek.title}
        >
          <div className="blog-peek__title">{peek.title}</div>
          <div className="blog-peek__pics">
            {peek.pics.map((x, i) => (
              <figure key={i}>
                <img src={x.url} alt={x.name || peek.title} loading="lazy" />
                {x.name && <figcaption>{x.name}</figcaption>}
              </figure>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
