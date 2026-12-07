import type { SectionProps } from '../ManagePage';
import { Panel } from '../kit';
import { AdminEditor } from '../AdminEditor';

export function AdminsSection({ data, me, call }: SectionProps) {
  return (
    <Panel title="活動管理員" desc="獎項：活動資訊、外觀、獎品、抽獎紀錄。權限：開關、參加資格、管理員、操作紀錄。">
      <AdminEditor
        list={data.admins}
        users={data.users || []}
        meId={me.user.id}
        isOwner={me.isOwner}
        canGrantPrize={data.perms.prize}
        save={(row) => call('eventAdmin.save', { ...row }, '已更新管理員', 'admins')}
      />
    </Panel>
  );
}
