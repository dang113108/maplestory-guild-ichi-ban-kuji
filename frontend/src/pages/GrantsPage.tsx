import { useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import type { CreateGrants } from '../types';
import { fmtTime } from '../lib/format';
import { useUI } from '../ui/AppUI';
import { AsyncButton, useBusy } from '../ui/controls';
import { Loading } from '../App';
import { Field, Panel } from '../admin/kit';
import { MemberPicker } from '../ui/MemberPicker';

const KIND_TEXT = { grant: '給予', revoke: '收回' } as const;

/** 活動建立者共用：給成員一次建立活動的權限，建立後用掉 */
export function GrantsPage() {
  const { ask, toast, showError } = useUI();
  const [d, setD] = useState<CreateGrants | null>(null);
  const [pick, setPick] = useState('');
  const [reset, setReset] = useState(0);
  const [busy, run] = useBusy();
  // 同時收回／給予好幾筆：只套用最後送出的那次結果（慢回來的舊名單不蓋掉新的）
  const seq = useRef(0);
  const save = async (discordId: string, enabled: boolean) => {
    const n = ++seq.current;
    const r = await api<CreateGrants>('createGrant.save', { discordId, enabled });
    if (n === seq.current) setD(r);
  };

  useEffect(() => {
    let alive = true;
    api<CreateGrants>('createGrants.list')
      .then((r) => alive && setD(r))
      .catch((e) => {
        if (!alive) return; // 已經離開這頁：不要再跳錯誤、把人拉回首頁
        showError(e);
        if (!/^AUTH_/.test(e.code)) location.hash = '#/';
      });
    return () => {
      alive = false;
    };
  }, [showError]);

  if (!d) return <Loading />;
  const listed = new Set(d.grants.map((g) => g.discordId));
  const cands = d.users.filter((u) => !listed.has(u.discordId));

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">建立權限</h1>
      </header>
      <Panel title="一次建立權限" desc="建立一個活動後用掉，可以再給。">
        <table className="table">
          <thead>
            <tr>
              <th>成員</th>
              <th>給的人</th>
              <th>時間</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {!d.grants.length && (
              <tr>
                <td colSpan={4} className="muted">
                  目前沒有
                </td>
              </tr>
            )}
            {d.grants.map((g) => (
              <tr key={g.discordId}>
                <td>
                  {g.name || <span className="muted">尚未登入</span>}
                  <div className="sub">ID {g.discordId}</div>
                </td>
                <td>{g.grantedByName || g.grantedBy}</td>
                <td className="sub">{fmtTime(g.grantedAt)}</td>
                <td className="actions">
                  <AsyncButton
                    small
                    tone="danger"
                    onClick={async () => {
                      if (!(await ask(`收回「${g.name || g.discordId}」的建立權限？`, [{ label: '收回', value: true, tone: 'danger' }]))) return;
                      await save(g.discordId, false);
                      toast('已收回');
                    }}
                  >
                    收回
                  </AsyncButton>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <form
          className="add-row"
          onSubmit={(e) => {
            e.preventDefault();
            const id = pick.trim();
            if (!/^\d{17,20}$/.test(id)) return toast('請選擇成員或貼上 Discord ID', true);
            if (listed.has(id)) return toast('對方已經有了', true);
            run(async () => {
              await save(id, true);
              setPick('');
              setReset((n) => n + 1);
              toast('已給予');
            });
          }}
        >
          <Field label="新增">
            <MemberPicker key={reset} users={cands} onChange={setPick} />
          </Field>
          <button type="submit" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} disabled={busy}>
            給予
          </button>
        </form>
      </Panel>
      <Panel title="紀錄" desc="最近 50 筆。">
        <table className="table">
          <thead>
            <tr>
              <th>時間</th>
              <th>內容</th>
            </tr>
          </thead>
          <tbody>
            {!d.history.length && (
              <tr>
                <td colSpan={2} className="muted">
                  還沒有紀錄
                </td>
              </tr>
            )}
            {d.history.map((h, i) => (
              <tr key={i}>
                <td className="sub nowrap">{fmtTime(h.time)}</td>
                <td>
                  {h.kind === 'used' ? (
                    <>
                      <b>{h.targetName}</b> 用掉 {h.byName} 給的權限，建立「{h.eventName}」
                    </>
                  ) : (
                    <>
                      <b>{h.byName}</b> {KIND_TEXT[h.kind]} <b>{h.targetName}</b>
                    </>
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
