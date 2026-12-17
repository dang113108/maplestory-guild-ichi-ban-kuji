import type { SectionProps } from '../ManagePage';
import { Panel } from '../kit';
import { fmtTime, safeImg } from '../../lib/format';
import { GuildName } from '../../ui/GuildName';
import { AsyncButton } from '../../ui/controls';
import { useUI } from '../../ui/AppUI';
import { CLAIM_LABEL } from './Claim';

export function DrawsSection({ data, me, call }: SectionProps) {
  const { ask, askText } = useUI();
  const canEdit = data.perms.prize;
  const myId = me.user.id;
  // 款式編號：發獎時知道要給哪一款
  const variantNo = new Map<string, number>();
  for (const p of data.prizes) (p.variants || []).forEach((v, k) => variantNo.set(v.id, k + 1));

  return (
    <Panel
      title="抽獎紀錄"
      desc={canEdit ? (data.event.testMode ? '測試中：刪除、重來都不公開。' : '刪除後退回一次抽獎機會，原因與結果會公開。') : '刪除紀錄需要獎項權限。'}
      aside={
        canEdit &&
        data.draws.length > 0 && (
          <AsyncButton
            tone="danger"
            onClick={async () => {
              const v = await ask('清空所有抽獎紀錄（包含你自己的），讓大家重新抽。獎品要放回籤池嗎？', [
                { label: '清空並放回獎品', value: 'restock', tone: 'primary' },
                { label: '只清空紀錄', value: 'only', tone: 'danger' },
              ]);
              if (!v) return;
              const sure = await ask('確定全部重來？這個操作無法復原。', [{ label: '確定全部重來', value: true, tone: 'danger' }]);
              if (sure) await call('draws.reset', { restock: v === 'restock' }, '已全部重來');
            }}
          >
            全部重來
          </AsyncButton>
        )
      }
    >
      <table className="table">
        <thead>
          <tr>
            <th>時間</th>
            <th>成員</th>
            <th>獎品</th>
            {canEdit && <th />}
          </tr>
        </thead>
        <tbody>
          {!data.draws.length && (
            <tr>
              <td colSpan={4} className="muted">
                還沒有人抽獎
              </td>
            </tr>
          )}
          {data.draws.map((r) => {
            const own = r.discordId === myId;
            return (
              <tr key={r.id}>
                <td className="sub nowrap">{fmtTime(r.time)}</td>
                <td>
                  <GuildName name={r.name} guild={r.guild} /> {own && <span className="muted">（你）</span>}
                  <div className="sub">ID {r.discordId}</div>
                </td>
                <td>
                  <b>{r.tier}</b> {r.prizeName}
                  {r.claim && <span className={`claim-tag is-${r.claim}`}>{CLAIM_LABEL[r.claim]}</span>}
                  {r.variantPending && <span className="draw-variant is-pending">待挑款式（抽到的人自己挑）</span>}
                  {(r.variantIds?.length ? r.variantIds : r.variantId ? [r.variantId] : []).map((vid, k) => {
                    const u = safeImg(r.imageUrls?.[k] || (k === 0 ? r.imageUrl : ''));
                    return (
                      <span key={k} className="draw-variant">
                        {u && <img src={u} alt="" loading="lazy" />}
                        {variantNo.has(vid) ? (variantNo.size > 1 ? `第 ${variantNo.get(vid)} 款` : '') : '款式已刪除'}
                      </span>
                    );
                  })}
                  {/* 抽完時的留言（特效廣播）；不當內容可以刪掉 */}
                  {r.message && (
                    <div className="draw-msg">
                      <span>📣 {r.message.split('\n').join(' ')}</span>
                      {canEdit && (
                        <AsyncButton
                          small
                          onClick={async () => {
                            const ok = await ask(`刪除「${r.name}」的留言？\n「${r.message!.split('\n').join(' ')}」`, [{ label: '刪除留言', value: true, tone: 'danger' }]);
                            if (ok) await call('draw.clearMessage', { drawId: r.id }, '已刪除留言');
                          }}
                        >
                          刪留言
                        </AsyncButton>
                      )}
                    </div>
                  )}
                </td>
                {canEdit && (
                  <td className="actions">
                    <AsyncButton
                      small
                      tone="danger"
                      onClick={async () => {
                        const r2 = await askText(
                          `${r.claim ? `這張${CLAIM_LABEL[r.claim]}。\n` : ''}刪除「${r.name}」的 ${r.tier} ${r.prizeName}？`,
                          { label: data.event.testMode ? '原因' : '原因（公開）', placeholder: '例如：網路中斷，同意重抽', maxLength: 200 },
                          [
                            { label: '刪除並放回獎品', value: 'restock', tone: 'primary' },
                            { label: '只刪除紀錄', value: 'only', tone: 'danger' },
                          ],
                        );
                        if (r2) await call('draw.delete', { drawId: r.id, restock: r2.value === 'restock', reason: r2.text }, '已刪除');
                      }}
                    >
                      刪除
                    </AsyncButton>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </Panel>
  );
}
