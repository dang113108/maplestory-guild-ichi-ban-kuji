import { useState } from 'react';
import { Reorder, useDragControls } from 'motion/react';
import type { SectionProps } from '../ManagePage';
import type { Prize } from '../../types';
import { Drawer, Field, Panel, SaveBar, useDraft } from '../kit';
import { prizeCover, safeImg, tierColor, tierMark } from '../../lib/format';
import { AsyncButton, useBusy } from '../../ui/controls';
import { useUI } from '../../ui/AppUI';
import { prizePrompt } from '../../theme/spec';
import { usePromptStyle } from '../../theme/promptStyle';
import { ImageToolButton } from '../../ui/ImageTool';

interface PrizeForm {
  prizeId: string;
  tier: string;
  name: string;
  remaining: string;
  imageUrl: string;
  /** 款式：抽到時依各款剩餘數量隨機給一款（id 空白 = 新款式） */
  variants: VariantForm[];
}

interface VariantForm {
  id: string;
  imageUrl: string;
  remaining: string;
}

const EMPTY: PrizeForm = { prizeId: '', tier: '', name: '', remaining: '', imageUrl: '', variants: [] };
const MAX_VARIANTS = 20;

/** 有款式時剩餘數量 = 各款加總 */
const variantSum = (vs: VariantForm[]) => vs.reduce((s, v) => s + (Math.max(0, Math.floor(Number(v.remaining))) || 0), 0);
const countsKey = (f: PrizeForm) => (f.variants.length ? f.variants.map((v) => v.id + ':' + v.remaining).join(',') : f.remaining);

export function PrizesSection({ data, call }: SectionProps) {
  const { ask, confirmLeave } = useUI();
  const [editing, setEditing] = useState<PrizeForm | null>(null);
  const left = data.prizes.reduce((s, p) => s + p.remaining, 0);
  const drawn = data.draws.length;
  // 順序：拖曳或 ▲▼ 只改草稿，最後按「儲存順序」一次送出
  const { draft: order, setDraft: setOrder, isDirty: orderDirty, reset: resetOrder } = useDraft<string[]>(
    data.prizes.map((p) => p.id),
    'order',
    '獎品順序',
  );
  const [savingOrder, runOrder] = useBusy();
  const style = usePromptStyle(data.event.id);
  const byId = new Map(data.prizes.map((p) => [p.id, p]));
  const rows = order.map((id) => byId.get(id)).filter((p): p is Prize => !!p);
  const nudge = (i: number, dir: -1 | 1) => {
    const ids = [...order];
    [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]];
    setOrder(ids);
  };

  /** 已有人抽過時，修改獎項前先提醒公平性 */
  const fairnessOk = async (what: string) => {
    if (!drawn) return true;
    return !!(await ask(
      `已抽出 ${drawn} 張，${what}會影響之後的機率，並公開標示。確定？`,
      [{ label: '確定', value: true, tone: 'danger' }],
    ));
  };

  const open = async (p?: Prize) => {
    if (!(await confirmLeave())) return;
    setEditing(
      p
        ? {
            prizeId: p.id,
            tier: p.tier,
            name: p.name,
            remaining: String(p.remaining),
            imageUrl: p.imageUrl,
            variants: (p.variants || []).map((v) => ({ id: v.id, imageUrl: v.imageUrl, remaining: String(v.remaining) })),
          }
        : EMPTY,
    );
  };

  return (
    <Panel
      title="獎品"
      desc="由上到下是 1 獎、2 獎…，最大的獎請放第一個。拖曳 ⠿ 或按 ▲▼ 調整順序。"
      aside={
        <button className="btn btn--primary" onClick={() => open()}>
          新增獎品
        </button>
      }
    >
      {drawn > 0 && (
        <p className="fair-warn" role="note">
          <b>已抽出 {drawn} 張。</b>現在新增、刪除或改數量會影響之後的機率，並公開標示。
        </p>
      )}
      {data.prizes.length > 1 && (
        <p className="rank-note" role="note">
          <b>1 獎</b>：海報最大格、開籤時的大獎特效、中獎牆金色「頭獎」。<b>2 獎</b>：中獎牆銀色「二獎」。
        </p>
      )}
      {!data.prizes.length ? (
        <div className="blank">
          <p>還沒有獎品</p>
          <button className="btn btn--primary" onClick={() => open()}>
            新增第一個獎品
          </button>
        </div>
      ) : (
        <Reorder.Group as="ul" axis="y" className="prize-rows" values={order} onReorder={setOrder}>
          {rows.map((p, i) => (
            <PrizeRow
              key={p.id}
              p={p}
              index={i}
              count={rows.length}
              left={left}
              onNudge={(dir) => nudge(i, dir)}
              onEdit={() => open(p)}
              onDelete={async () => {
                const ok = await ask(`確定刪除「${p.tier} ${p.name}」？已抽出的紀錄會保留。`, [{ label: '刪除', value: true, tone: 'danger' }]);
                if (ok && (await fairnessOk('刪除獎品'))) await call('prize.delete', { prizeId: p.id }, '已刪除獎品');
              }}
            />
          ))}
        </Reorder.Group>
      )}
      <SaveBar
        show={orderDirty}
        busy={savingOrder}
        onSave={() => runOrder(() => call('prize.reorder', { order }, '已儲存獎品順序', 'order'))}
        onDiscard={resetOrder}
        label="儲存順序"
      />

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
            eventName={data.event.name}
            eventId={data.event.id}
            combo={style.combo}
            onSave={async (f) => {
              const before = data.prizes.find((x) => x.id === f.prizeId);
              const affectsOdds = !before || countsKey(f) !== countsKey({ ...EMPTY, remaining: String(before.remaining), variants: (before.variants || []).map((v) => ({ id: v.id, imageUrl: v.imageUrl, remaining: String(v.remaining) })) });
              if (affectsOdds && !(await fairnessOk(before ? '修改數量' : '新增獎品'))) return;
              const variants = f.variants.map((v) => ({ ...(v.id ? { id: v.id } : {}), imageUrl: v.imageUrl.trim(), remaining: Number(v.remaining) }));
              await call(
                'prize.save',
                { ...f, variants, remaining: variants.length ? variantSum(f.variants) : Number(f.remaining) },
                f.prizeId ? '已儲存獎品' : '已新增獎品',
                'prize',
              );
              setEditing(null);
            }}
          />
        )}
      </Drawer>
    </Panel>
  );
}

