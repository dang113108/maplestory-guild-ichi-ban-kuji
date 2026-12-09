/*
 * 即時更新：每個活動一個 Durable Object（房間）。打開活動頁的人用 WebSocket 連進來；
 * 有人抽到、留言、管理員改東西時，Worker 把活動的公開資料 POST 給房間，房間轉發給所有人。
 * 用 Hibernation API：沒有訊息時房間休眠，不算執行時間；心跳 ping/pong 由平台自動回，不會叫醒房間。
 * 不 import 'cloudflare:workers'（本機 node 測試也要能載入這個檔）。
 */
/** Worker 轉連線給房間時，用這個標頭告訴房間是哪個登入（用戶端送來的同名標頭會被蓋掉） */
export const SESSION_HEADER = 'X-Kuji-Session';
export const KICK_MSG = '{"kick":true}';

export class EventRoom {
  state: DurableObjectState;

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
