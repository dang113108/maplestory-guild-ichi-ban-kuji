import type { SectionProps } from '../ManagePage';
import type { Role } from '../../types';
import { Panel, SaveBar, useDraft } from '../kit';
import { RolePicker } from '../RolePicker';
import { AsyncButton, StatusStamp, useBusy } from '../../ui/controls';
import { useUI } from '../../ui/AppUI';

export function AccessSection({ data, call }: SectionProps) {
  const { ask } = useUI();
  const ev = data.event;
  const closing = !ev.closed;

  return (
    <>
      <Panel title="活動開關" desc="關閉後可查看、不能抽。">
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
  const ev = data.event;
  const { draft, patch, isDirty, reset } = useDraft({ roles: ev.allowedRoles, showToAll: ev.showToAll }, 'roles', '可參加的身分組');
  const [busy, run] = useBusy();
  const save = () => run(() => call('event.setRoles', { roles: draft.roles, showToAll: draft.showToAll }, '已儲存身分組設定', 'roles'));

  return (
    <Panel title="可參加的身分組" desc={draft.roles.length ? '有任一身分組即可參加。' : '未設定：所有成員可參加。'}>
      <RolePicker roles={draft.roles} onChange={(roles) => patch({ roles })} guildRoles={data.guildRoles} savedRoles={data.savedRoles} eventId={ev.id} />
      <VisibilityCheck roles={draft.roles} value={draft.showToAll} onChange={(showToAll) => patch({ showToAll })} />
      <SaveBar show={isDirty} busy={busy} onSave={save} onDiscard={reset} label="儲存身分組設定" />
    </Panel>
  );
}

/** 沒有身分組的成員：看得到但不能抽／完全看不到 */
export function VisibilityCheck({ roles, value, onChange }: { roles: Role[]; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className={`check vis-check ${roles.length ? '' : 'is-off'}`}>
      <input type="checkbox" checked={value} disabled={!roles.length} onChange={(e) => onChange(e.target.checked)} />
      <span>
        沒有身分組的成員也看得到活動（但不能抽）
        <small className="muted">{!roles.length ? '設定身分組後才有作用' : value ? '' : '目前：完全看不到'}</small>
      </span>
    </label>
  );
}