/* ---------------- 人多時自動重試 ---------------- */

/**
 * 重送也不會重複生效的操作：讀取類，以及抽獎（後端保證每人只會抽到一次，重送只會得到 ALREADY_DRAWN）。
 * 其他寫入只在 BUSY（後端還沒開始寫）時重試，避免例如新增獎品被送兩次。
 */
const SAFE_TO_RESEND = new Set([
  'me', 'events.list', 'event.get', 'event.publicLog', 'event.adminData', 'logs.list',
  'sessions.list', 'owner.data', 'guild.roles', 'upload.ticket', 'event.draw',
]);

export function shouldRetry(action: string, code: string): boolean {
  if (code === 'BUSY') return true;
  return (code === 'OVERLOADED' || code === 'NETWORK') && SAFE_TO_RESEND.has(action);
}

/** 每次重試前等待的秒數（實際再乘上 0.7～1.3 的隨機值，避免大家同一瞬間一起重送）。抽獎、登入最多約等 1 分鐘 */
export function retryDelays(action: string): number[] {
  return action === 'event.draw' || action === 'login' ? [3, 4, 6, 8, 10, 12, 15] : [1.5, 3, 5, 8, 12];
}

let waiting = 0;
const waitSubs = new Set<(n: number) => void>();

/** 訂閱「目前有幾個請求在排隊重試」，畫面用來顯示「人潮擁擠，排隊中」 */
export function onRetryWaiting(fn: (n: number) => void): () => void {
  waitSubs.add(fn);
  fn(waiting);
  return () => {
    waitSubs.delete(fn);
  };
}

function setWaiting(delta: number) {
  waiting = Math.max(0, waiting + delta);
  waitSubs.forEach((f) => f(waiting));
}

/** 測試時可替換 */
export const retryClock = {
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  random: () => Math.random(),
};

export async function withRetry<T>(action: string, send: () => Promise<T>): Promise<T> {
  const delays = retryDelays(action);
  let queued = false;
  try {
    for (let i = 0; ; i++) {
      try {
        return await send();
      } catch (e) {
        const code = String((e as { code?: unknown })?.code || '');
        if (i >= delays.length || !shouldRetry(action, code)) throw e;
        if (!queued) {
          queued = true;
          setWaiting(1);
        }
        await retryClock.sleep(delays[i] * 1000 * (0.7 + retryClock.random() * 0.6));
      }
    }
  } finally {
    if (queued) setWaiting(-1);
  }
}
