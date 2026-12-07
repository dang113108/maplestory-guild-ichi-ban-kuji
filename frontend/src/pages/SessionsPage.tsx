import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { Me, SessionRow } from '../types';
import { fmtTime } from '../lib/format';
import { useUI } from '../ui/AppUI';
import { AsyncButton, PermTag, VisibleTo } from '../ui/controls';
import { Loading } from '../App';
import { Panel } from '../admin/kit';

export function SessionsPage({ me }: { me: Me }) {
  const { ask, toast, showError } = useUI();
  const [list, setList] = useState<SessionRow[] | null>(null);

  useEffect(() => {
    api<SessionRow[]>('sessions.list')
      .then(setList)
      .catch((e) => {
        showError(e);
        if (!/^AUTH_/.test(e.code)) location.hash = '#/';
      });
  }, [showError]);

  if (!list) return <Loading />;

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">登入管理</h1>
        <VisibleTo>
          <PermTag kind="owner" /> <PermTag kind="session" />
        </VisibleTo>
      </header>
      <Panel title="有效的登入" desc={`共 ${list.length} 個。撤銷後該裝置會立刻被登出。${me.isOwner ? '' : '擁有者的登入只有擁有者能撤銷。'}`}>
        <table className="table">
          <thead>
            <tr>
              <th>成員</th>
              <th>登入時間</th>
              <th>到期時間</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {!list.length && (
              <tr>
                <td colSpan={4} className="muted">
                  沒有有效的登入
                </td>
              </tr>
            )}
            {list.map((s) => (
              <tr key={s.jti}>
                <td>
                  {s.name} {s.isOwner && <PermTag kind="owner" />}
                  {s.isMine && <span className="muted">（目前這個裝置）</span>}
                  <div className="sub">ID {s.discordId}</div>
                </td>
                <td className="sub">{fmtTime(s.createdAt)}</td>
                <td className="sub">{fmtTime(s.expiresAt)}</td>
                <td className="actions">
                  {s.canRevoke ? (
                    <>
                      <AsyncButton
                        small
                        tone="danger"
                        onClick={async () => {
                          if (!(await ask('撤銷後該裝置會立刻被登出。確定撤銷？', [{ label: '撤銷', value: true, tone: 'danger' }]))) return;
                          setList(await api<SessionRow[]>('sessions.revoke', { jti: s.jti }));
                          toast('已撤銷');
                        }}
                      >
                        撤銷
                      </AsyncButton>
                      <AsyncButton
                        small
                        tone="danger"
                        onClick={async () => {
                          if (!(await ask(`確定撤銷「${s.name}」的所有登入？`, [{ label: '全部撤銷', value: true, tone: 'danger' }]))) return;
                          setList(await api<SessionRow[]>('sessions.revokeUser', { discordId: s.discordId }));
                          toast('已撤銷');
                        }}
                      >
                        撤銷此人全部
                      </AsyncButton>
                    </>
                  ) : (
                    <span className="muted small" title="擁有者的登入只有擁有者能撤銷">
                      —
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </section>
  );
}
