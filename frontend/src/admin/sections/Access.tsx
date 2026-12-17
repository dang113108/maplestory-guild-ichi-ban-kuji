import { useEffect, useRef, useState } from "react";
import type { SectionProps } from "../ManagePage";
import type { BonusRound, Role } from "../../types";
import { Field, Panel, SaveBar, useDraft } from "../kit";
import { RolePicker } from "../RolePicker";
import { AsyncButton, StatusStamp, useBusy } from "../../ui/controls";
import { MemberPicker } from "../../ui/MemberPicker";
import { GiftPanel } from "./GiftMsgs";
import { useUI } from "../../ui/AppUI";
import { fmtTime, fromLocalInput, toLocalInput } from "../../lib/format";

/** 開放與資格：測試模式、活動時間、可參加的身分組。readOnly：沒有「開放與資格」權限時唯讀 */
export function AccessSection({
  data,
  call,
  readOnly = false,
}: SectionProps & { readOnly?: boolean }) {
  const { ask } = useUI();
  const ev = data.event;
  const closing = !ev.closed;
  // 改成依時間開放後會怎樣（看現在在活動時間的哪一段）
  const now = Date.now();
  const start = new Date(ev.startAt).getTime();
  const end = new Date(ev.endAt).getTime();
  const phase = now < start ? "before" : now < end ? "during" : "after";
  const openText = {
    before: `改成依時間開放後，${fmtTime(ev.startAt)} 自動開始。`,
    during: "現在在活動時間內，改成依時間開放後會立刻開抽。",
    after: "活動時間已過，改成依時間開放也不能抽，要先延後結束時間。",
  }[phase];
  // 立即開放：手動關閉中、或還沒到開始時間（結束時間已過就不行）
  const canOpenNow = phase !== "after" && (ev.closed || phase === "before");
  const openNow = async () => {
    const before = Date.now() < new Date(ev.startAt).getTime();
    const msg =
      (ev.testMode ? "測試中，結束測試後才生效。\n" : "") +
      (before
        ? `立即開放後所有人馬上可以抽。\n開始時間會從 ${fmtTime(ev.startAt)} 改成現在。\n此變更會公開在活動頁紀錄。確定？`
        : "解除手動關閉，所有人馬上可以抽（開始時間不變）。\n此變更會公開在活動頁紀錄。確定？");
    const ok = await ask(msg, [
      { label: "立即開放", value: true, tone: "primary" },
    ]);
    if (ok) await call("event.openNow", {}, "已開放");
  };

  // 測試模式：還沒有人抽過才能開；結束時預設清掉測試抽的籤
  const testN = data.draws.length;
  const afterTest = ev.closed
    ? "結束後維持關閉。"
    : {
        before: `結束後 ${fmtTime(ev.startAt)} 開始。`,
        during: "結束後立刻開放。",
        after: "活動已結束。",
      }[phase];
  const startTest = async () => {
    const ok = await ask(
      "開啟後只有管理員能進、能抽，時間到也不會開放。確定？",
      [{ label: "開啟測試模式", value: true, tone: "primary" }],
    );
    if (ok) await call("event.setTestMode", { on: true }, "已開啟測試模式");
  };
  const endTest = async () => {
    const how = await ask(
      testN
        ? `測試抽了 ${testN} 張，要清掉還是保留？\n${afterTest}`
        : `結束測試？\n${afterTest}`,
      testN
        ? [
            { label: "清掉並結束", value: "clear", tone: "primary" },
            { label: "保留並結束", value: "keep" },
          ]
        : [{ label: "結束測試", value: "clear", tone: "primary" }],
    );
    if (how)
      await call(
        "event.setTestMode",
        { on: false, clear: how === "clear" },
        "已結束測試",
      );
  };

  return (
    <>
      <fieldset className="ro-fieldset" disabled={readOnly}>
        <Panel
          title="測試模式"
          desc="只有管理員能進、能抽，其他人看到「尚未開始」。"
        >
          {ev.testMode ? (
            <div className="closed-alert test-alert" role="alert">
              <b>測試中</b>
              <span>
                已抽 {testN} 張。{afterTest}
              </span>
            </div>
          ) : null}
          <div className="toggle-card">
            <span className="toggle-card__text">
              {ev.testMode
                ? "時間到也不會開放。"
                : testN
                  ? "已有人抽過，不能開。"
                  : phase === "after"
                    ? "活動已結束。"
                    : "結束時可清掉測試籤。"}
            </span>
            <span className="toggle-card__actions">
              {ev.testMode ? (
                <AsyncButton tone="primary" onClick={endTest}>
                  結束測試
                </AsyncButton>
              ) : (
                <AsyncButton
                  disabled={!!testN || phase === "after"}
                  onClick={startTest}
                >
                  開啟測試模式
                </AsyncButton>
              )}
            </span>
          </div>
        </Panel>
        <Panel
          title="活動開關"
          desc={ev.testMode ? "結束測試後才生效。" : "關閉後可查看、不能抽。"}
        >
          {ev.closed && (
            <div className="closed-alert" role="alert">
              <b>手動關閉中：時間到了也不會自動開放</b>
              <span>{openText}</span>
            </div>
          )}
          <div className="toggle-card">
            <div>
              <StatusStamp status={ev.status} />
              <span className="toggle-card__text">
                {ev.closed
                  ? "手動關閉中"
                  : `依活動時間開放：${fmtTime(ev.startAt)} ～ ${fmtTime(ev.endAt)}`}
              </span>
            </div>
            <span className="toggle-card__actions">
              {canOpenNow && (
                <AsyncButton tone="primary" onClick={openNow}>
                  立即開放
                </AsyncButton>
              )}
              <AsyncButton
                tone={closing ? "danger" : canOpenNow ? undefined : "primary"}
                onClick={async () => {
                  const ok = await ask(
                    closing
                      ? "關閉後只能看結果、不能抽獎，時間到了也不會自動開放。確定關閉？"
                      : `${openText}確定？`,
                    [
                      {
                        label: closing ? "關閉活動" : "依時間開放",
                        value: true,
                        tone: closing ? "danger" : "primary",
                      },
                    ],
                  );
                  if (ok)
                    await call(
                      "event.setClosed",
                      { closed: closing },
                      closing
                        ? "已關閉活動"
                        : phase === "during"
                          ? "已開放"
                          : "已改成依時間開放",
                    );
                }}
              >
                {closing ? "手動關閉活動" : "改成依時間開放"}
              </AsyncButton>
            </span>
          </div>
        </Panel>
        <RolesPanel {...{ data, call }} />
      </fieldset>
    </>
  );
}

