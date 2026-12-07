import { useState } from 'react';
import type { SectionProps } from '../ManagePage';
import type { Role } from '../../types';
import { Field, Panel, SaveBar, useDraft } from '../kit';
import { AsyncButton, StatusStamp, useBusy } from '../../ui/controls';
import { useUI } from '../../ui/AppUI';

export function AccessSection({ data, call }: SectionProps) {
  const { ask } = useUI();
  const ev = data.event;
  const closing = !ev.closed;

  return (
    <>
      <Panel title="活動開關" desc="關閉後成員仍可查看結果與紀錄，但無法抽獎。開放期間以活動時間為準。">
        <div className="toggle-card">
          <div>
            <StatusStamp status={ev.status} />
            <span className="toggle-card__text">{ev.closed ? '手動關閉中' : '依活動時間自動開放'}</span>
          </div>
          <AsyncButton
            tone={closing ? 'danger' : 'primary'}
            onClick={async () => {
              const ok = await ask(closing ? '關閉後成員仍可查看抽獎結果，但無法抽獎。確定關閉？' : '重新開放後，成員可以在活動時間內抽獎。確定開放？', [
                { label: closing ? '關閉活動' : '重新開放', value: true, tone: closing ? 'danger' : 'primary' },
              ]);
              if (ok) await call('event.setClosed', { closed: closing }, closing ? '已關閉活動' : '已重新開放');
            }}
          >
            {closing ? '手動關閉活動' : '重新開放'}
          </AsyncButton>
        </div>
      </Panel>
      <RolesPanel {...{ data, call }} />
    </>
  );
}

function RolesPanel({ data, call }: Pick<SectionProps, 'data' | 'call'>) {
  const { toast } = useUI();
  const guildRoles = data.guildRoles || null;
  const { draft: roles, setDraft: setRoles, isDirty, reset } = useDraft<Role[]>(data.event.allowedRoles, 'roles', '可參加的身分組');
  const [busy, run] = useBusy();
  const [add, setAdd] = useState({ id: '', label: '' });
  const save = () => run(() => call('event.setRoles', { roles }, '已儲存身分組設定', 'roles'));

  return (
    <Panel title="可參加的身分組" desc={roles.length ? '擁有任一個身分組的成員可以參加。' : '未設定：伺服器所有成員都可以參加。'}>
      {guildRoles ? (
        <ul className="role-pick">
          {guildRoles.map((g) => {
            const on = roles.some((r) => r.id === g.id);
            return (
              <li key={g.id}>
                <label className="check">
                  <input type="checkbox" checked={on} onChange={(e) => setRoles(e.target.checked ? [...roles, { id: g.id, label: g.name }] : roles.filter((r) => r.id !== g.id))} />
                  <span className="role-dot" style={g.color ? { backgroundColor: '#' + g.color.toString(16).padStart(6, '0') } : undefined} />
                  {g.name}
                </label>
              </li>
            );
          })}
          {roles
            .filter((r) => !guildRoles.some((g) => g.id === r.id))
            .map((r) => (
              <li key={r.id}>
                <label className="check">
                  <input type="checkbox" checked onChange={() => setRoles(roles.filter((x) => x.id !== r.id))} />
                  <span className="role-dot" />
                  {r.label} <span className="muted small">（伺服器上已不存在）</span>
                </label>
              </li>
            ))}
        </ul>
      ) : (
        <>
          <ul className="role-list">
            {roles.map((r, i) => (
              <li key={r.id}>
                <input
                  className="role-label"
                  value={r.label}
                  maxLength={40}
                  aria-label="身分組名稱"
                  onChange={(e) => setRoles(roles.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                />
                <span className="muted small">{r.id}</span>
                <button className="btn btn--small btn--danger" onClick={() => setRoles(roles.filter((_, j) => j !== i))}>
                  移除
                </button>
              </li>
            ))}
          </ul>
          <form
            className="add-row"
            onSubmit={(e) => {
              e.preventDefault();
              const id = add.id.trim();
              if (!/^\d{15,21}$/.test(id)) return toast('身分組 ID 是 15–21 位數字', true);
              if (roles.some((r) => r.id === id)) return toast('這個身分組已在清單中', true);
              setRoles([...roles, { id, label: add.label.trim() || id }]);
              setAdd({ id: '', label: '' });
            }}
          >
            <Field label="名稱">
              <input value={add.label} maxLength={40} required onChange={(e) => setAdd({ ...add, label: e.target.value })} />
            </Field>
            <Field label="身分組 ID">
              <input value={add.id} inputMode="numeric" required onChange={(e) => setAdd({ ...add, id: e.target.value })} />
            </Field>
            <button type="submit" className="btn">
              加入清單
            </button>
          </form>
          <p className="field__hint">身分組 ID：在 Discord 的伺服器設定 → 身分組，對身分組按右鍵 →「複製身分組 ID」（需開啟開發者模式）。</p>
        </>
      )}
      <SaveBar show={isDirty} busy={busy} onSave={save} onDiscard={reset} label="儲存身分組設定" />
    </Panel>
  );
}
