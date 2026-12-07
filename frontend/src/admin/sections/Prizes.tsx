import { useState } from 'react';
import type { SectionProps } from '../ManagePage';
import type { Prize } from '../../types';
import { Drawer, Field, Panel, useDraft } from '../kit';
import { safeImg, tierColor, tierMark } from '../../lib/format';
import { AsyncButton, useBusy } from '../../ui/controls';
import { useUI } from '../../ui/AppUI';

interface PrizeForm {
  prizeId: string;
  tier: string;
  name: string;
  remaining: string;
  imageUrl: string;
}

const EMPTY: PrizeForm = { prizeId: '', tier: '', name: '', remaining: '', imageUrl: '' };

export function PrizesSection({ data, call }: SectionProps) {
  const { ask, confirmLeave } = useUI();
  const [editing, setEditing] = useState<PrizeForm | null>(null);
  const left = data.prizes.reduce((s, p) => s + p.remaining, 0);
  const [moving, setMoving] = useState(false);
  const move = async (i: number, dir: -1 | 1) => {
    const ids = data.prizes.map((p) => p.id);
    [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]];
    setMoving(true);
    try {
      await call('prize.reorder', { order: ids });
    } finally {
      setMoving(false);
    }
  };

  const open = async (p?: Prize) => {
    if (!(await confirmLeave())) return;
    setEditing(p ? { prizeId: p.id, tier: p.tier, name: p.name, remaining: String(p.remaining), imageUrl: p.imageUrl } : EMPTY);
  };

  return (
    <Panel
      title="獎品"
      desc="順序就是海報上的排列，第一個獎品會放最大；用 ▲▼ 調整順序。數量與順序變更會記錄在公開變更紀錄。"
      aside={
        <button className="btn btn--primary" onClick={() => open()}>
          新增獎品
        </button>
      }
    >
      {!data.prizes.length ? (
        <div className="blank">
          <p>還沒有獎品</p>
          <button className="btn btn--primary" onClick={() => open()}>
            新增第一個獎品
          </button>
        </div>
      ) : (
        <ul className="prize-rows">
          {data.prizes.map((p, i) => {
            const img = safeImg(p.imageUrl);
            const pct = left ? (p.remaining / left) * 100 : 0;
            return (
              <li key={p.id} className={`prize-row ${p.remaining ? '' : 'is-soldout'}`}>
                <span className="prize-row__badge" style={{ backgroundColor: tierColor(i) }}>
                  {tierMark(p.tier)}
                </span>
                <span className="prize-row__thumb">{img ? <img src={img} alt="" loading="lazy" /> : null}</span>
                <span className="prize-row__main">
                  <b>{p.tier}</b> {p.name}
                </span>
                <span className="prize-row__num">
                  剩 <b>{p.remaining}</b> / {p.total}
                </span>
                <span className="prize-row__num sub">{pct.toFixed(1)}%</span>
                <span className="actions">
                  <span className="order-btns">
                    <button className="btn btn--small" aria-label="往前移" disabled={moving || i === 0} onClick={() => move(i, -1)}>
                      ▲
                    </button>
                    <button className="btn btn--small" aria-label="往後移" disabled={moving || i === data.prizes.length - 1} onClick={() => move(i, 1)}>
                      ▼
                    </button>
                  </span>
                  <button className="btn btn--small" onClick={() => open(p)}>
                    編輯
                  </button>
                  <AsyncButton
                    small
                    tone="danger"
                    onClick={async () => {
                      const ok = await ask(`確定刪除「${p.tier} ${p.name}」？已抽出的紀錄會保留。`, [{ label: '刪除', value: true, tone: 'danger' }]);
                      if (ok) await call('prize.delete', { prizeId: p.id }, '已刪除獎品');
                    }}
                  >
                    刪除
                  </AsyncButton>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <Drawer
        open={!!editing}
        title={editing?.prizeId ? '編輯獎品' : '新增獎品'}
        onClose={async () => {
          if (await confirmLeave()) setEditing(null);
        }}
      >
        {editing && (
          <PrizeEditor
            initial={editing}
            onSave={async (f) => {
              await call('prize.save', { ...f, remaining: Number(f.remaining) }, f.prizeId ? '已儲存獎品' : '已新增獎品', 'prize');
              setEditing(null);
            }}
          />
        )}
      </Drawer>
    </Panel>
  );
}

function PrizeEditor({ initial, onSave }: { initial: PrizeForm; onSave: (f: PrizeForm) => Promise<void> }) {
  const { draft, patch } = useDraft(initial, 'prize', '獎品');
  const [busy, run] = useBusy();
  const img = safeImg(draft.imageUrl);
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => onSave(draft));
      }}
    >
      <Field label="賞別" hint="例如 A賞、B賞、Last One">
        <input value={draft.tier} maxLength={20} required autoFocus onChange={(e) => patch({ tier: e.target.value })} />
      </Field>
      <Field label="獎品名稱">
        <input value={draft.name} maxLength={100} required onChange={(e) => patch({ name: e.target.value })} />
      </Field>
      <Field label="剩餘數量" hint={initial.prizeId ? '改成想要的剩餘張數；已抽出的不受影響' : undefined}>
        <input type="number" min={0} step={1} value={draft.remaining} required onChange={(e) => patch({ remaining: e.target.value })} />
      </Field>
      <Field label="圖片網址" hint="選填，https 開頭。建議正方形 1:1（800×800 以上）、主體置中、白底或透明背景；活動頁會統一放進正方形框內完整顯示">
        <input type="url" value={draft.imageUrl} maxLength={500} placeholder="https://" onChange={(e) => patch({ imageUrl: e.target.value })} />
      </Field>
      {img && <img className="drawer__preview" src={img} alt="預覽" />}
      <div className="drawer__foot">
        <button type="submit" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} disabled={busy}>
          {initial.prizeId ? '儲存獎品' : '新增獎品'}
        </button>
      </div>
    </form>
  );
}