/** 抽數：基本抽數、全體加抽、抽數總覽、個人加抽。readOnly 時抽數總覽仍可搜尋、篩選、換頁 */
export function QuotaSection({
  data,
  call,
  me,
  readOnly = false,
}: SectionProps & { readOnly?: boolean }) {
  return <DrawsPanel {...{ data, call, readOnly }} adminName={me.user.name} />;
}

const sign = (k: number) => (k > 0 ? `+${k}` : String(k));

/** 抽數總覽上還沒套用的個人加抽：discordId → { from：改的時候原本的值, v：輸入框的字 } */
type QuotaEdits = Record<string, { from: number; v: string }>;
const editOk = (v: string) => {
  const n = Number(v);
  return v.trim() !== "" && Number.isInteger(n) && n >= -100 && n <= 100;
};

/** 個人加抽：−／數字／+ 只改畫面上的值，改完全部再按下方「套用」一次送出 */
function PersonalCell({
  name,
  value,
  edit,
  total,
  onChange,
}: {
  name: string;
  /** 伺服器上目前的個人加抽 */
  value: number;
  /** 改過的字（沒改過是 undefined） */
  edit: string | undefined;
  /** 照現在輸入的值算出來的總抽數 */
  total: number;
  onChange: (v: string | undefined) => void;
}) {
  const v = edit ?? String(value);
  const n = Number(v);
  const valid = editOk(v);
  const dirty = edit !== undefined;
  const step = (k: number) => {
    const next = (valid ? n : value) + k;
    onChange(next === value ? undefined : String(next));
  };
  return (
    <span className="draws-actions">
      {/* 改了數字才出現：回到原本的值（Esc 也可以），焦點回到輸入框 */}
      <span
        className={`quota-undo ${dirty ? "" : "is-idle"}`}
        aria-hidden={!dirty}
      >
        <button
          type="button"
          className="btn btn--small btn--ghost"
          disabled={!dirty}
          aria-label={`${name} 還原`}
          onClick={(e) => {
            onChange(undefined);
            e.currentTarget
              .closest(".draws-actions")
              ?.querySelector<HTMLInputElement>(".quota-input")
              ?.focus();
          }}
        >
          還原
        </button>
      </span>
      <button
        type="button"
        className="btn btn--small"
        disabled={total <= 0 || (valid && n <= -100)}
        onClick={() => step(-1)}
        aria-label={`${name} 少一抽`}
      >
        −
      </button>
      <input
        className={`quota-input ${dirty ? "is-dirty" : ""} ${valid ? "" : "is-bad"}`}
        type="number"
        min={-100}
        max={100}
        value={v}
        aria-label={`${name} 個人加抽`}
        aria-invalid={!valid}
        onChange={(e) =>
          onChange(
            e.target.value === String(value) ? undefined : e.target.value,
          )
        }
        onFocus={(e) => e.target.select()}
        onKeyDown={(e) => {
          if (e.key === "Escape") onChange(undefined);
        }}
      />
      <button
        type="button"
        className="btn btn--small"
        disabled={valid && n >= 100}
        onClick={() => step(1)}
        aria-label={`${name} 多一抽`}
      >
        +
      </button>
    </span>
  );
}

