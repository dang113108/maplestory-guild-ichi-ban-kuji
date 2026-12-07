import { useEffect, useState } from 'react';
import type { LogItem, LogPage } from '../types';
import { mergeRedo } from '../lib/logText';

const STEP = 20;

/**
 * Log 一次只顯示一小段，按「再顯示」才往下長；已載入的用完時才向伺服器要下一頁並接在後面。
 * page.offset === 0 代表重新查詢（例如換了篩選條件），會從頭開始。
 */
export function useLogFeed(page: LogPage, fetchMore: (offset: number) => Promise<unknown>) {
  const [items, setItems] = useState<LogItem[]>(page.items);
  const [shown, setShown] = useState(STEP);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // 重新查詢時保留目前展開的數量（背景重新整理時不會突然收起來）
    if (page.offset === 0) {
      setItems(page.items);
    } else {
      setItems((prev) => [...prev, ...page.items]);
    }
  }, [page.offset, page.total, page.items]);

  const merged = mergeRedo(items);
  const serverDone = page.offset + page.items.length >= page.total;
  const hasMore = shown < merged.length || !serverDone;

  const more = async () => {
    if (shown >= merged.length && !serverDone) {
      setBusy(true);
      try {
        await fetchMore(page.offset + page.items.length);
      } finally {
        setBusy(false);
      }
    }
    setShown((s) => s + STEP);
  };

  return { visible: merged.slice(0, shown), hasMore, more, busy, total: page.total };
}

export function LoadMore({ feed }: { feed: ReturnType<typeof useLogFeed> }) {
  if (!feed.hasMore) return null;
  return (
    <div className="load-more">
      <button className={`btn btn--small ${feed.busy ? 'is-busy' : ''}`} disabled={feed.busy} onClick={feed.more}>
        再顯示 {STEP} 筆
      </button>
      <span className="muted small">已顯示 {feed.visible.length} / 共 {feed.total} 筆</span>
    </div>
  );
}
