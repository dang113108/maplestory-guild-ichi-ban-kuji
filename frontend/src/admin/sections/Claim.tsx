import { useState } from 'react';
import type { SectionProps } from '../ManagePage';
import type { AdminData, Claim, Draw } from '../../types';
import { Panel } from '../kit';
import { fmtTime, prizeColor, tierMark } from '../../lib/format';
import { GuildName } from '../../ui/GuildName';
import { useBusy } from '../../ui/controls';
import { useUI } from '../../ui/AppUI';
import { api } from '../../api/client';

export const CLAIM_LABEL: Record<Claim, string> = { '': '還沒領', sent: '已寄出', done: '已領' };
const STATES: Claim[] = ['', 'sent', 'done'];

type Person = { id: string; name: string; guild?: string; draws: Draw[] };

/** 領獎：依人分組，每張籤標還沒領／已寄出／已領，或一次標完一個人 */
export function ClaimSection({ data, setData }: SectionProps) {
  const { ask, toast } = useUI();
  const [busy, run] = useBusy();
  const [q, setQ] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(true);
  // 剛標過的人先留在畫面上（按錯「全部已領」還改得回來），換頁再進來才收起
  const [stay, setStay] = useState<Set<string>>(() => new Set());
  const canEdit = data.perms.prize;
  const prizes = data.prizes;
  const prizeIdx = (d: Draw) => prizes.findIndex((p) => p.id === d.prizeId);
  const variantNo = new Map<string, number>();
  for (const p of prizes) (p.variants || []).forEach((v, k) => variantNo.set(v.id, k + 1));

  // 依人分組（最近抽的人在前），每人的籤大獎在前
  const people: Person[] = [];
  const byId = new Map<string, Person>();
  for (const d of data.draws) {
    const id = d.discordId || d.name;
    let p = byId.get(id);
    if (!p) {
      p = { id, name: d.name, guild: d.guild, draws: [] };
      byId.set(id, p);
      people.push(p);
    }
    p.draws.push(d);
  }
  for (const p of people) p.draws.sort((a, b) => prizeIdx(a) - prizeIdx(b) || (a.time < b.time ? -1 : 1));

  const all = data.draws;
  const count = (c: Claim) => all.filter((d) => (d.claim || '') === c).length;
  const done = (p: Person) => p.draws.every((d) => d.claim === 'done');
  const needle = q.trim().toLowerCase();
  const shown = people.filter((p) => (!onlyOpen || !done(p) || stay.has(p.id)) && (!needle || p.name.toLowerCase().includes(needle) || p.id.includes(needle)));

  const setClaim = (ds: Draw[], state: Claim) =>
    run(async () => {
      const ids = ds.map((d) => d.id!).filter(Boolean);
      if (!ids.length) return;
      // 改回「還沒領」才確認（手滑把發過的取消掉）
      if (!state) {
        const ok = await ask(`把「${ds[0].name}」的 ${ds[0].tier} ${ds[0].prizeName} 改回還沒領？`, [{ label: '改回還沒領', value: true, tone: 'danger' }]);
        if (!ok) return;
      }
      // 只回抽獎紀錄與版本號（點很多下不用每次重讀整份管理資料）
      setStay((s) => new Set(s).add(ds[0].discordId || ds[0].name));
      const r = await api<{ version: number; draws: Draw[]; logs?: AdminData['logs'] }>('draws.claim', { eventId: data.event.id, drawIds: ids, state });
      setData((cur) => (cur ? { ...cur, draws: r.draws, ...(r.logs ? { logs: r.logs } : {}) } : cur));
      toast(`已標成${CLAIM_LABEL[state]}`);
    });

  return (
    <Panel title="領獎" desc="每張籤標還沒領／已寄出／已領，活動頁的中獎牆會蓋章。">
      <div className="claim-summary">
        <span>
          已領 <b>{count('done')}</b>
        </span>
        <span>
          已寄出 <b>{count('sent')}</b>
        </span>
        <span>
          還沒領 <b>{count('')}</b>
        </span>
        <span className="muted">共 {all.length} 張</span>
      </div>
      <div className="quota-tools">
        <input type="search" placeholder="搜尋名字" value={q} onChange={(e) => setQ(e.target.value)} />
        {(
          [
            [true, '還沒領完'],
            [false, '全部'],
          ] as const
        ).map(([v, label]) => (
          <button key={label} type="button" className="bonus-tier" aria-pressed={onlyOpen === v} onClick={() => setOnlyOpen(v)}>
            {label}
          </button>
        ))}
      </div>
      {!all.length ? (
        <p className="muted">還沒有人抽獎</p>
      ) : !shown.length ? (
        <p className="muted">{needle ? `找不到「${q.trim()}」` : '全部都領完了'}</p>
      ) : (
        <div className="claim-list">
          {shown.map((p) => {
            const ready = p.draws.filter((d) => !d.variantPending && !d.held);
            const toSend = ready.filter((d) => !d.claim);
            const toDone = ready.filter((d) => d.claim !== 'done');
            const nDone = p.draws.filter((d) => d.claim === 'done').length;
            return (
              <article key={p.id} className={`claim-card ${done(p) ? 'is-done' : ''}`}>
                <header className="claim-card__head">
                  <GuildName className="claim-card__name" name={p.name} guild={p.guild} />
                  <span className="claim-card__count">
                    已領 {nDone} / {p.draws.length}
                  </span>
                  {canEdit && (toSend.length > 0 || toDone.length > 0) && (
                    <span className="claim-card__all">
                      {toSend.length > 0 && (
                        <button type="button" className="btn btn--small" disabled={busy} onClick={() => setClaim(toSend, 'sent')}>
                          全部已寄出
                        </button>
                      )}
                      {toDone.length > 0 && (
                        <button type="button" className="btn btn--small btn--primary" disabled={busy} onClick={() => setClaim(toDone, 'done')}>
                          全部已領
                        </button>
                      )}
                    </span>
                  )}
                </header>
                <ul className="claim-items">
                  {p.draws.map((d) => {
                    const idx = prizeIdx(d);
                    const cur: Claim = d.claim || '';
                    const vids = d.variantIds?.length ? d.variantIds : d.variantId ? [d.variantId] : [];
                    return (
                      <li key={d.id} className={`claim-item is-${cur || 'open'}`}>
                        <span className="claim-item__chip" style={{ backgroundColor: prizeColor(prizes, idx) }}>
                          {tierMark(d.tier)}
                        </span>
                        <span className="claim-item__prize">
                          <b>{d.tier}</b> {d.prizeName}
                          {vids.map((vid, k) => (variantNo.has(vid) && variantNo.size > 1 ? <span key={k} className="draw-variant">第 {variantNo.get(vid)} 款</span> : null))}
                          <span className="sub">
                            {fmtTime(d.time)}
                            {d.claim && d.claimBy ? `・${d.claimBy} ${fmtTime(d.claimAt || '')} 標` : ''}
                          </span>
                        </span>
                        {d.variantPending || d.held ? (
                          <span className="draw-variant is-pending">{d.variantPending ? '還沒挑款式' : '還沒開籤'}</span>
                        ) : (
                          <span className="claim-seg" role="group" aria-label={`${p.name} ${d.tier} 領獎狀態`}>
                            {STATES.map((s) => (
                              <button
                                key={s || 'open'}
                                type="button"
                                aria-pressed={cur === s}
                                className={`claim-seg__btn is-${s || 'open'}`}
                                disabled={!canEdit || busy}
                                onClick={() => cur !== s && setClaim([d], s)}
                              >
                                {CLAIM_LABEL[s]}
                              </button>
                            ))}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </article>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
