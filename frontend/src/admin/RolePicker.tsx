import { useState } from 'react';
import type { GuildRole, Role } from '../types';
import { api } from '../api/client';
import { Field } from './kit';
import { useUI } from '../ui/AppUI';
// 只有一次建立權限的人不能動全站記住的身分組清單
import { currentMe } from '../lib/session';

/** 身分組清單：有 Bot 時直接勾選；沒有時勾選用過的身分組，或手動輸入 ID（用過的會被記住） */
export function RolePicker({
  roles,
  onChange,
  guildRoles,
  savedRoles = [],
  eventId,
}: {
  roles: Role[];
  onChange: (r: Role[]) => void;
  guildRoles: GuildRole[] | null | undefined;
  savedRoles?: Role[];
  eventId?: string;
}) {
  const { toast } = useUI();
  const [add, setAdd] = useState({ id: '', label: '' });
  const [saved, setSaved] = useState(savedRoles);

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
    const label = add.label.trim() || saved.find((s) => s.id === id)?.label || id;
    // 同一個 ID 再加一次 = 改名
    onChange(roles.some((r) => r.id === id) ? roles.map((r) => (r.id === id ? { id, label } : r)) : [...roles, { id, label }]);
    setSaved((s) => (s.some((x) => x.id === id) ? s.map((x) => (x.id === id ? { id, label } : x)) : [...s, { id, label }]));
    setAdd({ id: '', label: '' });
  };

  const forget = async (r: Role) => {
    try {
      const res = await api<{ saved: Role[] }>('roles.forget', { id: r.id, eventId });
      setSaved(res.saved);
    } catch (e) {
      toast(e instanceof Error ? e.message : '移除失敗', true);
    }
  };

  // 記住的身分組＋這次已勾選但還沒記住的
  const list = [...saved, ...roles.filter((r) => !saved.some((s) => s.id === r.id))].map((s) => roles.find((r) => r.id === s.id) || s);

  return (
    <>
      {list.length > 0 && (
        <ul className="role-saved">
          {list.map((r) => {
            const on = roles.some((x) => x.id === r.id);
            return (
              <li key={r.id} className={on ? 'is-on' : ''}>
                <label>
                  <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked ? [...roles, r] : roles.filter((x) => x.id !== r.id))} />
                  <span className="role-saved__text">
                    <b title={r.label}>{r.label}</b>
                    <small>{r.id}</small>
                  </span>
                </label>
                {!on && saved.some((s) => s.id === r.id) && !(currentMe()?.createOnce && !eventId) && (
                  <button type="button" className="role-saved__x" aria-label={`從清單移除 ${r.label}`} title="從清單移除（不影響已設定的活動）" onClick={() => forget(r)}>
                    ×
                  </button>
                )}
              </li>
            );
          })}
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
