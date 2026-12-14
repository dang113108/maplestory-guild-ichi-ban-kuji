import { useState } from 'react';
import { Reorder, useDragControls } from 'motion/react';
import type { SectionProps } from '../ManagePage';
import type { Prize } from '../../types';
import { Dialog, Panel, SaveBar, useDraft } from '../kit';
import { prizeColor, prizeCover, prizeRanks, type Rank, safeImg, tierMark, variantCapacity } from '../../lib/format';
import { AsyncButton, useBusy } from '../../ui/controls';
import { useUI } from '../../ui/AppUI';
import { prizePrompt } from '../../theme/spec';
import { usePromptStyle } from '../../theme/promptStyle';
import { ImageToolButton } from '../../ui/ImageTool';
import { currentMe } from '../../lib/session';

/** 公開方式：公開每款圖、不公開（只有封面＋款數）、不公開但每款顯示問號／預覽圖 */
type Reveal = 'public' | 'hidden' | 'teaser';

interface PrizeForm {
  prizeId: string;
  tier: string;
  name: string;
  /** 單一款式時的籤數 */
  remaining: string;
  imageUrl: string;
  /** single：一種獎品；multi：多種款式（每款各有數量） */
  mode: 'single' | 'multi';
  /** 款式（id 空白 = 新款式） */
  variants: VariantForm[];
  /** SP 賞：固定排在最後 */
  sp: boolean;
  reveal: Reveal;
  /** 抽到的人自己挑款式 */
  choose: boolean;
  /** 一張籤給幾個 */
  perDraw: string;
  /** 一張籤的多個不能同款 */
  distinct: boolean;
  /** 只有一種：抽到才揭曉（存成 1 款＋不公開） */
  secret: boolean;
  /** 抽到才揭曉的獎品圖、對應的款式 id */
  secretUrl: string;
  secretId: string;
  /** 抽到才揭曉：抽到時顯示的名稱（選填，存成那一款的名字；空白 = 和獎品名稱一樣） */
  secretName: string;
}

interface VariantForm {
  id: string;
  imageUrl: string;
  remaining: string;
  /** 不公開時的預覽圖（沒有就用問號） */
  teaserUrl: string;
  /** 名字（選填，點開大圖時顯示） */
  name: string;
}

const EMPTY: PrizeForm = { prizeId: '', tier: '', name: '', remaining: '', imageUrl: '', mode: 'single', variants: [], sp: false, reveal: 'public', choose: false, perDraw: '1', distinct: false, secret: false, secretUrl: '', secretId: '', secretName: '' };
const MAX_VARIANTS = 20;
const MAX_PER_DRAW = 10;

/** SP 賞固定排在最後 */
const spLast = (ids: string[], byId: Map<string, Prize>) => [...ids.filter((id) => !byId.get(id)?.sp), ...ids.filter((id) => byId.get(id)?.sp)];
const num = (s: string) => Math.max(0, Math.floor(Number(s))) || 0;
const perOf = (f: PrizeForm) => Math.min(MAX_PER_DRAW, Math.max(1, num(f.perDraw) || 1));
const isMulti = (f: PrizeForm) => f.mode === 'multi' && f.variants.length > 0;
/** 有款式時：湊得出幾張籤 */
const ticketsOf = (f: PrizeForm) => (isMulti(f) ? variantCapacity(f.variants.map((v) => num(v.remaining)), perOf(f), perOf(f) > 1 && f.distinct) : num(f.remaining));
/** 會影響機率的欄位（改了要提醒公平性） */
const oddsKey = (f: PrizeForm) => [isMulti(f) ? f.variants.map((v) => v.id + ':' + num(v.remaining)).join(',') : num(f.remaining), perOf(f), f.distinct].join('|');

/** 1 款＋不公開（沒問號、不自選）= 「只有一種、抽到才揭曉」 */
const isSecretSingle = (p: Prize) => p.variants?.length === 1 && !!p.hidden && !p.teaser && !p.choose;

const toForm = (p: Prize): PrizeForm => (isSecretSingle(p) ? { ...toFormRaw(p), mode: 'single', variants: [], reveal: 'public', secret: true, secretUrl: p.variants![0].imageUrl, secretId: p.variants![0].id, secretName: p.variants![0].name || '' } : toFormRaw(p));

