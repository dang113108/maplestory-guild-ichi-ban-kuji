/* 即時更新：WebSocket 入口（驗證後轉給活動的房間）與變更通知 */
import type { Ctx } from './context.ts';
import { blockedByMaintenance, currentUser } from './auth.ts';
import { enterEvent, eventPublicData } from './events.ts';
import { requireEvent } from './models.ts';
import { rateLimit } from './ratelimit.ts';

/** 只影響公開資料（中獎牆、獎池、公開紀錄、管理員）：直接推資料，前端就地更新 */
// 抽獎：剩餘張數即時推；中獎牆那筆等本人開籤（draw.reveal）再推
const PUSH_ACTIONS = new Set(['event.draw', 'draw.reveal', 'draw.message', 'draw.chooseVariant', 'draw.clearMessage', 'prize.save', 'prize.delete', 'prize.reorder', 'eventAdmin.save']);
/** 可能影響每個人自己的狀態（抽數、能不能抽、活動時間、外觀）：叫前端重新讀一次 */
const REFETCH_ACTIONS = new Set(['event.update', 'event.setClosed', 'event.setRoles', 'event.setDrawsPerUser', 'draws.grant', 'draw.delete', 'draws.reset', 'event.setTheme']);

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
  return stub.fetch(req);
}

/** API 動作成功後：需要的話通知房間（在回應之後背景執行，不拖慢操作的人） */
export function notifyAfter(ctx: Ctx, action: string, eventId: unknown) {
  const refetch = REFETCH_ACTIONS.has(action);
  if (!refetch && !PUSH_ACTIONS.has(action)) return;
  pushEvent(ctx, String(eventId || ''), refetch);
}

/** 把活動目前的公開資料推給房間（refetch = 請前端自己重新讀） */
export function pushEvent(ctx: Ctx, id: string, refetch: boolean) {
  const stub = id ? room(ctx, id) : null;
  if (!stub) return;
  const job = (async () => {
    const ev = await requireEvent(ctx, id);
    const pub = await eventPublicData(ctx, ev);
    let msg = JSON.stringify({ v: pub.version, refetch, pub: { prizes: pub.prizes, publicDraws: pub.publicDraws, publicLog: pub.publicLog, admins: pub.admins } });
    if (msg.length > MAX_PUSH) msg = JSON.stringify({ v: pub.version, refetch: true });
    await stub.fetch('https://room/notify', { method: 'POST', body: msg });
  })().catch((e) => console.warn('notify failed:', String((e as Error)?.message || e)));
  if (ctx.waitUntil) ctx.waitUntil(job);
}