type QuotaFilter = "all" | "left" | "done" | "skipped";
/** 總覽表一頁幾人（不用捲軸，超過換頁） */
const PAGE = 10;
const FILTERS: [QuotaFilter, string][] = [
  ["all", "全部"],
  ["left", "還有剩"],
  ["done", "用完"],
  ["skipped", "被排除過"],
];

/** 抽數總覽：每人基本抽數／全體加抽／個人加抽／總抽數／已抽／剩餘 */
function QuotaTable({
  data,
  edits,
  moved,
  setEdit,
  readOnly,
}: {
  data: SectionProps["data"];
  edits: QuotaEdits;
  /** 改到一半時被別人改掉的：discordId → 新的值 */
  moved: Record<string, number>;
  setEdit: (id: string, from: number, v: string | undefined) => void;
  readOnly: boolean;
}) {
  const t = data.quotaTable;
  const [q, setQ] = useState("");
  const [f, setF] = useState<QuotaFilter>("all");
  const [page, setPage] = useState(0);
  if (!t) return null;
  const rounds = data.bonusRounds || [];
  const roundText = (id: string) => {
    const r = rounds.find((x) => x.id === id);
    return r
      ? `${fmtTime(r.at)} ${sign(r.n)}（排除 ${r.tiers.join("、")}）`
      : "";
  };
  const rows = t.rows
    .filter(
      (r) =>
        !q ||
        r.name.toLowerCase().includes(q.toLowerCase()) ||
        r.discordId.includes(q),
    )
    .filter((r) =>
      f === "left"
        ? r.quota > r.used
        : f === "done"
          ? r.used > 0 && r.quota <= r.used
          : f === "skipped"
            ? r.skipped.length > 0
            : true,
    )
    .sort((a, b) => b.used - a.used || a.name.localeCompare(b.name));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const cur = Math.min(page, pages - 1);
  const shown = rows.slice(cur * PAGE, cur * PAGE + PAGE);
  return (
    <>
      <div className="quota-tools">
        <input
          type="search"
          placeholder="搜尋名字"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(0);
          }}
        />
        {FILTERS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            className="bonus-tier"
            aria-pressed={f === k}
            onClick={() => {
              setF(k);
              setPage(0);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="quota-table-wrap">
        <table className="quota-table">
          {/* 欄寬固定：換頁、改數字時欄位不會忽寬忽窄 */}
          <colgroup>
            <col />
            <col style={{ width: 84 }} />
            <col style={{ width: 140 }} />
            <col style={{ width: 248 }} />
            <col style={{ width: 96 }} />
            <col style={{ width: 64 }} />
            <col style={{ width: 84 }} />
          </colgroup>
          <thead>
            <tr>
              <th>名字</th>
              <th>基本抽數</th>
              <th>全體加抽</th>
              <th>個人加抽</th>
              <th>總抽數</th>
              <th>已抽</th>
              <th>剩餘</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const e = edits[r.discordId];
              const changed = !!e && editOk(e.v) && Number(e.v) !== r.personal;
              // 改了之後的總抽數（基本＋全體加抽不變，只換個人加抽）
              const after = Math.max(
                0,
                r.quota -
                  r.personal +
                  (e && editOk(e.v) ? Number(e.v) : r.personal),
              );
              const left = (q: number) => Math.max(0, q - r.used);
              return (
                <tr
                  key={r.discordId}
                  className={`${r.quota <= r.used && !changed ? "is-done" : ""} ${e ? "is-edited" : ""}`}
                >
                  <td>
                    {r.name || r.discordId}
                    {r.discordId in moved && (
                      <small className="quota-moved">
                        剛被改成 {sign(moved[r.discordId])}
                      </small>
                    )}
                  </td>
                  <td>{r.base}</td>
                  <td title={r.skipped.map(roundText).join("\n")}>
                    {r.bonus ? sign(r.bonus) : "—"}
                    {r.skipped.length > 0 && (
                      <small className="muted">
                        （排除 {r.skipped.length} 輪）
                      </small>
                    )}
                  </td>
                  <td>
                    <fieldset className="ro-fieldset" disabled={readOnly}>
                      <PersonalCell
                        name={r.name || r.discordId}
                        value={r.personal}
                        edit={e?.v}
                        total={after}
                        onChange={(v) => setEdit(r.discordId, r.personal, v)}
                      />
                    </fieldset>
                  </td>
                  <td>
                    {changed ? (
                      <span
                        className="quota-change"
                        title={`原本 ${r.quota} 抽`}
                      >
                        {r.quota} → <b>{after}</b>
                      </span>
                    ) : (
                      <b>{r.quota}</b>
                    )}
                  </td>
                  <td>{r.used}</td>
                  <td>
                    {changed && left(after) !== left(r.quota) ? (
                      <span className="quota-change">
                        {left(r.quota)} → <b>{left(after)}</b>
                      </span>
                    ) : (
                      left(r.quota)
                    )}
                  </td>
                </tr>
              );
            })}
            {/* 最後一頁補空列，高度固定、換頁按鈕不跳 */}
            {pages > 1 &&
              Array.from({ length: PAGE - shown.length }, (_, i) => (
                <tr key={`pad${i}`} className="is-pad" aria-hidden>
                  <td colSpan={7}>&nbsp;</td>
                </tr>
              ))}
          </tbody>
        </table>
        {!rows.length && <p className="muted small">沒有符合的人。</p>}
      </div>
      {pages > 1 && (
        <div className="quota-pager small">
          <button
            type="button"
            className="btn btn--small"
            disabled={cur === 0}
            onClick={() => setPage(cur - 1)}
          >
            上一頁
          </button>
          <span>
            {cur + 1} / {pages}（共 {rows.length} 人）
          </span>
          <button
            type="button"
            className="btn btn--small"
            disabled={cur >= pages - 1}
            onClick={() => setPage(cur + 1)}
          >
            下一頁
          </button>
        </div>
      )}
    </>
  );
}

