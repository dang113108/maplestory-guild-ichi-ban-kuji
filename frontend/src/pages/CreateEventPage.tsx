import { useEffect, useState } from 'react';
import { api } from '../api/client';
import type { GuildRole, Role } from '../types';
import { useUI } from '../ui/AppUI';
import { useBusy } from '../ui/controls';
import { Panel, SaveBar, useDraft } from '../admin/kit';
import { EventFields, type EventForm } from '../admin/EventFields';
import { RolePicker } from '../admin/RolePicker';
import { VisibilityCheck } from '../admin/sections/Access';
import { fromLocalInput, toLocalInput } from '../lib/format';
import { currentMe } from '../lib/session';

type Form = EventForm & { roles: Role[]; showToAll: boolean; openNow: boolean };
/** 預設：現在開始，下個月同一時間結束（1/31 → 2/28 這種取當月最後一天） */
function initialForm(): Form {
  const now = new Date();
  now.setSeconds(0, 0);
  const end = new Date(now);
  end.setDate(1);
  end.setMonth(end.getMonth() + 1);
  end.setDate(Math.min(now.getDate(), new Date(end.getFullYear(), end.getMonth() + 1, 0).getDate()));
  return {
    name: '', coverUrl: '', description: '', roles: [], showToAll: false, openNow: false,
    startAt: toLocalInput(now.toISOString()),
    endAt: toLocalInput(end.toISOString()),
  };
}

/** 建立活動：基本資料、身分組、開放方式一次設定好 */
export function CreateEventPage() {
  const { toast, clearDirty } = useUI();
  const [initial] = useState(initialForm);
  const { draft, patch, isDirty, reset } = useDraft(initial, 'create', '建立活動');
  const [guildRoles, setGuildRoles] = useState<GuildRole[] | null | undefined>(undefined);
  const [savedRoles, setSavedRoles] = useState<Role[]>([]);
  const [busy, run] = useBusy();

  useEffect(() => {
    api<{ roles: GuildRole[] | null; saved?: Role[] }>('guild.roles')
      .then((r) => {
        setSavedRoles(r.saved || []);
        setGuildRoles(r.roles);
      })
      .catch(() => setGuildRoles(null));
  }, []);

  const submit = () =>
    run(async () => {
      const r = await api<{ eventId: string }>('event.create', { ...draft, startAt: fromLocalInput(draft.startAt), endAt: fromLocalInput(draft.endAt) }).catch((e) => {
        // 一次權限已經被用掉／收回：更新登入者資料，再顯示錯誤
        if (e?.code === 'FORBIDDEN' && currentMe()?.createOnce) {
          // 已經不能建立了：表單不用再擋「還沒儲存」，回列表
          clearDirty();
          location.hash = '#/';
          window.dispatchEvent(new Event('kuji:reload-me'));
        }
        throw e;
      });
      clearDirty();
      toast('已建立活動');
      // 一次建立權限用掉了：更新登入者資料（建立按鈕消失）
      if (currentMe()?.createOnce) window.dispatchEvent(new Event('kuji:reload-me'));
      location.hash = `#/event/${r.eventId}/manage/prizes`;
    });

  return (
    <section className="page">
      <header className="page-head">
        <h1 className="page-title">建立活動</h1>
      </header>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Panel title="基本資料">
          <EventFields v={draft} onChange={patch} />
        </Panel>

        <Panel title="可參加的身分組" desc={draft.roles.length ? '有任一身分組即可參加。' : '未設定：所有成員可參加。'}>
          {guildRoles === undefined ? <p className="muted">讀取身分組…</p> : <RolePicker roles={draft.roles} onChange={(roles) => patch({ roles })} guildRoles={guildRoles} savedRoles={savedRoles} />}
          <VisibilityCheck roles={draft.roles} value={draft.showToAll} onChange={(showToAll) => patch({ showToAll })} />
        </Panel>

        <Panel title="開放">
          <label className="check vis-check">
            <input type="checkbox" checked={draft.openNow} onChange={(e) => patch({ openNow: e.target.checked })} />
            <span>
              建立後直接開放
              <small className="muted">{draft.openNow ? '依活動時間自動開始' : '先手動關閉，時間到了也不會開放；設定好獎品再到「開放與資格」改成依時間開放'}</small>
            </span>
          </label>
          <p className="muted small">預設管理員會自動加入。</p>
          <div className="form-actions">
            <button type="submit" className={`btn btn--primary ${busy ? 'is-busy' : ''}`} disabled={busy}>
              建立活動
            </button>
          </div>
        </Panel>
      </form>
      <SaveBar show={isDirty} busy={busy} onSave={submit} onDiscard={reset} label="建立活動" />
    </section>
  );
}
