/*
 * 即時更新：每個活動一個 Durable Object（房間）。打開活動頁的人用 WebSocket 連進來；
 * 有人抽到、留言、管理員改東西時，Worker 把活動的公開資料 POST 給房間，房間轉發給所有人。
 * 用 Hibernation API：沒有訊息時房間休眠，不算執行時間；心跳 ping/pong 由平台自動回，不會叫醒房間。
 * 不 import 'cloudflare:workers'（本機 node 測試也要能載入這個檔）。
 */
/** 下一張沒開的籤該公開的時間（毫秒；0 = 沒有） */
export const REVEAL_DUE_HEADER = 'X-Reveal-Due';
/** 叫一個分頁讀一次活動（讀的時候伺服器會把超過時間沒開的籤公開，再推給大家） */
export const POKE_MSG = '{"poke":true}';
const TRIES = 'tries';
const MAX_TRIES = 5;
const RETRY_MS = 30_000;

/** 同一個活動的公開資料最多每這麼久推一次（搶抽時把好幾抽合成一次推送） */
export const PUSH_GAP_MS = 1000;
/** 負責補推的請求這麼久沒回來（Worker 被中斷）就當作沒有，下一次變動自己推 */
const PENDING_STALE_MS = 10_000;
const PENDING_GRACE_MS = 2_000;

/**
 * 推送節流閘：
 * - 距離上次推送夠久 → 馬上推（go）
 * - 太近 → 第一個來的負責等到時間到再推一次（later + wait），其他直接略過：
 *   補推是等完才讀資料，所以這段期間所有變動都會包含在內
 */
export class PushGate {
  nextAt = 0;
  pendingSince = 0;
  gap: number;
  constructor(gap = PUSH_GAP_MS) {
    this.gap = gap;
  }
  ask(now: number, trailing: boolean): { go: boolean; later?: boolean; wait?: number } {
    if (trailing) {
      // 補推的人開始讀資料：之後的變動要再排下一次
      this.pendingSince = 0;
      this.nextAt = now + this.gap;
      return { go: true };
    }
    // 補推的人應該在 nextAt 回來；超過一段寬限還沒回來（被中斷、失敗）就當作沒有，免得最後狀態一直推不出去
    const pending = this.pendingSince > 0 && now - this.pendingSince < PENDING_STALE_MS && now < this.nextAt + PENDING_GRACE_MS;
    if (pending) return { go: false };
    if (now >= this.nextAt) {
      this.nextAt = now + this.gap;
      return { go: true };
    }
    this.pendingSince = now;
    return { go: false, later: true, wait: this.nextAt - now };
  }
}

export class EventRoom {
  state: DurableObjectState;
  /** 目前設的公開時間、那個值是什麼時候算的（只放記憶體） */
  due: number | undefined;
  dueAt = 0;
  gate = new PushGate();

  constructor(state: DurableObjectState) {
    this.state = state;
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      this.state.acceptWebSocket(pair[1]);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (req.method === 'POST' && new URL(req.url).pathname === '/gate') {
      return Response.json(this.gate.ask(Date.now(), req.headers.get('X-Gate') === 'trailing'));
    }
    if (req.method === 'POST') {
      const due = req.headers.get(REVEAL_DUE_HEADER);
      if (due !== null) {
        const [t, at] = due.split('@').map(Number);
        await this.setDue(t || 0, at || 0);
      }
      const msg = await req.text();
      for (const ws of this.state.getWebSockets()) {
        try {
          ws.send(msg);
        } catch {
          // 已經斷線的略過
        }
      }
      return new Response('ok');
    }
    return new Response('Not found', { status: 404 });
  }

  /**
   * 伺服器每次推送都告訴房間「下一張沒開的籤什麼時候該公開」（0 = 沒有）：照這個設（或取消）鬧鐘。
   * 開了籤、刪了籤，下一次推送就會更新，不會白叫。
   */
  async setDue(due: number, at: number) {
    // 比較舊的推送晚到：不理（記在記憶體就好；房間休眠後重來，頂多多叫一次）
    if (at && at < this.dueAt) return;
    this.dueAt = at;
    // 沒變就不寫（省房間的儲存寫入額度）
    if (due === this.due) return;
    this.due = due;
    if (await this.state.storage.get<number>(TRIES)) await this.state.storage.delete(TRIES);
    if (due > 0) await this.state.storage.setAlarm(due);
    else await this.state.storage.deleteAlarm();
  }

  /**
   * 鬧鐘：叫一個開著的分頁讀一次活動，伺服器讀的時候公開那張籤並推給大家（推送會重設鬧鐘）。
   * 沒有推送回來（那個分頁斷線了、時鐘差一點）：30 秒後換一個再試，最多 5 次。
   * 沒人開著就不用叫，之後有人進來讀活動時自然會公開。
   */
  async alarm() {
    this.due = undefined;
    const socks = this.state.getWebSockets();
    if (!socks.length) return void (await this.state.storage.delete(TRIES));
    const tries = ((await this.state.storage.get<number>(TRIES)) || 0) + 1;
    try {
      socks[Math.floor(Math.random() * socks.length)].send(POKE_MSG);
    } catch {
      // 剛好斷線：下一輪換一個
    }
    if (tries >= MAX_TRIES) return void (await this.state.storage.delete(TRIES));
    await this.state.storage.put(TRIES, tries);
    await this.state.storage.setAlarm(Date.now() + RETRY_MS);
  }
  // 用戶端只會送 ping（平台自動回 pong、不會進來這裡）；送別的就斷線，避免灌訊息耗額度
  async webSocketMessage(ws: WebSocket) {
    try {
      ws.close(1008, 'unexpected message');
    } catch {
      // 已經斷了
    }
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000);
    } catch {
      // 已經關了
    }
  }

  async webSocketError() {}
}
