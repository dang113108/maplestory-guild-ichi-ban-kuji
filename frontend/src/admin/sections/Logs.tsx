import { api } from '../../api/client';
import type { SectionProps } from '../ManagePage';
import type { LogPage } from '../../types';
import { Panel } from '../kit';
import { LogTable } from '../LogTable';

const EMPTY_PAGE: LogPage = { items: [], total: 0, offset: 0, pageSize: 100 };

export function LogsSection({ data, setData }: SectionProps) {
  const page = data.logs || EMPTY_PAGE;
  return (
    <Panel title="操作紀錄" desc="這個活動的所有管理操作（含不公開的項目）。">
      <LogTable
        page={page}
        onPage={async (offset) => {
          const p = await api<LogPage>('logs.list', { eventId: data.event.id, offset });
          setData({ ...data, logs: p });
        }}
      />
    </Panel>
  );
}
