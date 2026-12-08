import { useState } from 'react';
import type { GuildRole, Role } from '../types';
import { Field } from './kit';
import { useUI } from '../ui/AppUI';

/** 身分組清單：有 Bot 時直接勾選；沒有時手動輸入 ID */
export function RolePicker({ roles, onChange, guildRoles }: { roles: Role[]; onChange: (r: Role[]) => void; guildRoles: GuildRole[] | null | undefined }) {
  const { toast } = useUI();
  const [add, setAdd] = useState({ id: '', label: '' });

  if (guildRoles) {
    return (
      <ul className="role-pick">
        {guildRoles.map((g) => {
          const on = roles.some((r) => r.id === g.id);
          return (
            <li key={g.id}>
              <label className="check">
                <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked ? [...roles, { id: g.id, label: g.name }] : roles.filter((r) => r.id !== g.id))} />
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
                <input type="checkbox" checked onChange={() => onChange(roles.filter((x) => x.id !== r.id))} />
                <span className="role-dot" />
                {r.label} <span className="muted small">（伺服器上已不存在）</span>
              </label>
            </li>
          ))}
      </ul>
    );
  }

  const addRole = () => {
    const id = add.id.trim();
    if (!/^\d{15,21}$/.test(id)) return toast('身分組 ID 是 15–21 位數字', true);
    if (roles.some((r) => r.id === id)) return toast('這個身分組已在清單中', true);
    onChange([...roles, { id, label: add.label.trim() || id }]);
    setAdd({ id: '', label: '' });
  };

  return (
    <>
      {roles.length > 0 && (
        <ul className="role-list">
          {roles.map((r, i) => (
            <li key={r.id}>
              <input
                className="role-label"
                value={r.label}
                maxLength={40}
                aria-label="身分組名稱"
                onChange={(e) => onChange(roles.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
              />
              <span className="muted small">{r.id}</span>
              <button type="button" className="btn btn--small btn--danger" onClick={() => onChange(roles.filter((_, j) => j !== i))}>
                移除
              </button>
            </li>
          ))}
        </ul>
      )}
      {/* 不用 <form>：這個元件可能放在建立活動的表單裡 */}
      <div
        className="add-row"
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            addRole();
          }
        }}
      >
        <Field label="名稱">
          <input value={add.label} maxLength={40} placeholder="例如：公會成員" onChange={(e) => setAdd({ ...add, label: e.target.value })} />
        </Field>
        <Field label="身分組 ID">
          <input value={add.id} inputMode="numeric" placeholder="15–21 位數字" onChange={(e) => setAdd({ ...add, id: e.target.value })} />
        </Field>
        <button type="button" className="btn" onClick={addRole}>
          加入
        </button>
      </div>
      <p className="field__hint">
        取得 ID：Discord「使用者設定 → 進階」開啟<b>開發者模式</b>，點開有該身分組的成員，對身分組按右鍵 →「複製身分組 ID」
      </p>
    </>
  );
}
