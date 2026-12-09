import { useState } from 'react';
import type { ApiError } from '../api/client';
import { safeImg } from '../lib/format';

type Choice = { id: string; imageUrl: string; remaining: number; name?: string };

/**
 * 抽到「自己挑款式」的獎項：挑 count 個。
 * count = 1：點一下就選（再點別款換掉）。distinct：每款最多一個（點一下選、再點取消）。
 * 可以同款：點一下 +1，角落的 − 減一；同一款不能超過剩餘數量。挑了就不能改。
 */
export function VariantChooser({
  choices,
  count = 1,
  distinct = false,
  onChoose,
  onRefresh,
}: {
  choices: Choice[];
  count?: number;
  distinct?: boolean;
  onChoose: (variantIds: string[] | 'random') => Promise<void>;
  /** 款式被別人挑走了：重讀清單 */
  onRefresh?: () => Promise<void>;
}) {
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // 被挑完的也顯示（變灰、標「已挑完」），不然使用者不知道那款怎麼不見了
  const list = choices.filter((c) => safeImg(c.imageUrl));
  if (!list.some((c) => c.remaining > 0)) return <p className="vchoose__empty">沒有可挑的款式，請聯絡管理員</p>;
  const n = (id: string) => picked.filter((x) => x === id).length;
  const full = picked.length >= count;
  const add = (c: Choice) => {
    if (count === 1) return setPicked([c.id]);
    if (distinct && n(c.id)) return setPicked(picked.filter((x) => x !== c.id));
    if (full || n(c.id) >= c.remaining) return;
    setPicked([...picked, c.id]);
  };
  const remove = (id: string) => {
    const i = picked.lastIndexOf(id);
    if (i >= 0) setPicked(picked.filter((_, k) => k !== i));
  };
  return (
    <div className="vchoose">
      <p className="vchoose__title">
        {count === 1 ? '挑一款' : distinct ? `挑 ${count} 款` : `挑 ${count} 個`}
        {count > 1 && (
          <span className="vchoose__progress">
            {picked.length} / {count}
          </span>
        )}
      </p>
      <ul className="vchoose__list" aria-label="款式">
        {list.map((c, k) => {
          const m = n(c.id);
          const out = c.remaining <= 0;
          const disabled = out || (!m && full && count > 1);
          return (
            <li key={c.id}>
              <button
                type="button"
                aria-pressed={m > 0}
                aria-label={`${c.name || `第 ${k + 1} 款`}，${out ? '已挑完' : `剩 ${c.remaining} 個`}${m ? `，已選 ${m} 個` : ''}`}
                title={c.name || undefined}
                className={m ? 'is-on' : out ? 'is-out' : ''}
                disabled={disabled}
                onClick={() => add(c)}
              >
                <img src={safeImg(c.imageUrl)} alt="" />
                {c.name && <span className="vchoose__name">{c.name}</span>}
                <small>{out ? '已挑完' : `剩 ${c.remaining}`}</small>
                {m > 0 && count > 1 && <b className="vchoose__n">{distinct ? '✓' : `×${m}`}</b>}
              </button>
              {m > 0 && count > 1 && !distinct && (
                <button type="button" className="vchoose__minus" aria-label={`第 ${k + 1} 款減一個`} onClick={() => remove(c.id)}>
                  −
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="vchoose__btns">
      <button
        type="button"
        className={`btn btn--primary ${busy ? 'is-busy' : ''}`}
        disabled={!full || busy}
        onClick={async () => {
          setBusy(true);
          setErr('');
          try {
            await onChoose(picked);
          } catch (e) {
            setErr(e instanceof Error ? e.message : '挑選失敗');
            setPicked([]);
            // 被別人挑走了：重讀款式清單（數量、已挑完）
            if ((e as ApiError | null)?.code === 'VARIANT_GONE') await onRefresh?.().catch(() => {});
          } finally {
            setBusy(false);
          }
        }}
      >
        就選這{count > 1 ? '些' : '款'}
      </button>
      <button
        type="button"
        className="btn btn--ghost btn--small"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr('');
          try {
            await onChoose('random');
          } catch (e) {
            setErr(e instanceof Error ? e.message : '挑選失敗');
          } finally {
            setBusy(false);
          }
        }}
      >
        隨機給我
      </button>
      </div>
      <small className={`vchoose__note ${err ? 'is-err' : ''}`}>{err || '選了就不能換'}</small>
    </div>
  );
}
