/*
 * 即時更新：每個活動一個 Durable Object（房間）。打開活動頁的人用 WebSocket 連進來；
 * 有人抽到、留言、管理員改東西時，Worker 把活動的公開資料 POST 給房間，房間轉發給所有人。
 * 用 Hibernation API：沒有訊息時房間休眠，不算執行時間；心跳 ping/pong 由平台自動回，不會叫醒房間。
 * 不 import 'cloudflare:workers'（本機 node 測試也要能載入這個檔）。
 */
export class EventRoom {
  state: DurableObjectState;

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
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // 已經關了
    }
  }

  async webSocketError() {}
}
