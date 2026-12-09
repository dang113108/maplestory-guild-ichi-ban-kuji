/*
 * 即時更新：每個活動一個 Durable Object（房間）。打開活動頁的人用 WebSocket 連進來；
 * 有人抽到、留言、管理員改東西時，Worker 把活動的公開資料 POST 給房間，房間轉發給所有人。
 * 用 Hibernation API：沒有訊息時房間休眠，不算執行時間；心跳 ping/pong 由平台自動回，不會叫醒房間。
 * 不 import 'cloudflare:workers'（本機 node 測試也要能載入這個檔）。
 */
/** Worker 轉連線給房間時，用這個標頭告訴房間是哪個登入（用戶端送來的同名標頭會被蓋掉） */
export const SESSION_HEADER = 'X-Kuji-Session';
export const KICK_MSG = '{"kick":true}';
/** 下一張沒開的籤該公開的時間（毫秒；0 = 沒有） */
export const REVEAL_DUE_HEADER = 'X-Reveal-Due';
/** 叫一個分頁讀一次活動（讀的時候伺服器會把超過時間沒開的籤公開，再推給大家） */
export const POKE_MSG = '{"poke":true}';
const TRIES = 'tries';
const MAX_TRIES = 5;
const RETRY_MS = 30_000;

export class EventRoom {
  state: DurableObjectState;
  /** 目前設的公開時間、那個值是什麼時候算的（只放記憶體） */
  due: number | undefined;
  dueAt = 0;

  constructor(state: DurableObjectState) {
    this.state = state;
    this.state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      // 標上是哪個登入（Worker 驗證後放的），撤銷登入時才找得到
      const jti = req.headers.get(SESSION_HEADER) || '';
      this.state.acceptWebSocket(pair[1], jti ? [jti] : []);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (req.method === 'POST' && new URL(req.url).pathname === '/kick') {
      // 登入被撤銷：叫那些分頁登出（前端會再問一次伺服器確認），然後斷線
      const { jtis } = (await req.json()) as { jtis: string[] };
      for (const jti of jtis || []) {
        for (const ws of this.state.getWebSockets(jti)) {
          try {
            ws.send(KICK_MSG);
            ws.close(4001, 'revoked');
          } catch {
            // 已經斷線的略過
          }
        }
      }
      return new Response('ok');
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
  // 用戶端不會送別的訊息；收到就忽略
  async webSocketMessage() {}

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1000 || (code >= 3000 && code <= 4999) ? code : 1000);
    } catch {
      // 已經關了
    }
  }

  async webSocketError() {}
}
