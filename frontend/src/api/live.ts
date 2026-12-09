import { IS_APP } from '../space';
import type { AdminEntry, Draw, LogPage, Prize } from '../types';

/** 伺服器推來的活動更新：v = 活動版本號；refetch = 請自己重新讀（影響個人狀態的變更） */
export interface LiveMsg {
  v: number;
  refetch: boolean;
  pub?: { prizes: Prize[]; publicDraws: Draw[]; publicLog: LogPage; admins: AdminEntry[] };
}

export interface LiveConn {
  close(): void;
  /** 放棄重連之後（例如網路斷太久）再試一次 */
  wake(): void;
}

const PING_MS = 30_000;
const MAX_DELAY = 30_000;
const MAX_FAILS = 8;

/**
 * 連上活動的即時更新（只有 Cloudflare 版後端有；GAS 版什麼都不做）。
 * 斷線自動重連（1 秒起倍增，最多 30 秒）；連續失敗太多次就先放棄，靠原本的定時更新，wake() 可以再試。
 */
export function connectLive(eventId: string, onMsg: (m: LiveMsg) => void): LiveConn {
  if (!IS_APP || typeof WebSocket === 'undefined') return { close() {}, wake() {} };
  let ws: WebSocket | null = null;
  let closed = false;
  let delay = 1000;
  let fails = 0;
  let timer = 0;
  let ping = 0;

  const open = () => {
    if (closed) return;
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws?eventId=${encodeURIComponent(eventId)}`);
    ws = sock;
    sock.onopen = () => {
      delay = 1000;
      fails = 0;
      ping = window.setInterval(() => sock.readyState === WebSocket.OPEN && sock.send('ping'), PING_MS);
    };
    sock.onmessage = (e) => {
      if (typeof e.data !== 'string' || e.data === 'pong') return;
      try {
        onMsg(JSON.parse(e.data) as LiveMsg);
      } catch {
        // 格式不對就略過
      }
    };
    sock.onclose = () => {
      clearInterval(ping);
      if (closed || ws !== sock) return;
      ws = null;
      if (++fails > MAX_FAILS) return;
      timer = window.setTimeout(open, delay);
      delay = Math.min(MAX_DELAY, delay * 2);
    };
  };
  open();

  return {
    close() {
      closed = true;
      clearTimeout(timer);
      clearInterval(ping);
      ws?.close();
    },
    wake() {
      if (closed || ws) return;
      clearTimeout(timer);
      fails = 0;
      delay = 1000;
      open();
    },
  };
}