function PrizeRow({
  p,
  index,
  count,
  left,
  onNudge,
  onEdit,
  onDelete,
}: {
  p: Prize;
  index: number;
  count: number;
  left: number;
  onNudge: (dir: -1 | 1) => void;
  onEdit: () => void;
  onDelete: () => Promise<void>;
}) {
  const controls = useDragControls();
  const img = prizeCover(p);
  const pct = left ? (p.remaining / left) * 100 : 0;
  const nv = p.variants?.length || 0;
  return (
    <Reorder.Item as="li" value={p.id} dragListener={false} dragControls={controls} className={`prize-row ${p.remaining ? '' : 'is-soldout'}`}>
      <span className="prize-row__grip" title="拖曳調整順序" aria-hidden="true" onPointerDown={(e) => controls.start(e)}>
        ⠿
      </span>
      {/* 名次：照列表順序，1 獎＝最大獎（與大獎特效、中獎牆金銀色同一個標準） */}
      <span className={`prize-row__rank ${count > 1 && index === 0 ? 'is-first' : count > 2 && index === 1 ? 'is-second' : ''}`}>
        {index + 1} 獎
      </span>
      <span className="prize-row__badge" style={{ backgroundColor: tierColor(index) }}>
        {tierMark(p.tier)}
      </span>
      <span className="prize-row__thumb">{img ? <img src={img} alt="" loading="lazy" draggable={false} /> : null}</span>
      <span className="prize-row__main">
        <b>{p.tier}</b> {p.name}
        {nv > 0 && <span className="prize-row__variants">{nv} 款</span>}
      </span>
      <span className="prize-row__num">
        剩 <b>{p.remaining}</b> / {p.total}
      </span>
      <span className="prize-row__num sub">{pct.toFixed(1)}%</span>
      <span className="actions">
        <span className="order-btns">
          <button className="btn btn--small" aria-label="往前移" disabled={index === 0} onClick={() => onNudge(-1)}>
            ▲
          </button>
          <button className="btn btn--small" aria-label="往後移" disabled={index === count - 1} onClick={() => onNudge(1)}>
            ▼
          </button>
        </span>
        <button className="btn btn--small" onClick={onEdit}>
          編輯
        </button>
        <AsyncButton small tone="danger" onClick={onDelete}>
          刪除
        </AsyncButton>
      </span>
    </Reorder.Item>
  );
}

