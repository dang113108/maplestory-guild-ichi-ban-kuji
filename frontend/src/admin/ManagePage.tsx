import { useCallback, useEffect, useState } from 'react';
import { api, cancelled } from '../api/client';
import type { AdminData, Me } from '../types';
import { useUI } from '../ui/AppUI';
import { PermTag, StatusStamp } from '../ui/controls';
import { Loading } from '../App';
import { Workspace, type NavItem } from './kit';
import { OverviewSection } from './sections/Overview';
import { InfoSection } from './sections/Info';
import { PrizesSection } from './sections/Prizes';
import { LookSection } from './sections/Look';
import { ClaimSection } from './sections/Claim';
import { DrawsSection } from './sections/Draws';
import { AccessSection, QuotaSection } from './sections/Access';
import { GiftPanel } from './sections/GiftMsgs';
import { AdminsSection } from './sections/Admins';
import { LogsSection } from './sections/Logs';
import { OwnerBanner } from './TempAdmin';

export type AdminCall = (action: string, payload: Record<string, unknown>, okMsg?: string, dirtyKey?: string) => Promise<AdminData>;

export interface SectionProps {
  data: AdminData;
  me: Me;
  call: AdminCall;
  setData: React.Dispatch<React.SetStateAction<AdminData | null>>;
}

const SHOW_PREVIEW = false;

type SectionKey = 'overview' | 'info' | 'prizes' | 'look' | 'draws' | 'claim' | 'quota' | 'gift' | 'access' | 'admins' | 'logs';

const SECTIONS: { key: SectionKey; label: string; group: string; need: 'any' | 'prize' | 'access' }[] = [
  { key: 'overview', label: '總覽', group: '活動', need: 'any' },
  { key: 'info', label: '活動資訊', group: '活動', need: 'prize' },
  { key: 'look', label: '外觀', group: '活動', need: 'prize' },
  { key: 'prizes', label: '獎品', group: '獎品與抽獎', need: 'prize' },
  { key: 'draws', label: '抽獎紀錄', group: '獎品與抽獎', need: 'any' },
  { key: 'claim', label: '領獎', group: '獎品與抽獎', need: 'any' },
  { key: 'quota', label: '抽數調整', group: '獎品與抽獎', need: 'access' },
  { key: 'gift', label: '加抽訊息', group: '獎品與抽獎', need: 'access' },
  { key: 'access', label: '開放與資格', group: '權限', need: 'access' },
  { key: 'admins', label: '管理員', group: '權限', need: 'access' },
  { key: 'logs', label: '操作紀錄', group: '權限', need: 'access' },
];

export function ManagePage({ eventId, section, me }: { eventId: string; section: string; me: Me }) {
  const { toast, showError, confirmLeave, clearDirty } = useUI();
  const [data, setData] = useState<AdminData | null>(null);

  const load = useCallback(() => {
    api<AdminData>('event.adminData', { eventId })
      .then(setData)
      .catch((e) => {
        showError(e);
        if (!/^AUTH_/.test(e.code)) location.hash = `#/event/${eventId}`;
      });
  }, [eventId, showError]);
  useEffect(load, [load]);

  const call = useCallback<AdminCall>(
    async (action, payload, okMsg, dirtyKey) => {
      if (!(await confirmLeave(dirtyKey))) throw cancelled();
      const d = await api<AdminData>(action, { ...payload, eventId });
      clearDirty();
      setData(d);
      if (okMsg) toast(okMsg);
      return d;
    },
    [confirmLeave, clearDirty, eventId, toast],
  );

  if (!data) return <Loading />;

  // 擁有者：每一頁都看得到（唯讀檢視，或只有部分正式權限時），沒有權限的頁面整頁停用
  const owner = !!data.perms.owner || !!data.perms.readOnly;
  const can = (need: 'any' | 'prize' | 'access') => need === 'any' || data.perms[need];
  const allowed = SECTIONS.filter((s) => can(s.need) || owner);
  const active = allowed.find((s) => s.key === section) || allowed[0];
  const nav: NavItem[] = allowed.map((s) => ({
    key: s.key,
    label: s.label,
    group: s.group,
    href: `#/event/${eventId}/manage/${s.key}`,
    note: s.need === 'any' || data.perms.readOnly ? undefined : <PermTag kind={s.need} />,
  }));
  const props: SectionProps = { data, me, call, setData };

  return (
    <Workspace
      kicker={
        <>
          <StatusStamp status={data.event.status} /> 活動管理
        </>
      }
      title={data.event.name}
      nav={nav}
      active={active.key}
      actions={
        <>
          {/* 預覽模式暫時隱藏：活動頁與成員看到的幾乎相同。功能保留，網址 #/event/<id>/preview 仍可用；要恢復就把 SHOW_PREVIEW 改成 true */}
          {SHOW_PREVIEW && (
            <a className="btn btn--ghost" href={`#/event/${eventId}/preview`}>
              以成員身分預覽
            </a>
          )}
          <a className="btn" href={`#/event/${eventId}`}>
            前往活動頁
          </a>
        </>
      }
    >
      <OwnerBanner data={data} call={call} reload={load} />
      {active.key === 'overview' && <OverviewSection {...props} />}
      {active.key === 'draws' && <DrawsSection {...props} />}
      {active.key === 'claim' && <ClaimSection {...props} />}
      {active.key === 'logs' && <LogsSection {...props} />}
      {/* 開放與資格、抽數：唯讀時自己停用會改到東西的部分（抽數總覽仍可搜尋、篩選、換頁） */}
      {active.key === 'access' && <AccessSection {...props} readOnly={!can(active.need)} />}
      {active.key === 'quota' && <QuotaSection {...props} readOnly={!can(active.need)} />}
      {active.key === 'gift' && <GiftPanel data={data} call={call} readOnly={!can(active.need)} adminName={me.user.name} />}
      {/* 會改到東西的頁面：唯讀時整頁停用（伺服器也會擋） */}
      <fieldset className="ro-fieldset" disabled={!can(active.need)} key={active.key}>
        {active.key === 'info' && <InfoSection {...props} />}
        {active.key === 'look' && <LookSection {...props} />}
        {active.key === 'prizes' && <PrizesSection {...props} />}
        {active.key === 'admins' && <AdminsSection {...props} />}
      </fieldset>
    </Workspace>
  );
}