/** 抽數：總覽＋基本抽數＋預約全體加抽＋個人加抽。都會寫進公開紀錄 */
function DrawsPanel({
  data,
  call,
  readOnly,
  adminName,
}: Pick<SectionProps, "data" | "call"> & {
  readOnly: boolean;
  adminName: string;
}) {
  const { ask } = useUI();
  const ev = data.event;
  const base = ev.drawsPerUser ?? 1;
  const [n, setN] = useState(String(base));
  const [who, setWho] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [extra, setExtra] = useState("1");
  const [busy, run] = useBusy();
  const table = data.quotaTable;
  const known = table?.rows || [];
  const users = data.users || [];
  const pending = (data.bonusRounds || []).filter(
    (r) => !r.revokedAt && Date.parse(r.at) > Date.now(),
  );

  // 抽數總覽上的個人加抽：改完全部再一次套用；換頁、篩選都保留
  const { markDirty, clearDirty, dirtyKeys } = useUI();
  const [edits, setEdits] = useState<QuotaEdits>({});
  const setEdit = (id: string, from: number, v: string | undefined) =>
    setEdits((m) => {
      const next = { ...m };
      if (v === undefined) delete next[id];
      else next[id] = { from: m[id]?.from ?? from, v };
      return next;
    });
  const editIds = Object.keys(edits);
  const badEdit = editIds.some((id) => !editOk(edits[id].v));
  const realEdits = editIds.filter(
    (id) => editOk(edits[id].v) && Number(edits[id].v) !== edits[id].from,
  );
  const quotaDirty = editIds.length > 0;
  useEffect(() => {
    if (quotaDirty) markDirty("quota", "抽數調整");
    else clearDirty("quota");
  }, [quotaDirty, markDirty, clearDirty]);
  // 別的地方確認「捨棄變更」：改到一半的也丟掉
  const quotaMarked = useRef(false);
  const quotaListed = dirtyKeys.includes("quota");
  useEffect(() => {
    if (quotaListed) quotaMarked.current = true;
    else if (quotaMarked.current) {
      quotaMarked.current = false;
      setEdits({});
    }
  }, [quotaListed]);
  const [applying, runApply] = useBusy();
  const applyEdits = () =>
    runApply(async () => {
      const rows = realEdits.map((id) => {
        const r = known.find((x) => x.discordId === id);
        const from = edits[id].from;
        const n = Number(edits[id].v);
        const total = r ? Math.max(0, r.quota - r.personal + n) : n;
        return { id, name: r?.name || id, from, n, total };
      });
      if (!rows.length) {
        setEdits({});
        return;
      }
      const lines = rows
        .slice(0, 12)
        .map(
          (x) =>
            `・${x.name}：${sign(x.from)} → ${sign(x.n)}（共 ${x.total} 抽）`,
        );
      if (rows.length > 12) lines.push(`…還有 ${rows.length - 12} 人`);
      const ok = await ask(
        `套用 ${rows.length} 人的個人加抽？\n${lines.join("\n")}\n此變更會公開在活動頁紀錄。`,
        [{ label: "套用", value: true, tone: "primary" }],
      );
      if (!ok) return;
      try {
        await call(
          "draws.grantMany",
          {
            items: rows.map((x) => ({
              discordId: x.id,
              from: x.from,
              n: x.n,
              name: x.name,
            })),
          },
          `已套用 ${rows.length} 人的加抽`,
          "quotaApply",
        );
      } catch (e) {
        // 有人剛被別人改過：重抓一次資料，改過的列會標出來、原本的值換成新的，確認後再按一次套用
        if ((e as { code?: string })?.code === "CONFLICT")
          await call("event.adminData", {}, undefined, "quotaReload").catch(
            () => {},
          );
        throw e;
      }
      // 送出的都清掉（沒送出的：值沒變的列）
      setEdits((m) => {
        const next = { ...m };
        for (const x of rows) delete next[x.id];
        return next;
      });
    });

  // 資料更新了（別人改過、下方表單加抽、套用失敗後重抓）：改到一半的以新值為基準；
  // 新值剛好等於要改的值就不用改了，不然標出「剛被改成 X」
  const [moved, setMoved] = useState<Record<string, number>>({});
  useEffect(() => {
    setEdits((m) => {
      let diff = false;
      const next = { ...m };
      const mv: Record<string, number> = {};
      for (const id of Object.keys(m)) {
        const r = known.find((x) => x.discordId === id);
        const cur = r?.personal ?? 0;
        if (cur === m[id].from) continue;
        diff = true;
        if (Number(m[id].v) === cur) delete next[id];
        else {
          next[id] = { ...m[id], from: cur };
          mv[id] = cur;
        }
      }
      if (diff) setMoved((o) => ({ ...o, ...mv }));
      return diff ? next : m;
    });
  }, [known]);
  // 標記只留在還在改的列上
  useEffect(() => {
    setMoved((o) => {
      const keep = Object.fromEntries(
        Object.entries(o).filter(([id]) => id in edits),
      );
      return Object.keys(keep).length === Object.keys(o).length ? o : keep;
    });
  }, [edits]);

  const saveBase = async () => {
    const v = Number(n);
    if (v === base) return;
    const ok = await ask(
      `每人基本抽數改成 ${v} 抽？\n此變更會公開在活動頁紀錄。`,
      [{ label: "確定", value: true, tone: "primary" }],
    );
    if (ok)
      await call("event.setDrawsPerUser", { n: v }, "已更新抽數", "drawsBase");
  };
  const grant = async (discordId: string, name: string, v: number) => {
    const row = known.find((x) => x.discordId === discordId);
    const before = row?.personal ?? 0;
    const total = row ? row.quota - before + v : (table?.fresh ?? base) + v;
    const msg =
      v === 0
        ? `取消「${name}」的個人加抽？`
        : `「${name}」個人加抽 ${before ? `${sign(before)} → ` : ""}${sign(v)}（共 ${Math.max(0, total)} 抽）？`;
    const ok = await ask(`${msg}\n此變更會公開在活動頁紀錄。`, [
      { label: "確定", value: true, tone: "primary" },
    ]);
    if (ok)
      await call(
        "draws.grant",
        { discordId, n: v, name },
        "已更新加抽",
        "grantForm",
      );
    return !!ok;
  };

  return (
    <>
      <fieldset className="ro-fieldset" disabled={readOnly}>
        <Panel
          title="基本抽數"
          desc="每個人都有的抽數，變更會公開在活動頁紀錄。"
        >
          <div className="draws-base">
            <span>每人</span>
            <input
              type="number"
              min={0}
              max={100}
              value={n}
              onChange={(e) => setN(e.target.value)}
              aria-label="每人基本抽數"
            />
            <span>抽</span>
            <AsyncButton
              tone="primary"
              disabled={String(base) === n || n === ""}
              onClick={saveBase}
            >
              儲存
            </AsyncButton>
          </div>
        </Panel>

        <BonusPanel {...{ data, call }} />
      </fieldset>

      <GiftPanel {...{ data, call, readOnly, adminName }} />

      <Panel title="抽數總覽" desc="個人加抽可以改好幾個人，最後再一起套用。">
        {table && (
          <div className="quota-summary">
            <b>還沒抽過的人：每人 {table.fresh} 抽</b>
            {pending.map((r) => (
              <span key={r.id} className="small">
                {fmtTime(r.at)} 起 {sign(r.n)}
                {r.tiers.length ? `（排除 ${r.tiers.join("、")}）` : ""}
              </span>
            ))}
          </div>
        )}
        <QuotaTable
          data={data}
          edits={edits}
          moved={moved}
          setEdit={setEdit}
          readOnly={readOnly || applying}
        />
        <SaveBar
          show={quotaDirty && !readOnly}
          busy={applying}
          stackKey="quota"
          disabled={badEdit}
          label={
            badEdit
              ? "有數字要修正（-100～100）"
              : `套用 ${realEdits.length} 人的加抽`
          }
          onSave={applyEdits}
          onDiscard={() => setEdits({})}
        />

        <fieldset className="ro-fieldset" disabled={readOnly}>
          <h3 className="draws-sub">個人加抽（加在現有值上）</h3>
          <form
            className="add-row"
            onSubmit={(e) => {
              e.preventDefault();
              const v = Number(extra);
              if (!who || !v) return;
              const name =
                users.find((u) => u.discordId === who)?.name ||
                known.find((x) => x.discordId === who)?.name ||
                who;
              const cur = known.find((x) => x.discordId === who)?.personal ?? 0;
              run(async () => {
                if (await grant(who, name, cur + v)) {
                  setWho("");
                  setResetKey((k) => k + 1);
                  setExtra("1");
                }
              });
            }}
          >
            <Field label="成員">
              <MemberPicker key={resetKey} users={users} onChange={setWho} />
            </Field>
            <Field label="加幾抽">
              <input
                type="number"
                min={-100}
                max={100}
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
              />
            </Field>
            <button
              type="submit"
              className={`btn btn--primary ${busy ? "is-busy" : ""}`}
              disabled={busy || !who || !Number(extra)}
            >
              加抽
            </button>
          </form>
        </fieldset>
      </Panel>
    </>
  );
}

