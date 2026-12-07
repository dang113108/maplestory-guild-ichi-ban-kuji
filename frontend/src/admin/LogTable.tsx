import type { LogPage } from '../types';
import { actionLabel, prettyJson, summarizeLog } from '../lib/logText';
import { fmtTime } from '../lib/format';
import { Pager } from '../ui/controls';

/** 管理用的完整 Log：白話摘要＋可展開原始資料 */
export function LogTable({ page, eventNames, onPage }: { page: LogPage; eventNames?: Record<string, string>; onPage: (offset: number) => Promise<unknown> }) {
  const showEvent = !!eventNames;
  return (
    <div className="logs">
      <table className="table">
        <thead>
          <tr>
            <th>時間</th>
            <th>操作者</th>
            {showEvent && <th>活動</th>}
            <th>內容</th>
          </tr>
        </thead>
        <tbody>
          {!page.items.length && (
            <tr>
              <td colSpan={4} className="muted">
                沒有紀錄
              </td>
            </tr>
          )}
          {page.items.map((l, i) => {
            const s = summarizeLog(l);
            return (
              <tr key={l.time + i}>
                <td className="sub nowrap">{fmtTime(l.time)}</td>
                <td>{l.actorName}</td>
                {showEvent && <td className="sub">{l.eventId ? eventNames![l.eventId] || '（已不存在的活動）' : '—'}</td>}
                <td>
                  <b>{actionLabel(l.action)}</b>
                  {s && <span>　{s}</span>}
                  <details className="raw">
                    <summary>原始資料</summary>
                    <pre>{prettyJson(l.detail)}</pre>
                  </details>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <Pager total={page.total} offset={page.offset} count={page.items.length} pageSize={page.pageSize} onPage={onPage} />
    </div>
  );
}
