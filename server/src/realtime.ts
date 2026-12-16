/* 即時更新：WebSocket 入口（驗證後轉給活動的房間）與變更通知 */
import type { Ctx } from './context.ts';
import { blockedByMaintenance, currentUser } from './auth.ts';
import { REVEAL_HOLD_MS, UNCHANGED, enterEvent, eventPublicData } from './events.ts';
import { bonusRounds, requireEvent } from './models.ts';
import { rateLimit } from './ratelimit.ts';
import { REVEAL_DUE_HEADER } from './room.ts';

/** 只影響公開資料（中獎牆、獎池、公開紀錄、管理員）：直接推資料，前端就地更新 */
// 抽獎：剩餘張數即時推；中獎牆那筆等本人開籤（draw.reveal）再推
const PUSH_ACTIONS = new Set(['event.draw', 'draw.reveal', 'draw.message', 'draw.chooseVariant', 'draw.clearMessage', 'prize.save', 'prize.delete', 'prize.reorder']);
/** 可能影響每個人自己的狀態（抽數、能不能抽、活動時間、外觀）：叫前端重新讀一次 */
const REFETCH_ACTIONS = new Set(['event.update', 'event.setClosed', 'event.openNow', 'event.setTestMode', 'event.setRoles', 'event.setDrawsPerUser', 'draws.grant', 'draws.bonus', 'draws.bonusRevoke', 'draws.bonusAnnounce', 'draw.delete', 'draws.reset', 'event.setTheme', 'eventAdmin.save']);

/** WebSocket 一則訊息的上限是 1 MiB：太大就只叫前端重新讀 */
const MAX_PUSH = 900_000;

function room(ctx: Ctx, eventId: string) {
  const ns = ctx.env.ROOMS as DurableObjectNamespace | undefined;
  return ns ? ns.get(ns.idFromName(`${ctx.space.id}:${eventId}`)) : null;
}

/** GET /api/ws?eventId=…：同網站、已登入、看得到這個活動才接上 */
export async function handleWs(ctx: Ctx, req: Request): Promise<Response> {
  if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
  if (req.headers.get('Origin') !== `https://${ctx.space.host}`) return new Response('Forbidden', { status: 403 });
  const eventId = new URL(req.url).searchParams.get('eventId') || '';
  const stub = room(ctx, eventId);
  if (!stub || !eventId) return new Response('Not found', { status: 404 });
  try {
    const user = await currentUser(ctx, req);
    if (blockedByMaintenance(ctx, user.id)) return new Response('Maintenance', { status: 503 });
    await rateLimit(ctx, 'user', user.id);
    await enterEvent(ctx, user, eventId);
  } catch {
    return new Response('Forbidden', { status: 403 });
  }
  // 撤銷登入不即時通知：被撤銷的人下次讀活動（自動更新或操作）時就會被登出
  return stub.fetch(req);
}

/** API 動作成功後：需要的話通知房間（在回應之後背景執行，不拖慢操作的人） */
export function notifyAfter(ctx: Ctx, action: string, eventId: unknown, data?: unknown) {
  const refetch = REFETCH_ACTIONS.has(action);
  if (!refetch && !PUSH_ACTIONS.has(action)) return;
  // 開籤：沒有真的公開到（重送、不是自己的籤）就不用推
  if (action === 'draw.reveal' && !(data as { revealed?: boolean } | null)?.revealed) return;
  if (data && typeof data === 'object' && UNCHANGED.has(data)) return;
  pushEvent(ctx, String(eventId || ''), refetch);
}

/** 抽到還沒開的籤，最早一張該自動公開的時間（0 = 沒有）。走 draws_held 部分索引，讀 1 列 */
async function nextRevealDue(ctx: Ctx, eventId: string): Promise<number> {
  const r = await ctx.db.prepare('SELECT MIN(time) AS t FROM draws WHERE event_id = ? AND revealed_at IS NULL').bind(eventId).first<{ t: number | null }>();
  // 多等 5 秒：各機器時鐘可能差一點
  return r?.t ? r.t + REVEAL_HOLD_MS + 5000 : 0;
}

/** 把活動目前的公開資料推給房間（refetch = 請前端自己重新讀）；順便告訴房間下一張沒開的籤什麼時候該公開 */
export function pushEvent(ctx: Ctx, id: string, refetch: boolean) {
  const stub = id ? room(ctx, id) : null;
  if (!stub) return;
  const job = (async () => {
    // 公開資料的推送要過節流閘（要重讀的通知很少見，不用等）
    if (!refetch) {
      const ask = async (trailing: boolean) =>
        (await (await stub.fetch('https://room/gate', { method: 'POST', headers: { 'X-Gate': trailing ? 'trailing' : 'first' } })).json()) as { go: boolean; later?: boolean; wait?: number };
      const g = await ask(false);
      if (!g.go) {
        if (!g.later) return; // 已經有人負責補推
        await new Promise((r) => setTimeout(r, g.wait || 0));
        await ask(true);
      }
    }
    const at = Date.now();
    const [ev, revealDue] = await Promise.all([requireEvent(ctx, id), nextRevealDue(ctx, id)]);
    // 預約的全體加抽（含沒預告的）到時間也叫一個分頁讀一次：伺服器讀的時候標生效並叫大家重讀
    // （只看還沒到的；已經過了還沒標的，下一個打開頁面的人會標，不重複叫免得一直響）
    const now = Date.now();
    const bonusAt = ev.test_mode ? Infinity : Math.min(...bonusRounds(ev).filter((r) => !r.revokedAt && !r.live && r.at + 2000 > now).map((r) => r.at + 2000), Infinity);
    const due = [revealDue, Number.isFinite(bonusAt) ? bonusAt : 0].filter((t) => t > 0).reduce((a, b) => Math.min(a, b), Infinity);
    const dueAt = Number.isFinite(due) ? due : 0;
    // 附上計算的時間：兩個推送先後顛倒時，房間不會被比較舊的蓋掉
    const headers = { [REVEAL_DUE_HEADER]: `${dueAt}@${at}` };
    // 測試模式：不把資料（測試抽的籤）直接推出去，叫大家自己重讀；重讀會檢查權限，一般人讀不到
    if (refetch || ev.test_mode) return void (await stub.fetch('https://room/notify', { method: 'POST', headers, body: JSON.stringify({ v: ev.version, refetch: true }) }));
    const pub = await eventPublicData(ctx, ev);
    let msg = JSON.stringify({ v: pub.version, refetch, pub: { prizes: pub.prizes, publicDraws: pub.publicDraws, publicLog: pub.publicLog, admins: pub.admins, bonus: pub.bonus } });
    if (msg.length > MAX_PUSH) msg = JSON.stringify({ v: pub.version, refetch: true });
    await stub.fetch('https://room/notify', { method: 'POST', body: msg, headers });
  })().catch((e) => console.warn('notify failed:', String((e as Error)?.message || e)));
  if (ctx.waitUntil) ctx.waitUntil(job);
}
