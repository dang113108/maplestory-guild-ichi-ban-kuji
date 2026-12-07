import type { LogPage } from '../types';
import { actionLabel, LEVEL_LABEL, logLevel, prettyJson, summarizeLog } from '../lib/logText';
import { fmtTime } from '../lib/format';
import { LoadMore, useLogFeed } from '../ui/LogFeed';

/** 管理用的完整 Log：白話摘要＋可展開原始資料 */
export function LogTable({ page, eventNames, onPage }: { page: LogPage; eventNames?: Record<string, string>; onPage: (offset: number) => Promise<unknown> }) {
  const showEvent = !!eventNames;
  const feed = useLogFeed(page, onPage);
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
          {feed.visible.map((l, i) => {
            const s = summarizeLog(l);
            const lv = logLevel(l);
            return (
              <tr key={l.time + i} className={`lv--${lv}`}>
                <td className="sub nowrap">{fmtTime(l.time)}</td>
                <td>{l.actorName}</td>
                {showEvent && <td className="sub">{l.eventId ? eventNames![l.eventId] || '（已不存在的活動）' : '—'}</td>}
                <td>
                  {LEVEL_LABEL[lv] && <span className={`lv-tag lv-tag--${lv}`}>{LEVEL_LABEL[lv]}</span>}
                  <b>{actionLabel(l.action)}</b>
                  {s && <span>　{s}</span>}
                  <details className="raw">
                    <summary>原始資料</summary>
                    <pre>{prettyJson(l.detail)}</pre>
                    {l.redo && <pre>{'// 重抽紀錄\n' + prettyJson(l.redo.detail)}</pre>}
                  </details>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <LoadMore feed={feed} />
    </div>
  );
}
