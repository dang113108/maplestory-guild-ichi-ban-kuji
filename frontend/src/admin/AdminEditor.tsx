import { useEffect, useState } from 'react';
import type { AdminEntry, UserRef } from '../types';
import { useUI } from '../ui/AppUI';
import { AsyncButton, PermTag, useBusy } from '../ui/controls';
import { MemberPicker } from '../ui/MemberPicker';

export interface AdminRow {
  discordId: string;
  canPrize: boolean;
  canAccess: boolean;
}

/**
 * 管理員權限編輯（活動管理員與預設管理員共用）。
 * 每列可以各自勾選後儲存；新增成員用下方的選單。
 */
export function AdminEditor({
  list,
  users,
  meId,
  isOwner,
  canGrantPrize = true,
  save,
}: {
  list: AdminEntry[];
  users: UserRef[];
  meId: string;
  isOwner: boolean;
  canGrantPrize?: boolean;
  save: (row: AdminRow) => Promise<unknown>;
}) {
  const { ask, toast } = useUI();
  const listed = new Set(list.map((a) => a.discordId));
  const candidates = users.filter((u) => !listed.has(u.discordId));
  const [add, setAdd] = useState<AdminRow>({ discordId: '', canPrize: false, canAccess: false });
  const [adding, runAdd] = useBusy();
  const [resetKey, setResetKey] = useState(0);

  return (
    <div className="admins">
      <table className="table">
        <thead>
          <tr>
            <th>成員</th>
            <th title="活動資訊、獎品、外觀、抽獎紀錄">獎項</th>
            <th title="活動開關、參加資格、管理員、紀錄">權限</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {!list.length && (
            <tr>
              <td colSpan={4} className="muted">
                尚未設定
              </td>
            </tr>
          )}
          {list.map((a) => (
            <AdminRowView
              key={a.discordId}
              a={a}
              meId={meId}
              isOwner={isOwner}
              canGrantPrize={canGrantPrize}
              save={save}
              remove={async () => {
                const ok = await ask(`確定移除「${a.name || a.discordId}」的管理權限？`, [{ label: '移除', value: true, tone: 'danger' }]);
                if (ok) await save({ discordId: a.discordId, canPrize: false, canAccess: false });
              }}
            />
          ))}
        </tbody>
      </table>

      <form
        className="add-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!add.discordId) return toast('請選擇成員或貼上 Discord ID', true);
          if (listed.has(add.discordId)) return toast('已經是管理員了', true);
          if (!add.canPrize && !add.canAccess) return toast('請至少勾選一種權限', true);
          runAdd(async () => {
            await save(add);
            setAdd({ discordId: '', canPrize: false, canAccess: false });
            setResetKey((n) => n + 1);
          });
        }}
      >
        <label className="field grow">
          <span className="field__label">新增成員</span>
          <MemberPicker key={resetKey} users={candidates} onChange={(discordId) => setAdd((a) => ({ ...a, discordId }))} />
        </label>
        <label className="check">
          <input type="checkbox" checked={add.canPrize} disabled={!canGrantPrize} onChange={(e) => setAdd({ ...add, canPrize: e.target.checked })} /> 獎項
        </label>
        <label className="check">
          <input type="checkbox" checked={add.canAccess} onChange={(e) => setAdd({ ...add, canAccess: e.target.checked })} /> 權限
        </label>
        <button type="submit" className={`btn btn--primary ${adding ? 'is-busy' : ''}`} disabled={adding}>
          新增
        </button>
      </form>
    </div>
  );
}

function AdminRowView({
  a,
  meId,
  isOwner,
  canGrantPrize,
  save,
  remove,
}: {
  a: AdminEntry;
  meId: string;
  isOwner: boolean;
  canGrantPrize: boolean;
  save: (row: AdminRow) => Promise<unknown>;
  remove: () => Promise<unknown>;
}) {
  const { markDirty, discarded } = useUI();
  const [p, setP] = useState({ canPrize: a.canPrize, canAccess: a.canAccess });
  useEffect(() => setP({ canPrize: a.canPrize, canAccess: a.canAccess }), [a.canPrize, a.canAccess]);
  // 別處確認「捨棄變更」時，勾選還原
  useEffect(() => {
    if (discarded?.key === 'admins') setP({ canPrize: a.canPrize, canAccess: a.canAccess });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discarded]);
  const self = a.discordId === meId && !isOwner;
  const locked = !!a.isOwner || self;
  const lockWhy = a.isOwner ? '擁有者的權限無法變更' : self ? '不能修改自己的權限' : !canGrantPrize ? '你沒有獎項權限，無法變更' : undefined;
  const changed = p.canPrize !== a.canPrize || p.canAccess !== a.canAccess;
  const set = (k: 'canPrize' | 'canAccess', v: boolean) => {
    setP({ ...p, [k]: v });
    markDirty('admins', '管理員權限');
  };
  return (
    <tr>
      <td>
        {a.name || a.discordId} {a.isOwner && <PermTag kind="owner" />}
        {a.discordId === meId && <span className="muted">（你）</span>}
        <div className="sub">ID {a.discordId}</div>
      </td>
      <td>
        <input type="checkbox" aria-label="獎項" checked={p.canPrize} disabled={locked || !canGrantPrize} title={lockWhy} onChange={(e) => set('canPrize', e.target.checked)} />
      </td>
      <td>
        <input type="checkbox" aria-label="權限" checked={p.canAccess} disabled={locked} title={lockWhy} onChange={(e) => set('canAccess', e.target.checked)} />
      </td>
      <td className="actions">
        {!locked && (
          <>
            <AsyncButton small tone={changed ? 'primary' : 'plain'} disabled={!changed} onClick={() => save({ discordId: a.discordId, ...p })}>
              儲存
            </AsyncButton>
            {!(!canGrantPrize && a.canPrize) && (
              <AsyncButton small tone="danger" onClick={remove}>
                移除
              </AsyncButton>
            )}
          </>
        )}
      </td>
    </tr>
  );
}