const toFormRaw = (p: Prize): PrizeForm => ({
  prizeId: p.id,
  tier: p.tier,
  name: p.name,
  remaining: String(p.remaining),
  imageUrl: p.imageUrl,
  mode: p.variants?.length ? 'multi' : 'single',
  variants: (p.variants || []).map((v) => ({ id: v.id, imageUrl: v.imageUrl, remaining: String(v.remaining), teaserUrl: v.teaserUrl || '', name: v.name || '' })),
  sp: !!p.sp,
  reveal: p.hidden ? (p.teaser ? 'teaser' : 'hidden') : 'public',
  choose: !!p.choose,
  perDraw: String(p.perDraw || 1),
  distinct: !!p.distinct,
  secret: false,
  secretUrl: '',
  secretId: '',
  secretName: '',
});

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
  const ranks = prizeRanks(rows);
  const normalCount = rows.filter((p) => !p.sp).length;
  const nudge = (i: number, dir: -1 | 1) => {
    const ids = [...order];
    [ids[i], ids[i + dir]] = [ids[i + dir], ids[i]];
    setOrder(spLast(ids, byId));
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
    setEditing(p ? toForm(p) : EMPTY);
  };

  return (
    <Panel
      title="獎品"
      desc="由上到下是 1 獎、2 獎…（最大獎放最上面），拖曳 ⠿ 或按 ▲▼ 排序。"
      aside={
        <button className="btn btn--primary" onClick={() => open()}>
          新增獎品
        </button>
      }
    >
      {data.event.testMode ? (
        <p className="fair-warn" role="note">
          <b>測試模式中{drawn > 0 ? `，測試抽了 ${drawn} 張` : ''}。</b>
          剩餘數量已經扣掉測試抽的籤，結束測試（清掉）時會自動加回。要改數量請以「扣掉測試之後」的數字填，或先結束測試再改。
        </p>
      ) : (
        drawn > 0 && (
          <p className="fair-warn" role="note">
            <b>已抽出 {drawn} 張。</b>現在新增、刪除或改數量會影響之後的機率，並公開標示。
          </p>
        )
      )}
      {data.prizes.length > 1 && (
        <p className="rank-note" role="note">
          <b>1 獎</b>：海報最大格、大獎特效、金色「頭獎」／<b>2 獎</b>：銀色「二獎」／<b>SP 賞</b>：固定排最後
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
        <Reorder.Group as="ul" axis="y" className="prize-rows" values={order} onReorder={(ids) => setOrder(spLast(ids, byId))}>
          {rows.map((p, i) => (
            <PrizeRow
              key={p.id}
              p={p}
              index={i}
              count={rows.length}
              rank={ranks[i]}
              color={prizeColor(rows, i)}
              // SP 賞固定在最後：一般獎不能移到 SP 後面，SP 只能在 SP 之間移動
              canUp={p.sp ? i > normalCount : i > 0}
              canDown={p.sp ? i < rows.length - 1 : i < normalCount - 1}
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

      {editing && (
        <PrizeEditor
          initial={editing}
          eventName={data.event.name}
          eventId={data.event.id}
          combo={style.combo}
          pending={data.prizes.find((x) => x.id === editing.prizeId)?.pending || 0}
          onClose={async () => {
            if (await confirmLeave()) setEditing(null);
          }}
          onSave={async (f) => {
            const before = data.prizes.find((x) => x.id === f.prizeId);
            if ((!before || oddsKey(f) !== oddsKey(toForm(before))) && !(await fairnessOk(before ? '修改數量' : '新增獎品'))) return;
            const multi = isMulti(f);
            const per = perOf(f);
            const secret = !multi && f.secret;
            await call(
              'prize.save',
              {
                prizeId: f.prizeId,
                tier: f.tier,
                name: f.name,
                imageUrl: f.imageUrl.trim(),
                sp: f.sp,
                remaining: ticketsOf(f),
                perDraw: per,
                variants: secret ? [{ ...(f.secretId ? { id: f.secretId } : {}), imageUrl: f.secretUrl.trim(), remaining: num(f.remaining) * per, ...(f.secretName.trim() && f.secretName.trim() !== f.name.trim() ? { name: f.secretName.trim() } : {}) }] : multi ? f.variants.map((v) => ({ ...(v.id ? { id: v.id } : {}), imageUrl: v.imageUrl.trim(), remaining: num(v.remaining), ...(v.name.trim() ? { name: v.name.trim() } : {}), ...(f.reveal === 'teaser' && v.teaserUrl.trim() ? { teaserUrl: v.teaserUrl.trim() } : {}) })) : [],
                hidden: secret || (multi && f.reveal !== 'public'),
                teaser: multi && f.reveal === 'teaser',
                choose: multi && f.choose,
                distinct: multi && per > 1 && f.distinct,
              },
              f.prizeId ? '已儲存獎品' : '已新增獎品',
              'prize',
            );
            setEditing(null);
          }}
        />
      )}
    </Panel>
  );
}
function PrizeRow({
  p,
  index,
  rank,
  color,
  canUp,
  canDown,
  left,
  onNudge,
  onEdit,
  onDelete,
}: {
  p: Prize;
  index: number;
  count: number;
  rank: Rank;
  color: string;
  canUp: boolean;
  canDown: boolean;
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
      <span className={`prize-row__rank ${rank === 'first' ? 'is-first' : rank === 'second' ? 'is-second' : rank === 'sp' ? 'is-sp' : ''}`}>
        {rank === 'sp' ? 'SP' : `${index + 1} 獎`}
      </span>
      <span className="prize-row__badge" style={{ backgroundColor: color }}>
        {tierMark(p.tier)}
      </span>
      <span className="prize-row__thumb">{img ? <img src={img} alt="" loading="lazy" draggable={false} /> : null}</span>
      <span className="prize-row__main">
        <b>{p.tier}</b> {p.name}
        {isSecretSingle(p) ? (
          <span className="prize-row__variants">抽到才揭曉{(p.perDraw || 1) > 1 ? `・一抽 ${p.perDraw} 個` : ''}</span>
        ) : nv > 0 && (
          <span className="prize-row__variants">
            {nv} 款{p.hidden ? (p.teaser ? '・問號' : '・不公開') : ''}{p.choose ? '・自選' : ''}{(p.perDraw || 1) > 1 ? `・一抽 ${p.perDraw} 個` : ''}
          </span>
        )}
        {!!p.pending && <span className="prize-row__pending">{p.pending} 人待挑款式</span>}
      </span>
      <span className="prize-row__num">
        剩 <b>{p.remaining}</b> / {p.total}
      </span>
      <span className="prize-row__num sub">{pct.toFixed(1)}%</span>
      <span className="actions">
        <span className="order-btns">
          <button className="btn btn--small" aria-label="往前移" disabled={!canUp} onClick={() => onNudge(-1)}>
            ▲
          </button>
          <button className="btn btn--small" aria-label="往後移" disabled={!canDown} onClick={() => onNudge(1)}>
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

/** 單選卡片（比勾選框好懂：每個選項都有一句說明） */
function Choice<T extends string>({ name, value, options, onChange }: { name: string; value: T; options: { value: T; label: string; desc: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="pchoice" role="radiogroup" aria-label={name}>
      {options.map((o) => (
        <label key={o.value} className={`pchoice__opt ${value === o.value ? 'is-on' : ''}`}>
          <input type="radio" name={name} checked={value === o.value} onChange={() => onChange(o.value)} />
          <b>{o.label}</b>
          <small>{o.desc}</small>
        </label>
      ))}
    </div>
  );
}

function PrizeEditor({
  initial,
  onSave,
  onClose,
  eventName,
  eventId,
  combo,
  pending = 0,
}: {
  initial: PrizeForm;
  onSave: (f: PrizeForm) => Promise<void>;
  onClose: () => void;
  eventName: string;
  eventId: string;
  combo: number[];
  pending?: number;
}) {
  const { toast } = useUI();
  const { draft, patch } = useDraft(initial, 'prize', '獎品');
  const [busy, run] = useBusy();
  const canUpload = !!currentMe()?.uploadEnabled;
  const img = safeImg(draft.imageUrl);
  const vs = draft.variants;
  const multi = draft.mode === 'multi';
  const per = perOf(draft);
  const distinct = multi && per > 1 && draft.distinct;
  const setV = (k: number, v: Partial<VariantForm>) => patch({ variants: vs.map((x, i) => (i === k ? { ...x, ...v } : x)) });
  const pieces = multi ? vs.reduce((s, v) => s + num(v.remaining), 0) : 0;
  const tickets = ticketsOf(draft);
  const unused = multi ? pieces - tickets * per : 0;
  const tooFewKinds = distinct && vs.length < per;
  const lockPending = pending > 0; // 有人還沒挑款式：不能改給法和每張幾個

  const summary = multi ? (
    vs.length === 0 ? (
      '還沒有款式'
    ) : (
      <>
        共 <b>{tickets}</b> 張籤{per > 1 && <>，每張 {per} 個</>}
        {unused > 0 && <span className="pedit__warn">（{unused} 個湊不成一張，不會被抽到）</span>}
      </>
    )
  ) : (
    <>
      共 <b>{num(draft.remaining)}</b> 張籤{per > 1 && <>，每張 {per} 個</>}
    </>
  );

  return (
    <Dialog
      open
      title={initial.prizeId ? '編輯獎品' : '新增獎品'}
      onClose={onClose}
      foot={
        <>
          <span className="pedit__sum">{summary}</span>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            取消
          </button>
          <button type="submit" form="prize-form" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} disabled={busy || tooFewKinds || (multi && !vs.length)}>
            {initial.prizeId ? '儲存' : '新增'}
          </button>
        </>
      }
    >
      <form
        id="prize-form"
        className="pedit"
        onSubmit={(e) => {
          e.preventDefault();
          run(() => onSave(draft));
        }}
      >
        {/* ---- 基本 ---- */}
        <section className="pedit__sec">
          <div className="pedit__row">
            <label className="field pedit__tier">
              <span className="field__label">賞別</span>
              <input value={draft.tier} maxLength={20} required autoFocus placeholder="A賞" onChange={(e) => patch({ tier: e.target.value })} />
            </label>
            <label className="field pedit__grow">
              <span className="field__label">獎品名稱</span>
              <input value={draft.name} maxLength={100} required onChange={(e) => patch({ name: e.target.value })} />
            </label>
          </div>
          <label className="check prize-flag">
            <input type="checkbox" checked={draft.sp} onChange={(e) => patch({ sp: e.target.checked })} />
            <span>
              <b>SP 賞</b>
              <small>固定排在最後</small>
            </span>
          </label>
        </section>

        {/* ---- 封面 ---- */}
        <section className="pedit__sec pedit__cover">
          <ImageToolButton className="pedit__coverbtn" label="封面圖" target={{ width: 1024, height: 1024, label: '獎品圖', kind: 'prize', eventId }} currentUrl={draft.imageUrl} onUrl={(u) => patch({ imageUrl: u })}>
            {img ? <img src={img} alt="" /> : <span>＋ 封面</span>}
          </ImageToolButton>
          <div className="pedit__coverinfo">
            <h3>封面圖</h3>
            <p className="muted small">選填，正方形 1:1。{multi ? (draft.reveal === 'public' ? '沒放就用第 1 款。' : '沒放就用問號圖。') : draft.secret ? '獎池顯示這張，沒放就用問號圖。' : ''}</p>
            <span className="url-tools">
              {img && (
                <button type="button" className="btn btn--small btn--ghost" onClick={() => patch({ imageUrl: '' })}>
                  移除
                </button>
              )}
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
                複製提示詞
              </button>
            </span>
            {!canUpload && <input type="url" value={draft.imageUrl} maxLength={500} placeholder="圖片網址 https://" aria-label="封面圖網址" onChange={(e) => patch({ imageUrl: e.target.value })} />}
          </div>
        </section>

        {/* ---- 內容：一種／多種款式 ---- */}
        <section className="pedit__sec">
          <h3>獎品內容</h3>
          <Choice
            name="獎品內容"
            value={draft.mode}
            onChange={(mode) => {
              if (lockPending && mode === 'single') return toast(`還有 ${pending} 人還沒挑款式，不能移除款式`, true);
              // 第一次切到多款：原本的數量放進第 1 款，方便直接拆
              patch(mode === 'multi' && !vs.length ? { mode, variants: [{ id: '', imageUrl: '', remaining: draft.remaining || '1', teaserUrl: '', name: '' }] } : { mode });
            }}
            options={[
              { value: 'single', label: '只有一種', desc: '大家抽到的都一樣' },
              { value: 'multi', label: '有多種款式', desc: '每款各有數量' },
            ]}
          />
          {!multi ? (
            <>
              <label className="field pedit__qty">
                <span className="field__label">數量</span>
                <span className="pedit__unit">
                  <input type="number" min={0} step={1} value={draft.remaining} required onChange={(e) => patch({ remaining: e.target.value })} />
                  張籤
                </span>
              </label>
              <Choice
                name="獎池顯示"
                value={draft.secret ? 'secret' : 'public'}
                onChange={(v) => patch({ secret: v === 'secret' })}
                options={[
                  { value: 'public', label: '公開', desc: '獎池直接顯示封面' },
                  { value: 'secret', label: '抽到才揭曉', desc: '抽到前只顯示封面或問號' },
                ]}
              />
              {draft.secret && (
                <div className="pedit__secret">
                  <ImageToolButton className="vtile__img" label="獎品圖" target={{ width: 1024, height: 1024, label: '獎品圖', kind: 'prize', eventId }} currentUrl={draft.secretUrl} onUrl={(u) => patch({ secretUrl: u })}>
                    {safeImg(draft.secretUrl) ? <img src={safeImg(draft.secretUrl)} alt="" /> : <span>＋ 獎品圖</span>}
                  </ImageToolButton>
                  <div>
                    <b>獎品圖</b>
                    <p className="muted small">抽到時才出現，中獎牆也貼這張</p>
                    {!canUpload && <input type="url" value={draft.secretUrl} maxLength={500} placeholder="圖片網址 https://" aria-label="獎品圖網址" onChange={(e) => patch({ secretUrl: e.target.value })} />}
                    <label className="pedit__secretname">
                      <b>抽到時的名稱</b>
                      <span className="muted small">選填。抽到後顯示這個，沒填就用獎品名稱</span>
                      <input value={draft.secretName} maxLength={100} placeholder={draft.name || '和獎品名稱一樣'} onChange={(e) => patch({ secretName: e.target.value })} />
                    </label>
                  </div>
                  {!safeImg(draft.secretUrl) && <input className="vtile__req" tabIndex={-1} aria-hidden="true" required value={draft.secretUrl} onChange={() => {}} onInvalid={(e) => (e.currentTarget as HTMLInputElement).setCustomValidity('請上傳獎品圖')} />}
                </div>
              )}
            </>
          ) : (
            <ul className="vtiles">
              {vs.map((v, k) => {
                const vi = safeImg(v.imageUrl);
                const ti = safeImg(v.teaserUrl);
                return (
                  <li key={v.id || 'new' + k} className="vtile">
                    <ImageToolButton className="vtile__img" label={`第 ${k + 1} 款圖片`} target={{ width: 1024, height: 1024, label: `第 ${k + 1} 款`, kind: 'prize', eventId }} currentUrl={v.imageUrl} onUrl={(u) => setV(k, { imageUrl: u })}>
                      {vi ? <img src={vi} alt="" /> : <span>＋ 圖片</span>}
                    </ImageToolButton>
                    {!canUpload && <input type="url" value={v.imageUrl} maxLength={500} placeholder="https://" required aria-label={`第 ${k + 1} 款圖片網址`} onChange={(e) => setV(k, { imageUrl: e.target.value })} />}
                    <input className="vtile__name" value={v.name} maxLength={30} placeholder={`第 ${k + 1} 款`} aria-label={`第 ${k + 1} 款名字（選填）`} onChange={(e) => setV(k, { name: e.target.value })} />
                    <label className="vtile__num">
                      <input type="number" min={0} step={1} value={v.remaining} required aria-label={`第 ${k + 1} 款數量`} onChange={(e) => setV(k, { remaining: e.target.value })} />
                      <span>個</span>
                    </label>
                    {draft.reveal === 'teaser' && (
                      <ImageToolButton className="vtile__teaser" label={`第 ${k + 1} 款預覽圖`} target={{ width: 1024, height: 1024, label: `第 ${k + 1} 款預覽圖`, kind: 'prize', eventId }} currentUrl={v.teaserUrl} onUrl={(u) => setV(k, { teaserUrl: u })}>
                        {ti ? <img src={ti} alt="" /> : <span className="vtile__q">？</span>}
                        <small>{ti ? '預覽圖' : '預覽圖（預設問號）'}</small>
                      </ImageToolButton>
                    )}
                    {!vi && <input className="vtile__req" tabIndex={-1} aria-hidden="true" required value={v.imageUrl} onChange={() => {}} onInvalid={(e) => (e.currentTarget as HTMLInputElement).setCustomValidity(`請上傳第 ${k + 1} 款的圖片`)} />}
                    <button type="button" className="vtile__del" aria-label={`刪除第 ${k + 1} 款`} onClick={() => patch({ variants: vs.filter((_, i) => i !== k) })}>
                      ✕
                    </button>
                  </li>
                );
              })}
              {vs.length < MAX_VARIANTS && (
                <li>
                  <button type="button" className="vtile vtile--add" onClick={() => patch({ variants: [...vs, { id: '', imageUrl: '', remaining: '1', teaserUrl: '', name: '' }] })}>
                    ＋ 新增款式
                  </button>
                </li>
              )}
            </ul>
          )}
        </section>

        {/* ---- 一張籤給幾個、怎麼給 ---- */}
        <section className="pedit__sec">
          <h3>抽到時</h3>
          <label className="field pedit__qty">
            <span className="field__label">一張籤給</span>
            <span className="pedit__unit">
              <input type="number" min={1} max={MAX_PER_DRAW} step={1} value={draft.perDraw} required disabled={lockPending} onChange={(e) => patch({ perDraw: e.target.value })} />個
            </span>
          </label>
          {multi && (
            <>
              <Choice
                name="款式怎麼給"
                value={draft.choose ? 'choose' : 'random'}
                onChange={(v) => (lockPending ? toast(`還有 ${pending} 人沒挑款式，挑完才能改`, true) : patch({ choose: v === 'choose' }))}
                options={[
                  { value: 'random', label: '隨機給', desc: '依各款剩餘數量隨機' },
                  { value: 'choose', label: '抽到的人自己挑', desc: '開籤時當場挑，沒挑就隨機' },
                ]}
              />
              {per > 1 && (
                <Choice
                  name="同一張籤"
                  value={draft.distinct ? 'distinct' : 'repeat'}
                  onChange={(v) => patch({ distinct: v === 'distinct' })}
                  options={[
                    { value: 'repeat', label: '可以同款', desc: '可能重複' },
                    { value: 'distinct', label: '每個都不同款', desc: '不會重複' },
                  ]}
                />
              )}
              {tooFewKinds && <p className="fair-warn">每個都不同款時，款式至少要 {per} 種</p>}
              {pending > 0 && <p className="fair-warn">還有 {pending} 人還沒挑款式，已經幫他們保留數量</p>}
            </>
          )}
        </section>

        {/* ---- 公開方式（有款式才有） ---- */}
        {multi && (
          <section className="pedit__sec">
            <h3>獎池怎麼顯示款式</h3>
            <Choice
              name="款式公開方式"
              value={draft.reveal}
              onChange={(reveal) => patch({ reveal })}
              options={[
                { value: 'public', label: '公開', desc: '每款圖片和剩餘數量' },
                { value: 'hidden', label: '不公開', desc: '只顯示封面和有幾款' },
                { value: 'teaser', label: '不公開，顯示問號', desc: '每款用問號代替，看得到剩幾個' },
              ]}
            />
          </section>
        )}
      </form>
    </Dialog>
  );
}