const WHEN: [string, string][] = [
  ["0", "現在"],
  ["5", "5 分鐘後"],
  ["30", "30 分鐘後"],
  ["60", "1 小時後"],
  ["at", "指定時間"],
];

/** 全體加抽（預約）：生效時間起每人 +N，生效前抽中指定賞的人不加 */
function BonusPanel({ data, call }: Pick<SectionProps, "data" | "call">) {
  const { ask } = useUI();
  const prizes = data.prizes;
  const rounds = data.bonusRounds || [];
  const [n, setN] = useState("1");
  // 預設沿用上一輪排除的獎項
  const [picked, setPick] = useState<string[]>(
    () => [...rounds].reverse().find((r) => !r.revokedAt)?.prizeIds || [],
  );
  const pick = picked.filter((id) => prizes.some((p) => p.id === id));
  const [when, setWhen] = useState("5");
  const [at, setAt] = useState("");
  const [announce, setAnnounce] = useState(true);
  const [open, setOpen] = useState("");
  const [all, setAll] = useState(false);
  const [busy, run] = useBusy();
  const v = Number(n);
  const valid =
    Number.isInteger(v) && v >= 1 && v <= 100 && (when !== "at" || !!at);
  const testMode = !!data.event.testMode;

  /** 這一輪排除的人：生效時間（還沒到就用現在）前抽中指定獎項 */
  const excludedBy = (ids: string[], until: number) => {
    const m = new Map<string, string>();
    for (const d of [...data.draws].reverse())
      if (
        d.discordId &&
        d.prizeId &&
        ids.includes(d.prizeId) &&
        Date.parse(d.time) < until
      )
        m.set(d.discordId, d.name);
    return [...m.values()];
  };
  const names = pick.length ? excludedBy(pick, Infinity) : [];
  const tiers = [
    ...new Set(prizes.filter((p) => pick.includes(p.id)).map((p) => p.tier)),
  ];
  const toggle = (id: string) =>
    setPick(pick.includes(id) ? pick.filter((x) => x !== id) : [...pick, id]);
  const dupTier = (t: string) => prizes.filter((p) => p.tier === t).length > 1;
  const live = rounds.filter((r) => !r.revokedAt);

  const grant = () =>
    run(async () => {
      const whenText =
        when === "at"
          ? fmtTime(fromLocalInput(at)) + " 起"
          : when === "0"
            ? "現在生效"
            : `${WHEN.find((x) => x[0] === when)?.[1]}生效`;
      const soon = when === "0";
      const now = live.length
        ? `\n\n目前已有：\n${live.map((r) => `・${fmtTime(r.at)} ${sign(r.n)}${r.tiers.length ? `（排除 ${r.tiers.join("、")}）` : ""}`).join("\n")}`
        : "";
      const msg = `全體加抽 ${sign(v)}，${whenText}${tiers.length ? `\n${soon ? "已" : "生效前"}抽中 ${tiers.join("、")} 的人不加` : ""}${announce && !soon ? "\n生效前在活動頁預告" : ""}${now}`;
      const ok = await ask(msg, [
        { label: soon ? "發放" : "預約", value: true, tone: "primary" },
      ]);
      if (ok)
        await call(
          "draws.bonus",
          {
            n: v,
            prizeIds: pick,
            announce: announce && !soon,
            ...(when === "at"
              ? { at: fromLocalInput(at) }
              : { delayMin: Number(when) }),
          },
          soon ? "已發放加抽" : "已預約加抽",
          "bonus",
        );
    });
  const revoke = async (r: BonusRound) => {
    const isLive = Date.parse(r.at) <= Date.now();
    const ok = await ask(
      `${isLive ? "撤回" : "取消預約"}「${sign(r.n)}${r.tiers.length ? `・排除 ${r.tiers.join("、")}` : ""}」？${isLive ? "\n已經抽到的獎不會收回。" : ""}`,
      [{ label: isLive ? "撤回" : "取消預約", value: true, tone: "danger" }],
    );
    if (ok)
      await call(
        "draws.bonusRevoke",
        { roundId: r.id },
        isLive ? "已撤回" : "已取消預約",
        "bonus",
      );
  };

  return (
    <Panel
      title="全體加抽"
      desc="時間到每人多 N 抽，可排除之前抽中指定賞的人。"
    >
      {testMode && <p className="muted small">測試模式中不能預約。</p>}
      <div className="bonus-grid">
        <div className="bonus-form">
          <div className="bonus-row">
            <span className="bonus-label">加幾抽</span>
            <input
              type="number"
              min={1}
              max={100}
              value={n}
              onChange={(e) => setN(e.target.value)}
              aria-label="加幾抽"
            />
          </div>
          <div className="bonus-row">
            <span className="bonus-label">排除</span>
            <div className="bonus-opts">
              {prizes.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="bonus-tier"
                  aria-pressed={pick.includes(p.id)}
                  title={p.name}
                  onClick={() => toggle(p.id)}
                >
                  {p.tier}
                  {dupTier(p.tier) && ` ${p.name}`}
                </button>
              ))}
              <span className="muted small">
                {when === "0" ? "已抽中的人不加" : "生效前抽中的人不加"}
              </span>
            </div>
          </div>
          <div className="bonus-row">
            <span className="bonus-label">生效</span>
            <div className="bonus-opts">
              {WHEN.map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  className="bonus-tier"
                  aria-pressed={when === k}
                  onClick={() => {
                    setWhen(k);
                    // 指定時間：預設 5 分鐘後
                    if (k === "at" && !at)
                      setAt(
                        toLocalInput(
                          new Date(Date.now() + 5 * 60_000).toISOString(),
                        ),
                      );
                  }}
                >
                  {label}
                </button>
              ))}
              {when === "at" && (
                <input
                  type="datetime-local"
                  value={at}
                  onChange={(e) => setAt(e.target.value)}
                />
              )}
            </div>
          </div>
          {when !== "0" && (
            <div className="bonus-row">
              <span className="bonus-label" />
              <label className="check">
                <input
                  type="checkbox"
                  checked={announce}
                  onChange={(e) => setAnnounce(e.target.checked)}
                />
                <span>生效前在活動頁預告</span>
              </label>
            </div>
          )}
          <p className="bonus-preview small">
            {pick.length
              ? names.length
                ? `目前會排除 ${names.length} 人：${names.join("、")}`
                : "目前沒人抽中這些賞"
              : "所有人都加"}
          </p>
          <AsyncButton
            tone="primary"
            disabled={!valid || busy || testMode}
            onClick={grant}
          >
            {when === "0" ? "發放" : "預約"}
          </AsyncButton>
        </div>

        <div className="bonus-side">
          <h3 className="draws-sub">已排的加抽</h3>
          {rounds.length === 0 && <p className="muted small">還沒有。</p>}
          {rounds.length > 0 && (
            <ul className="role-list bonus-list">
              {[...rounds]
                .reverse()
                .slice(0, all ? undefined : 10)
                .map((r) => {
                  const isLive = Date.parse(r.at) <= Date.now();
                  const ex = r.tiers.length
                    ? excludedBy(r.prizeIds, Date.parse(r.at))
                    : [];
                  return (
                    <li key={r.id} className={r.revokedAt ? "is-off" : ""}>
                      <span>
                        <b>{sign(r.n)}</b>{" "}
                        {r.tiers.length
                          ? `排除 ${r.tiers.join("、")}`
                          : "所有人"}
                        {ex.length > 0 && (
                          <button
                            type="button"
                            className="link-btn small"
                            onClick={() => setOpen(open === r.id ? "" : r.id)}
                          >
                            {ex.length} 人
                          </button>
                        )}
                        <span className="muted small">
                          {" "}
                          {fmtTime(r.at)}{" "}
                          {r.revokedAt
                            ? Date.parse(r.revokedAt) >= Date.parse(r.at)
                              ? "・已撤回"
                              : "・已取消"
                            : isLive
                              ? "・已生效"
                              : "生效"}
                          ・{r.byName}
                        </span>
                        {open === r.id && (
                          <span className="bonus-names small">
                            {ex.join("、")}
                          </span>
                        )}
                      </span>
                      {!r.revokedAt && (
                        <span className="draws-actions">
                          {!isLive && (
                            <label className="check small">
                              <input
                                type="checkbox"
                                checked={r.announce}
                                disabled={testMode}
                                onChange={(e) =>
                                  void call(
                                    "draws.bonusAnnounce",
                                    { roundId: r.id, on: e.target.checked },
                                    e.target.checked ? "已預告" : "已取消預告",
                                    "bonus",
                                  )
                                }
                              />
                              <span>預告</span>
                            </label>
                          )}
                          <AsyncButton
                            small
                            tone="danger"
                            disabled={testMode}
                            onClick={() => revoke(r)}
                          >
                            {isLive ? "撤回" : "取消預約"}
                          </AsyncButton>
                        </span>
                      )}
                    </li>
                  );
                })}
            </ul>
          )}
          {rounds.length > 10 && (
            <button
              type="button"
              className="link-btn small"
              onClick={() => setAll(!all)}
            >
              {all ? "只顯示最近 10 輪" : `顯示全部 ${rounds.length} 輪`}
            </button>
          )}
        </div>
      </div>
    </Panel>
  );
}

