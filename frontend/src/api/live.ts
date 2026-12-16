import { IS_APP } from '../space';
import type { AdminEntry, Draw, LogPage, Prize, PublicBonus } from '../types';

/** 伺服器推來的活動更新：v = 活動版本號；refetch = 請自己重新讀（影響個人狀態的變更） */
export interface LiveMsg {
  v: number;
  refetch: boolean;
  /** 請讀一次活動（伺服器會順便公開超過時間沒開的籤） */
  poke?: boolean;
  pub?: { prizes: Prize[]; publicDraws: Draw[]; publicLog: LogPage; admins: AdminEntry[]; bonus?: PublicBonus[] };
}

export interface LiveConn {
  close(): void;
  /** 放棄重連之後（例如網路斷太久）再試一次 */
  wake(): void;
  /** 現在連著（推送收得到） */
  connected(): boolean;
}

const PING_MS = 30_000;
const MAX_DELAY = 30_000;
const MAX_FAILS = 8;
/** 放棄後，切回分頁要隔這麼久才會再試一輪 */
const WAKE_GAP = 60_000;
/** 從沒連上過（多半是被拒絕：沒資格、維護中）：試這幾次就放棄，切回分頁也要隔久一點 */
const MAX_FAILS_NEVER = 2;
const WAKE_GAP_NEVER = 300_000;

/**
 * 連上活動的即時更新（只有 Cloudflare 版後端有；GAS 版什麼都不做）。
 * 斷線自動重連（1 秒起倍增，最多 30 秒）；連續失敗太多次就先放棄，靠原本的定時更新，wake() 可以再試。
 */
export function connectLive(eventId: string, onMsg: (m: LiveMsg) => void): LiveConn {
  // 本機假資料 ?mock&live：模擬別人在抽（正式版不會打包進去）
  if (import.meta.env.DEV && /[?&]mock\b/.test(location.search) && /[?&]live\b/.test(location.search)) {
    let stop: (() => void) | null = null;
    let gone = false;
    void import('../dev/mock').then((m) => !gone && (stop = m.mockLive(onMsg)));
    return { close: () => ((gone = true), stop?.()), wake() {}, connected: () => true };
  }
  if (!IS_APP || typeof WebSocket === 'undefined') return { close() {}, wake() {}, connected: () => false };
  let ws: WebSocket | null = null;
  let closed = false;
  let delay = 1000;
  let fails = 0;
  let timer = 0;
  let ping = 0;
  let gaveUp = 0;
  let everOpened = false;

  const open = () => {
    if (closed) return;
    const sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws?eventId=${encodeURIComponent(eventId)}`);
    ws = sock;
    sock.onopen = () => {
      delay = 1000;
      fails = 0;
      everOpened = true;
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
      if (++fails > (everOpened ? MAX_FAILS : MAX_FAILS_NEVER)) {
        gaveUp = Date.now();
        return;
      }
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
    connected: () => !!ws && ws.readyState === WebSocket.OPEN,
    wake() {
      if (closed || ws) return;
      if (gaveUp && Date.now() - gaveUp < (everOpened ? WAKE_GAP : WAKE_GAP_NEVER)) return;
      gaveUp = 0;
      clearTimeout(timer);
      fails = 0;
      delay = 1000;
      open();
    },
  };
}