function PrizeEditor({ initial, onSave, eventName, eventId, combo }: { initial: PrizeForm; onSave: (f: PrizeForm) => Promise<void>; eventName: string; eventId: string; combo: number[] }) {
  const { toast } = useUI();
  const { draft, patch } = useDraft(initial, 'prize', '獎品');
  const [busy, run] = useBusy();
  const img = safeImg(draft.imageUrl);
  const vs = draft.variants;
  const setV = (k: number, v: Partial<VariantForm>) => patch({ variants: vs.map((x, i) => (i === k ? { ...x, ...v } : x)) });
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
      <Field label="剩餘數量" hint={vs.length ? '有款式時是各款數量加總' : initial.prizeId ? '已抽出的不受影響' : undefined}>
        {vs.length ? (
          <input type="number" value={variantSum(vs)} readOnly aria-readonly="true" />
        ) : (
          <input type="number" min={0} step={1} value={draft.remaining} required onChange={(e) => patch({ remaining: e.target.value })} />
        )}
      </Field>
      <Field label="獎品圖" hint={vs.length ? '選填。正方形 1:1。有款式時當封面，沒填就用第 1 款' : '選填。正方形 1:1'}>
        <input type="url" value={draft.imageUrl} maxLength={500} placeholder="https://" onChange={(e) => patch({ imageUrl: e.target.value })} />
      </Field>
      <span className="url-tools">
      <ImageToolButton
        target={{ width: 1024, height: 1024, label: '獎品圖', kind: 'prize', eventId }}
        currentUrl={draft.imageUrl}
        onUrl={(u) => patch({ imageUrl: u })}
      />
      <button
        type="button"
        className="btn btn--small btn--ghost"
        disabled={!draft.tier || !draft.name}
        onClick={() =>
          navigator.clipboard
            .writeText(prizePrompt({ eventName, combo }, { tier: draft.tier, name: draft.name }))
            .then(() => toast('已複製獎品圖提示詞'))
            .catch(() => toast('無法存取剪貼簿', true))
        }
      >
        複製獎品圖提示詞
      </button>
      </span>
      {img && <img className="drawer__preview" src={img} alt="預覽" />}

      {/* 款式：一個獎項多張圖，抽到時依各款剩餘數量隨機給一款 */}
      <Field label="款式" hint="選填。例如 E 賞有 3 種吊飾，每款上傳一張圖並填數量；抽到時隨機給還有剩的一款">
        <ul className="variant-rows">
          {vs.map((v, k) => {
            const vi = safeImg(v.imageUrl);
            return (
              <li key={v.id || 'new' + k} className="variant-row">
                <span className="variant-row__no">{k + 1}</span>
                <span className="variant-row__thumb">{vi ? <img src={vi} alt="" /> : null}</span>
                <span className="variant-row__img">
                  <input type="url" value={v.imageUrl} maxLength={500} placeholder="https://" required aria-label={`第 ${k + 1} 款圖片網址`} onChange={(e) => setV(k, { imageUrl: e.target.value })} />
                  <ImageToolButton
                    target={{ width: 1024, height: 1024, label: `第 ${k + 1} 款`, kind: 'prize', eventId }}
                    currentUrl={v.imageUrl}
                    onUrl={(u) => setV(k, { imageUrl: u })}
                  />
                </span>
                <span className="variant-row__ctl">
                <label className="variant-row__num">
                  <span>數量</span>
                  <input type="number" min={0} step={1} value={v.remaining} required onChange={(e) => setV(k, { remaining: e.target.value })} />
                </label>
                <button type="button" className="btn btn--small btn--ghost" aria-label={`刪除第 ${k + 1} 款`} onClick={() => patch({ variants: vs.filter((_, i) => i !== k) })}>
                  刪除
                </button>
                </span>
              </li>
            );
          })}
        </ul>
        {vs.length < MAX_VARIANTS && (
          <button
            type="button"
            className="btn btn--small"
            onClick={() =>
              // 第一次加款式：原本的剩餘數量放進第 1 款，方便直接拆
              patch({ variants: [...vs, { id: '', imageUrl: '', remaining: vs.length ? '1' : draft.remaining || '1' }] })
            }
          >
            新增款式
          </button>
        )}
      </Field>
      <div className="drawer__foot">
        <button type="submit" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} disabled={busy}>
          {initial.prizeId ? '儲存獎品' : '新增獎品'}
        </button>
      </div>
    </form>
  );
}
