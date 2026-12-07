import type { SectionProps } from '../ManagePage';
import { Panel } from '../kit';
import { fmtTime } from '../../lib/format';
import { AsyncButton } from '../../ui/controls';
import { useUI } from '../../ui/AppUI';

export function DrawsSection({ data, me, call }: SectionProps) {
  const { ask } = useUI();
  const canEdit = data.perms.prize;
  const myId = me.user.id;

  return (
    <Panel
      title="抽獎紀錄"
      desc={canEdit ? '刪除紀錄後該成員可以重新抽獎；刪除會記錄在公開變更紀錄。自己的紀錄需要由其他管理員處理。' : '刪除紀錄需要獎項權限。'}
      aside={
        canEdit &&
        data.draws.length > 0 && (
          <AsyncButton
            tone="danger"
            onClick={async () => {
              const v = await ask('清空其他人的抽獎紀錄，讓大家重新抽（你自己的紀錄會保留）。獎品要放回籤池嗎？', [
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
                  {r.name} {own && <span className="muted">（你）</span>}
                  <div className="sub">ID {r.discordId}</div>
                </td>
                <td>
                  <b>{r.tier}</b> {r.prizeName}
                </td>
                {canEdit && (
                  <td className="actions">
                    {own ? (
                      <span className="muted small" title="自己的紀錄需由其他管理員刪除">
                        —
                      </span>
                    ) : (
                      <AsyncButton
                        small
                        tone="danger"
                        onClick={async () => {
                          const v = await ask(`刪除「${r.name}」抽到的 ${r.tier} ${r.prizeName}？刪除後他可以重新抽。要把獎品放回籤池嗎？`, [
                            { label: '刪除並放回獎品', value: 'restock', tone: 'primary' },
                            { label: '只刪除紀錄', value: 'only', tone: 'danger' },
                          ]);
                          if (v) await call('draw.delete', { drawId: r.id, restock: v === 'restock' }, '已刪除');
                        }}
                      >
                        刪除
                      </AsyncButton>
                    )}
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
