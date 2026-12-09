import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { CreateGrants } from '../types';
import { fmtTime } from '../lib/format';
import { useUI } from '../ui/AppUI';
import { AsyncButton, useBusy } from '../ui/controls';
import { Loading } from '../App';
import { Field, Panel } from '../admin/kit';

/** 活動建立者給別人「一次」建立活動的權限：建立完一個活動就用掉，要再給才能再建立 */
export function GrantsPage() {
  const { ask, toast, showError } = useUI();
  const [d, setD] = useState<CreateGrants | null>(null);
  const [pick, setPick] = useState('');
  const [busy, run] = useBusy();

  useEffect(() => {
    api<CreateGrants>('createGrants.list')
      .then(setD)
      .catch((e) => {
        showError(e);
        if (!/^AUTH_/.test(e.code)) location.hash = '#/';
      });
  }, [showError]);

  if (!d) return <Loading />;
  const listed = new Set(d.grants.map((g) => g.discordId));
  const cands = d.users.filter((u) => !listed.has(u.discordId));
  const nameOf = (id: string) => d.users.find((u) => u.discordId === id)?.name || id;

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">一次建立權限</h1>
      </header>
      <Panel
        title="可以建立一次活動的成員"
        desc="給了之後，對方會看到「建立活動」按鈕，建立完一個活動就用掉（按鈕消失），需要的話可以再給一次。對方會自動成為自己建立的活動的管理員。"
      >
        <ul className="role-list">
          {!d.grants.length && <li className="muted">目前沒有人有一次建立權限</li>}
          {d.grants.map((g) => (
            <li key={g.discordId}>
              <span>
                {g.name || <span className="muted">（尚未登入，登入後顯示名字）</span>} <span className="muted small">{g.discordId}</span>
                <div className="sub">
                  {g.grantedByName || g.grantedBy} 於 {fmtTime(g.grantedAt)} 給的
                </div>
              </span>
              <AsyncButton
                small
                tone="danger"
                onClick={async () => {
                  if (!(await ask(`確定收回「${g.name || g.discordId}」的建立權限？`, [{ label: '收回', value: true, tone: 'danger' }]))) return;
                  setD(await api<CreateGrants>('createGrant.save', { discordId: g.discordId, enabled: false }));
                  toast('已收回');
                }}
              >
                收回
              </AsyncButton>
            </li>
          ))}
        </ul>
        <form
          className="add-row"
          onSubmit={(e) => {
            e.preventDefault();
            const id = pick.trim();
            if (!/^\d{17,20}$/.test(id)) return toast('請選擇成員，或輸入 17～20 位數字的 Discord ID');
            if (listed.has(id)) return toast('對方已經有一次建立權限了');
            run(async () => {
              const r = await api<CreateGrants>('createGrant.save', { discordId: id, enabled: true });
              setD(r);
              setPick('');
              toast(`已給 ${r.grants.find((g) => g.discordId === id)?.name || nameOf(id)} 一次建立權限`);
            });
          }}
        >
          <Field label="給成員一次建立權限（選擇或貼上 Discord ID）">
            <input
              list="grant-cands"
              value={pick}
              onChange={(e) => setPick(e.target.value)}
              placeholder={cands.length ? '選擇成員，或貼上 Discord ID' : '貼上 Discord ID'}
              inputMode="numeric"
              autoComplete="off"
              required
            />
            <datalist id="grant-cands">
              {cands.map((u) => (
                <option key={u.discordId} value={u.discordId}>
                  {u.name} (@{u.username})
                </option>
              ))}
            </datalist>
          </Field>
          <button type="submit" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} disabled={busy}>
            給一次
          </button>
        </form>
      </Panel>
    </section>
  );
}