function RolesPanel({ data, call }: Pick<SectionProps, "data" | "call">) {
  const ev = data.event;
  const { draft, patch, isDirty, reset } = useDraft(
    { roles: ev.allowedRoles, showToAll: ev.showToAll },
    "roles",
    "可參加的身分組",
  );
  const [busy, run] = useBusy();
  const save = () =>
    run(() =>
      call(
        "event.setRoles",
        { roles: draft.roles, showToAll: draft.showToAll },
        "已儲存身分組設定",
        "roles",
      ),
    );

  return (
    <Panel
      title="可參加的身分組"
      desc={
        draft.roles.length
          ? "有任一身分組即可參加。"
          : "未設定：所有成員可參加。"
      }
    >
      <RolePicker
        roles={draft.roles}
        onChange={(roles) => patch({ roles })}
        guildRoles={data.guildRoles}
        savedRoles={data.savedRoles}
        eventId={ev.id}
      />
      <VisibilityCheck
        roles={draft.roles}
        value={draft.showToAll}
        onChange={(showToAll) => patch({ showToAll })}
      />
      <SaveBar
        show={isDirty}
        busy={busy}
        onSave={save}
        onDiscard={reset}
        label="儲存身分組設定"
      />
    </Panel>
  );
}

/** 沒有身分組的成員：看得到但不能抽／完全看不到 */
export function VisibilityCheck({
  roles,
  value,
  onChange,
}: {
  roles: Role[];
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className={`check vis-check ${roles.length ? "" : "is-off"}`}>
      <input
        type="checkbox"
        checked={value}
        disabled={!roles.length}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        沒有身分組的成員也看得到活動（但不能抽）
        <small className="muted">
          {!roles.length
            ? "設定身分組後才有作用"
            : value
              ? ""
              : "目前：完全看不到"}
        </small>
      </span>
    </label>
  );
}
